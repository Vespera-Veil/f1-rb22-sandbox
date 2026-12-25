from __future__ import annotations

from pathlib import Path
from typing import List

import numpy as np

from .models import FastF1LoadRequest, SessionPayload, TrackPoint
from .strategy_engine import fit_tire_degradation

CACHE_DIR = Path(__file__).resolve().parent.parent / "fastf1_cache"


def load_fastf1_session(req: FastF1LoadRequest) -> SessionPayload:
    """Download/load a real F1 session via FastF1 and convert to SessionPayload."""
    try:
        import fastf1
    except ImportError as exc:
        raise RuntimeError(
            "FastF1 is not installed in the active Python environment. Install backend/requirements.txt."
        ) from exc

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    fastf1.Cache.enable_cache(str(CACHE_DIR))

    try:
        session = fastf1.get_session(req.year, req.grand_prix, req.session_type)
        session.load(telemetry=True, laps=True, weather=False, messages=False)
    except Exception as exc:
        raise RuntimeError(
            f"Failed to load FastF1 session ({req.year} {req.grand_prix} {req.session_type}): {exc}"
        ) from exc

    laps = session.laps
    if laps is None or len(laps) == 0:
        raise RuntimeError("Loaded session contains no lap data.")

    def _pick_driver_tel(code: str):
        d_laps = laps.pick_drivers(code)
        if len(d_laps) == 0:
            return None, None
        fastest = d_laps.pick_fastest()
        if fastest is None:
            return None, None
        return fastest, fastest.get_telemetry().add_distance()

    lap_a, tel_a = _pick_driver_tel(req.driver_a.upper())
    lap_b, tel_b = _pick_driver_tel(req.driver_b.upper())
    if tel_a is None or len(tel_a) < 20:
        raise RuntimeError(f"Telemetry unavailable for driver {req.driver_a.upper()}.")

    n_samples = 360
    dist_a = tel_a["Distance"].to_numpy(dtype=np.float64)
    total_len = float(dist_a[-1]) if len(dist_a) else 5000.0
    grid = np.linspace(0.0, total_len, n_samples, endpoint=False)

    # FastF1 coordinates are in tenths of a meter -> divide by 10 to get meters
    x = np.interp(grid, dist_a, tel_a["X"].to_numpy(dtype=np.float64)) / 10.0
    y_plane = np.interp(grid, dist_a, tel_a["Y"].to_numpy(dtype=np.float64)) / 10.0
    z_elev = (
        np.interp(grid, dist_a, tel_a["Z"].to_numpy(dtype=np.float64)) / 10.0
        if "Z" in tel_a.columns
        else np.zeros_like(x)
    )
    speed_a = np.interp(grid, dist_a, tel_a["Speed"].to_numpy(dtype=np.float64))
    throttle_a = np.interp(grid, dist_a, tel_a["Throttle"].to_numpy(dtype=np.float64)) / 100.0
    brake_raw = tel_a["Brake"].to_numpy(dtype=np.float64) if "Brake" in tel_a.columns else np.zeros_like(dist_a)
    brake_a = np.interp(grid, dist_a, brake_raw)
    gear_raw = tel_a["nGear"].to_numpy(dtype=np.float64) if "nGear" in tel_a.columns else np.full_like(dist_a, 4.0)
    gear_a = np.interp(grid, dist_a, gear_raw)

    if tel_b is not None and len(tel_b) >= 20:
        dist_b = tel_b["Distance"].to_numpy(dtype=np.float64)
        speed_b = np.interp(grid, dist_b, tel_b["Speed"].to_numpy(dtype=np.float64))
    else:
        speed_b = speed_a * 0.992

    # Center coordinates in Three.js XZ plane (elevation on Y)
    x -= x.mean()
    y_plane -= y_plane.mean()
    z_elev -= z_elev.min()

    # Keep visual scale consistent with bundled tracks (~550 units wide)
    span = max(float(np.ptp(x)), float(np.ptp(y_plane)), 1.0)
    vis_scale = 580.0 / span
    x *= vis_scale
    y_plane *= vis_scale
    z_elev *= vis_scale * 1.15

    drs_arr = tel_a["DRS"].to_numpy(dtype=np.float64) if "DRS" in tel_a.columns else np.zeros_like(dist_a)
    drs_interp = np.interp(grid, dist_a, drs_arr)

    track_points: List[TrackPoint] = []
    for i in range(n_samples):
        sv = float(speed_a[i])
        th = float(np.clip(throttle_a[i], 0.0, 1.0))
        br = float(np.clip(brake_a[i], 0.0, 1.0))
        active_aero = "straight" if (drs_interp[i] >= 10 or (sv >= 265.0 and th >= 0.88 and br < 0.05)) else "corner"
        frac = i / n_samples
        sector = 1 if frac < 0.33 else (2 if frac < 0.67 else 3)
        track_points.append(
            TrackPoint(
                x=round(float(x[i]), 2),
                y=round(float(z_elev[i]), 2),
                z=round(float(y_plane[i]), 2),
                distance=round(float(grid[i]), 1),
                speed_ver=round(sv, 1),
                speed_lec=round(float(speed_b[i]), 1),
                throttle_ver=round(th, 3),
                brake_ver=round(br, 3),
                gear_ver=int(np.clip(round(gear_a[i]), 1, 8)),
                active_aero_ver=active_aero,
                sector=sector,
            )
        )

    total_laps = int(session.total_laps) if getattr(session, "total_laps", None) else 53
    base_lap_s = float(lap_a["LapTime"].total_seconds()) if lap_a is not None and lap_a["LapTime"] is not None else 92.0
    tire_models = fit_tire_degradation(laps, total_laps=total_laps)

    event_name = str(session.event["EventName"]) if session.event is not None else req.grand_prix
    circuit_name = str(session.event["Location"]) if session.event is not None else req.grand_prix

    return SessionPayload(
        id=f"fastf1_{req.year}_{req.grand_prix.lower().replace(' ', '_')}_{req.session_type.lower()}",
        year=req.year,
        grand_prix=event_name,
        circuit_name=circuit_name,
        total_laps=total_laps,
        pit_loss_green_s=22.5,
        pit_loss_vsc_s=14.5,
        pit_loss_sc_s=10.5,
        base_lap_time_s=round(base_lap_s, 3),
        driver_a=req.driver_a.upper(),
        driver_b=req.driver_b.upper(),
        track_points=track_points,
        tire_models=tire_models,
        source="fastf1",
    )
