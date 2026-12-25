from __future__ import annotations

import time
from typing import Dict, List, Tuple

import numpy as np
import pandas as pd
from scipy.optimize import curve_fit

from .models import (
    Compound,
    DriverStrategy,
    GapBin,
    HeatmapCell,
    LapTracePoint,
    ScImpactSummary,
    SimulateRequest,
    SimulateResponse,
    TireCompoundModel,
    TireSamplePoint,
)

FUEL_BURN_GAIN_S_PER_LAP = 0.036

DEFAULT_TIRE_PRIORS: Dict[Compound, Dict[str, float]] = {
    "SOFT": {"base": 0.0, "lin": 0.095, "cliff": 13, "quad": 0.042},
    "MEDIUM": {"base": 0.6, "lin": 0.06, "cliff": 22, "quad": 0.025},
    "HARD": {"base": 1.2, "lin": 0.038, "cliff": 32, "quad": 0.016},
}


def _deg_func(age: np.ndarray, base: float, lin: float, quad: float, cliff: float) -> np.ndarray:
    c = np.maximum(0.0, age - cliff)
    return base + lin * (age - 1.0) + quad * (c ** 2)


def fit_tire_degradation(laps_df: pd.DataFrame, total_laps: int = 53) -> Dict[Compound, TireCompoundModel]:
    """Fit fuel-corrected tire degradation curves from FastF1 laps DataFrame."""
    models: Dict[Compound, TireCompoundModel] = {}

    if laps_df is None or len(laps_df) == 0:
        for comp, p in DEFAULT_TIRE_PRIORS.items():
            models[comp] = TireCompoundModel(
                compound=comp,
                base_offset_s=p["base"],
                linear_deg_s_per_lap=p["lin"],
                cliff_lap=int(p["cliff"]),
                cliff_quad_s=p["quad"],
                sample_points=[],
            )
        return models

    df = laps_df.copy()
    if "LapTimeSeconds" not in df.columns and "LapTime" in df.columns:
        df["LapTimeSeconds"] = df["LapTime"].dt.total_seconds()

    # Keep only valid green-flag racing laps with positive tire life
    df = df[df["LapTimeSeconds"].notna() & (df["LapTimeSeconds"] > 45.0) & (df["LapTimeSeconds"] < 160.0)]
    if "PitInTime" in df.columns:
        df = df[df["PitInTime"].isna()]
    if "PitOutTime" in df.columns:
        df = df[df["PitOutTime"].isna()]
    if "TyreLife" not in df.columns or "Compound" not in df.columns:
        return fit_tire_degradation(pd.DataFrame(), total_laps)

    df = df[df["TyreLife"].notna() & (df["TyreLife"] >= 1)]
    if len(df) == 0:
        return fit_tire_degradation(pd.DataFrame(), total_laps)

    # Fuel correction: normalize to end-of-race fuel load
    lap_num = df["LapNumber"] if "LapNumber" in df.columns else 1.0
    df["FuelCorrected"] = df["LapTimeSeconds"] - FUEL_BURN_GAIN_S_PER_LAP * (total_laps - lap_num)

    # Reference pace = 10th percentile of cleanest laps
    ref_time = float(np.percentile(df["FuelCorrected"], 10))
    df["Delta"] = df["FuelCorrected"] - ref_time

    for comp in ("SOFT", "MEDIUM", "HARD"):
        p = DEFAULT_TIRE_PRIORS[comp]
        sub = df[df["Compound"].str.upper() == comp]
        # Outlier clip per compound
        if len(sub) >= 6:
            q10, q90 = np.percentile(sub["Delta"], [5, 92])
            sub = sub[(sub["Delta"] >= q10 - 0.5) & (sub["Delta"] <= q90 + 0.8)]

        samples: List[TireSamplePoint] = []
        if len(sub) >= 4:
            grouped = sub.groupby(sub["TyreLife"].astype(int))["Delta"].median().sort_index()
            for age_val, d_val in grouped.items():
                if 1 <= age_val <= 48:
                    samples.append(TireSamplePoint(age=int(age_val), delta_s=round(float(d_val), 3)))

        if len(sub) >= 6:
            ages = sub["TyreLife"].to_numpy(dtype=np.float64)
            deltas = sub["Delta"].to_numpy(dtype=np.float64)
            fixed_cliff = p["cliff"]
            try:
                def _fit_fn(x: np.ndarray, b: float, l: float, q: float) -> np.ndarray:
                    return _deg_func(x, b, l, q, fixed_cliff)

                popt, _ = curve_fit(
                    _fit_fn,
                    ages,
                    deltas,
                    p0=[p["base"], p["lin"], p["quad"]],
                    bounds=([-0.4, 0.01, 0.002], [2.5, 0.30, 0.14]),
                    maxfev=2000,
                )
                models[comp] = TireCompoundModel(
                    compound=comp,
                    base_offset_s=round(float(popt[0]), 3),
                    linear_deg_s_per_lap=round(float(popt[1]), 4),
                    cliff_lap=int(fixed_cliff),
                    cliff_quad_s=round(float(popt[2]), 4),
                    sample_points=samples,
                )
                continue
            except Exception:
                pass

        models[comp] = TireCompoundModel(
            compound=comp,
            base_offset_s=p["base"],
            linear_deg_s_per_lap=p["lin"],
            cliff_lap=int(p["cliff"]),
            cliff_quad_s=p["quad"],
            sample_points=samples,
        )

    # Ensure relative ordering sanity so Soft baseline is near 0
    min_base = min(m.base_offset_s for m in models.values())
    for m in models.values():
        m.base_offset_s = round(m.base_offset_s - min_base, 3)

    return models


def _build_stint_schedule(
    strategy: DriverStrategy, total_laps: int
) -> Tuple[List[Compound], np.ndarray, np.ndarray]:
    """Return per-lap compound list, tire age array (1-based), and pit-in boolean mask."""
    pit_laps = sorted(int(max(2, min(total_laps - 1, lp))) for lp in strategy.pit_laps)
    # Deduplicate close pit laps
    clean_pits: List[int] = []
    for lp in pit_laps:
        if not clean_pits or lp > clean_pits[-1]:
            clean_pits.append(lp)

    n_stints = min(len(strategy.compounds), len(clean_pits) + 1)
    compounds_used = strategy.compounds[:n_stints]
    clean_pits = clean_pits[: n_stints - 1]

    lap_compounds: List[Compound] = []
    ages = np.zeros(total_laps, dtype=np.int32)
    pit_mask = np.zeros(total_laps, dtype=bool)
    pit_set = set(clean_pits)

    stint_idx = 0
    age = 1
    for lap in range(1, total_laps + 1):
        lap_compounds.append(compounds_used[stint_idx])
        ages[lap - 1] = age
        if lap in pit_set and stint_idx + 1 < n_stints:
            pit_mask[lap - 1] = True
            stint_idx += 1
            age = 1
        else:
            age += 1

    return lap_compounds, ages, pit_mask


def _base_lap_delta(
    lap_compounds: List[Compound],
    ages: np.ndarray,
    tire_models: Dict[Compound, TireCompoundModel],
) -> np.ndarray:
    total_laps = len(lap_compounds)
    deltas = np.zeros(total_laps, dtype=np.float64)
    for i in range(total_laps):
        m = tire_models[lap_compounds[i]]
        age = float(ages[i])
        cliff = max(0.0, age - float(m.cliff_lap))
        deltas[i] = m.base_offset_s + m.linear_deg_s_per_lap * (age - 1.0) + m.cliff_quad_s * (cliff ** 2)
    return deltas


def _simulate_core(
    total_laps: int,
    base_lap_time_s: float,
    pit_loss_green_s: float,
    pit_loss_vsc_s: float,
    pit_loss_sc_s: float,
    initial_gap_s: float,
    sc_prob: float,
    vsc_prob: float,
    mc_runs: int,
    ver_strategy: DriverStrategy,
    lec_strategy: DriverStrategy,
    tire_models: Dict[Compound, TireCompoundModel],
    rng: np.random.Generator,
    return_trace: bool = False,
) -> Dict:
    ver_comps, ver_ages, ver_pits = _build_stint_schedule(ver_strategy, total_laps)
    lec_comps, lec_ages, lec_pits = _build_stint_schedule(lec_strategy, total_laps)

    ver_deg = _base_lap_delta(ver_comps, ver_ages, tire_models)
    lec_deg = _base_lap_delta(lec_comps, lec_ages, tire_models)

    # Slight chassis/driver pace signature (RB22 straight-line advantage vs Ferrari traction parity)
    fuel_term = FUEL_BURN_GAIN_S_PER_LAP * (total_laps - np.arange(1, total_laps + 1, dtype=np.float64))

    # Draw SC / VSC events per Monte Carlo run
    sc_occurs = rng.random(mc_runs) < sc_prob
    vsc_occurs = (~sc_occurs) & (rng.random(mc_runs) < vsc_prob)
    low_lap = min(5, max(2, total_laps // 6))
    high_lap = max(low_lap + 1, total_laps - 3)
    event_lap = rng.integers(low_lap, high_lap + 1, size=mc_runs)

    # Vectorized lap-by-lap race state: cumulative times (s)
    # initial_gap_s > 0 means VER is ahead by that many seconds -> VER has smaller cum time
    ver_cum = np.full(mc_runs, -max(0.0, initial_gap_s) * 0.5, dtype=np.float64)
    lec_cum = np.full(mc_runs, max(0.0, initial_gap_s) * 0.5, dtype=np.float64)
    if initial_gap_s < 0:
        ver_cum[:] = abs(initial_gap_s) * 0.5
        lec_cum[:] = -abs(initial_gap_s) * 0.5

    # Per-run Gaussian pace noise + pit stop execution variance
    ver_noise = rng.normal(0.0, 0.175, size=(total_laps, mc_runs))
    lec_noise = rng.normal(0.0, 0.175, size=(total_laps, mc_runs))
    ver_pit_jitter = rng.normal(0.0, 0.42, size=mc_runs)
    lec_pit_jitter = rng.normal(0.0, 0.42, size=mc_runs)

    trace_ver = np.zeros(total_laps, dtype=np.float64) if return_trace else None
    trace_lec = np.zeros(total_laps, dtype=np.float64) if return_trace else None

    for idx in range(total_laps):
        lap = idx + 1
        in_sc = sc_occurs & (lap >= event_lap) & (lap <= event_lap + 3)
        in_vsc = vsc_occurs & (lap >= event_lap) & (lap <= event_lap + 1)
        green = ~(in_sc | in_vsc)

        # Base lap times
        v_lap = base_lap_time_s + fuel_term[idx] + ver_deg[idx] + ver_noise[idx]
        l_lap = base_lap_time_s + fuel_term[idx] + lec_deg[idx] + lec_noise[idx]

        # During SC / VSC pace is neutralized proportionally
        v_lap = np.where(in_sc, base_lap_time_s * 1.38, np.where(in_vsc, base_lap_time_s * 1.24, v_lap))
        l_lap = np.where(in_sc, base_lap_time_s * 1.38, np.where(in_vsc, base_lap_time_s * 1.24, l_lap))

        # Dirty-air / aero wash penalty when trailing closely without huge tire delta
        gap_before = lec_cum - ver_cum  # positive => VER leads
        pace_delta = l_lap - v_lap      # positive => VER faster
        ver_in_dirty = green & (gap_before < 0.0) & (gap_before > -1.3) & (pace_delta < 0.85)
        lec_in_dirty = green & (gap_before > 0.0) & (gap_before < 1.3) & (pace_delta > -0.85)
        v_lap = np.where(ver_in_dirty, v_lap + 0.34, v_lap)
        l_lap = np.where(lec_in_dirty, l_lap + 0.34, l_lap)

        # Pit stop loss with SC/VSC discount (huge strategic swing!)
        if ver_pits[idx]:
            pit_loss = np.where(
                in_sc, pit_loss_sc_s, np.where(in_vsc, pit_loss_vsc_s, pit_loss_green_s)
            )
            # Also capture opportunistic pitting discount if SC hits within ±1 lap of planned stop
            near_sc = sc_occurs & (np.abs(lap - event_lap) <= 1) & (~in_sc)
            pit_loss = np.where(near_sc, 0.55 * pit_loss_sc_s + 0.45 * pit_loss_green_s, pit_loss)
            v_lap += np.maximum(4.0, pit_loss + ver_pit_jitter)

        if lec_pits[idx]:
            pit_loss = np.where(
                in_sc, pit_loss_sc_s, np.where(in_vsc, pit_loss_vsc_s, pit_loss_green_s)
            )
            near_sc = sc_occurs & (np.abs(lap - event_lap) <= 1) & (~in_sc)
            pit_loss = np.where(near_sc, 0.55 * pit_loss_sc_s + 0.45 * pit_loss_green_s, pit_loss)
            l_lap += np.maximum(4.0, pit_loss + lec_pit_jitter)

        ver_cum += v_lap
        lec_cum += l_lap

        # Safety car packs the field back up at the end of SC lap 3
        pack_mask = sc_occurs & (lap == event_lap + 2)
        if np.any(pack_mask):
            g = lec_cum[pack_mask] - ver_cum[pack_mask]
            compressed = np.sign(g) * np.minimum(np.abs(g), 0.85)
            mid = 0.5 * (ver_cum[pack_mask] + lec_cum[pack_mask])
            ver_cum[pack_mask] = mid - 0.5 * compressed
            lec_cum[pack_mask] = mid + 0.5 * compressed

        if return_trace and trace_ver is not None and trace_lec is not None:
            trace_ver[idx] = float(np.median(ver_cum))
            trace_lec[idx] = float(np.median(lec_cum))

    # Positive final gap => VER finished ahead of LEC by X seconds
    final_gap = lec_cum - ver_cum
    ver_wins = final_gap >= 0.0

    result = {
        "final_gap": final_gap,
        "ver_wins": ver_wins,
        "sc_occurs": sc_occurs,
        "vsc_occurs": vsc_occurs,
        "ver_comps": ver_comps,
        "lec_comps": lec_comps,
        "ver_ages": ver_ages,
        "lec_ages": lec_ages,
        "ver_pits": ver_pits,
        "lec_pits": lec_pits,
        "trace_ver": trace_ver,
        "trace_lec": trace_lec,
    }
    return result


def run_monte_carlo_simulation(req: SimulateRequest) -> SimulateResponse:
    t0 = time.perf_counter()
    rng = np.random.default_rng(42)

    core = _simulate_core(
        total_laps=req.total_laps,
        base_lap_time_s=req.base_lap_time_s,
        pit_loss_green_s=req.pit_loss_green_s,
        pit_loss_vsc_s=req.pit_loss_vsc_s,
        pit_loss_sc_s=req.pit_loss_sc_s,
        initial_gap_s=req.initial_gap_s,
        sc_prob=req.sc_probability,
        vsc_prob=req.vsc_probability,
        mc_runs=req.mc_runs,
        ver_strategy=req.ver_strategy,
        lec_strategy=req.lec_strategy,
        tire_models=req.tire_models,
        rng=rng,
        return_trace=True,
    )

    final_gap: np.ndarray = core["final_gap"]
    ver_wins: np.ndarray = core["ver_wins"]
    sc_occurs: np.ndarray = core["sc_occurs"]
    vsc_occurs: np.ndarray = core["vsc_occurs"]

    ver_win_prob = float(np.mean(ver_wins))
    lec_win_prob = 1.0 - ver_win_prob

    # Build 26-bin finish gap histogram centered cleanly
    p1, p99 = np.percentile(final_gap, [0.5, 99.5])
    lo = min(float(p1), -3.0)
    hi = max(float(p99), 3.0)
    counts, edges = np.histogram(np.clip(final_gap, lo, hi), bins=26, range=(lo, hi))
    histogram: List[GapBin] = []
    for i, c in enumerate(counts):
        center = 0.5 * (float(edges[i]) + float(edges[i + 1]))
        histogram.append(
            GapBin(
                bin_center_s=round(center, 2),
                count=int(c),
                winner="VER" if center >= 0.0 else "LEC",
            )
        )

    # Build per-lap median replay trace
    trace_ver = core["trace_ver"]
    trace_lec = core["trace_lec"]
    ver_comps: List[Compound] = core["ver_comps"]
    lec_comps: List[Compound] = core["lec_comps"]
    ver_ages: np.ndarray = core["ver_ages"]
    lec_ages: np.ndarray = core["lec_ages"]
    ver_pits: np.ndarray = core["ver_pits"]
    lec_pits: np.ndarray = core["lec_pits"]

    # Normalize lap trace so start is 0.0s
    base0 = min(float(trace_ver[0]), float(trace_lec[0]))
    lap_trace: List[LapTracePoint] = []
    for idx in range(req.total_laps):
        vc = ver_comps[idx]
        lc = lec_comps[idx]
        vm = req.tire_models[vc]
        lm = req.tire_models[lc]
        v_wear = float(np.clip(ver_ages[idx] / max(1.0, vm.cliff_lap * 1.35), 0.0, 1.0))
        l_wear = float(np.clip(lec_ages[idx] / max(1.0, lm.cliff_lap * 1.35), 0.0, 1.0))
        lap_trace.append(
            LapTracePoint(
                lap=idx + 1,
                ver_cum_s=round(float(trace_ver[idx] - base0), 2),
                lec_cum_s=round(float(trace_lec[idx] - base0), 2),
                gap_s=round(float(trace_lec[idx] - trace_ver[idx]), 3),
                ver_compound=vc,
                lec_compound=lc,
                ver_tire_wear=round(v_wear, 3),
                lec_tire_wear=round(l_wear, 3),
                ver_pitted=bool(ver_pits[idx]),
                lec_pitted=bool(lec_pits[idx]),
            )
        )

    # 9x9 Undercut/Overcut Pit Window Heatmap around first stop (±4 laps)
    ver_base_p1 = int(req.ver_strategy.pit_laps[0])
    lec_base_p1 = int(req.lec_strategy.pit_laps[0])
    ver_p_range = sorted(
        {int(max(4, min(req.total_laps - 4, ver_base_p1 + d))) for d in range(-4, 5)}
    )
    lec_p_range = sorted(
        {int(max(4, min(req.total_laps - 4, lec_base_p1 + d))) for d in range(-4, 5)}
    )
    heatmap: List[HeatmapCell] = []
    best_undercut_lap = None
    best_win = -1.0

    for vp in ver_p_range:
        vp_list = [vp] + [
            max(vp + 5, min(req.total_laps - 2, p)) for p in req.ver_strategy.pit_laps[1:]
        ]
        vs = DriverStrategy(compounds=req.ver_strategy.compounds, pit_laps=vp_list)
        for lp in lec_p_range:
            lp_list = [lp] + [
                max(lp + 5, min(req.total_laps - 2, p)) for p in req.lec_strategy.pit_laps[1:]
            ]
            ls = DriverStrategy(compounds=req.lec_strategy.compounds, pit_laps=lp_list)
            cell_res = _simulate_core(
                total_laps=req.total_laps,
                base_lap_time_s=req.base_lap_time_s,
                pit_loss_green_s=req.pit_loss_green_s,
                pit_loss_vsc_s=req.pit_loss_vsc_s,
                pit_loss_sc_s=req.pit_loss_sc_s,
                initial_gap_s=req.initial_gap_s,
                sc_prob=req.sc_probability,
                vsc_prob=req.vsc_probability,
                mc_runs=300,
                ver_strategy=vs,
                lec_strategy=ls,
                tire_models=req.tire_models,
                rng=rng,
                return_trace=False,
            )
            wp = float(np.mean(cell_res["ver_wins"]))
            mg = float(np.mean(cell_res["final_gap"]))
            heatmap.append(
                HeatmapCell(
                    ver_pit_lap=vp,
                    lec_pit_lap=lp,
                    ver_win_prob=round(wp, 3),
                    mean_gap_s=round(mg, 2),
                )
            )
            if lp == lec_base_p1 and wp > best_win:
                best_win = wp
                best_undercut_lap = vp

    no_sc_mask = (~sc_occurs) & (~vsc_occurs)
    sc_mask = sc_occurs | vsc_occurs
    no_sc_win = float(np.mean(ver_wins[no_sc_mask])) if np.any(no_sc_mask) else ver_win_prob
    sc_win = float(np.mean(ver_wins[sc_mask])) if np.any(sc_mask) else ver_win_prob

    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    return SimulateResponse(
        ver_win_prob=round(ver_win_prob, 4),
        lec_win_prob=round(lec_win_prob, 4),
        mean_gap_s=round(float(np.mean(final_gap)), 3),
        median_gap_s=round(float(np.median(final_gap)), 3),
        p10_gap_s=round(float(np.percentile(final_gap, 10)), 3),
        p90_gap_s=round(float(np.percentile(final_gap, 90)), 3),
        gap_histogram=histogram,
        lap_trace=lap_trace,
        pit_window_heatmap=heatmap,
        sc_impact_summary=ScImpactSummary(
            no_sc_ver_win_prob=round(no_sc_win, 4),
            sc_ver_win_prob=round(sc_win, 4),
            sc_triggered_pct=round(float(np.mean(sc_occurs)), 4),
            vsc_triggered_pct=round(float(np.mean(vsc_occurs)), 4),
            avg_ver_stops=float(len(req.ver_strategy.pit_laps)),
            undercut_window_lap=best_undercut_lap,
        ),
        elapsed_ms=round(elapsed_ms, 1),
    )
