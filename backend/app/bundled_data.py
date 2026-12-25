from __future__ import annotations

import math
from typing import Dict, List

import numpy as np

from .models import (
    Compound,
    PitLanePoint,
    SessionPayload,
    SessionSummary,
    TireCompoundModel,
    TireSamplePoint,
    TrackPoint,
)


def _catmull_rom_closed(ctrl: np.ndarray, n_samples: int) -> np.ndarray:
    """Uniformly sample a closed 3D Catmull-Rom spline."""
    m = len(ctrl)
    t_vals = np.linspace(0.0, m, n_samples, endpoint=False)
    pts = np.zeros((n_samples, 3), dtype=np.float64)
    for i, t in enumerate(t_vals):
        seg = int(math.floor(t)) % m
        u = t - math.floor(t)
        p0 = ctrl[(seg - 1) % m]
        p1 = ctrl[seg % m]
        p2 = ctrl[(seg + 1) % m]
        p3 = ctrl[(seg + 2) % m]
        u2 = u * u
        u3 = u2 * u
        pts[i] = 0.5 * (
            (2.0 * p1)
            + (-p0 + p2) * u
            + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u2
            + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * u3
        )
    return pts


def _catmull_rom_open(ctrl: np.ndarray, n_samples: int) -> tuple[np.ndarray, np.ndarray]:
    """Uniformly sample an open 3D Catmull-Rom spline with clamped endpoints."""
    m = len(ctrl)
    t_vals = np.linspace(0.0, m - 1, n_samples, endpoint=True)
    pts = np.zeros((n_samples, 3), dtype=np.float64)
    for i, t in enumerate(t_vals):
        seg = min(m - 2, int(math.floor(t)))
        u = t - seg
        p0 = ctrl[max(0, seg - 1)]
        p1 = ctrl[seg]
        p2 = ctrl[min(m - 1, seg + 1)]
        p3 = ctrl[min(m - 1, seg + 2)]
        u2 = u * u
        u3 = u2 * u
        pts[i] = 0.5 * (
            (2.0 * p1)
            + (-p0 + p2) * u
            + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u2
            + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * u3
        )
    return pts, t_vals


def _build_telemetry_points_with_offset(
    ctrl: np.ndarray,
    total_length_m: float,
    max_speed_kmh: float = 326.0,
    min_speed_kmh: float = 78.0,
    ver_straight_bias: float = 1.8,
    n_samples: int = 360,
) -> tuple[List[TrackPoint], tuple[float, float, float]]:
    raw = _catmull_rom_closed(ctrl, n_samples * 2)
    # Resample by arc length for smooth uniform spacing
    diffs = np.diff(np.vstack([raw, raw[0]]), axis=0)
    seg_len = np.linalg.norm(diffs, axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg_len)])
    perimeter = cum[-1]
    target_d = np.linspace(0.0, perimeter, n_samples, endpoint=False)
    pts = np.column_stack(
        [
            np.interp(target_d, cum, np.append(raw[:, 0], raw[0, 0])),
            np.interp(target_d, cum, np.append(raw[:, 1], raw[0, 1])),
            np.interp(target_d, cum, np.append(raw[:, 2], raw[0, 2])),
        ]
    )

    # Scale horizontally to realistic circuit footprint (~600-800m normalized visual scale)
    mx = float(pts[:, 0].mean())
    min_y = float(pts[:, 1].min())
    mz = float(pts[:, 2].mean())
    pts[:, 0] -= mx
    pts[:, 2] -= mz
    pts[:, 1] -= min_y

    # Compute 2D horizontal curvature for realistic corner speed profile
    prev_p = np.roll(pts[:, [0, 2]], 1, axis=0)
    next_p = np.roll(pts[:, [0, 2]], -1, axis=0)
    v1 = pts[:, [0, 2]] - prev_p
    v2 = next_p - pts[:, [0, 2]]
    n1 = np.linalg.norm(v1, axis=1) + 1e-6
    n2 = np.linalg.norm(v2, axis=1) + 1e-6
    dot = np.clip(np.sum((v1 / n1[:, None]) * (v2 / n2[:, None]), axis=1), -1.0, 1.0)
    angle = np.arccos(dot)
    curvature = angle / (0.5 * (n1 + n2) + 1e-6)

    # Smooth curvature forward/backward to emulate braking before & accelerating out of corners
    kernel = np.exp(-0.5 * (np.linspace(-2.5, 2.5, 13)) ** 2)
    kernel /= kernel.sum()
    curv_pad = np.concatenate([curvature[-6:], curvature, curvature[:6]])
    curv_smooth = np.convolve(curv_pad, kernel, mode="valid")
    curv_norm = np.clip(curv_smooth / (np.percentile(curv_smooth, 96) + 1e-6), 0.0, 1.0)

    # Look-ahead braking profile
    speed_ver = max_speed_kmh - (max_speed_kmh - min_speed_kmh) * (curv_norm ** 0.72)
    # Apply slight forward braking ramp and exit acceleration limit
    for _ in range(3):
        for i in range(n_samples - 1, -1, -1):
            nxt = (i + 1) % n_samples
            speed_ver[i] = min(speed_ver[i], speed_ver[nxt] + 15.0)
        for i in range(n_samples):
            prv = (i - 1) % n_samples
            speed_ver[i] = min(speed_ver[i], speed_ver[prv] + 10.5)

    # LEC profile: slightly stronger mid-corner traction, marginally lower top speed on straights
    speed_lec = np.clip(
        speed_ver - ver_straight_bias * (speed_ver - 220.0) / 100.0 + 1.4 * curv_norm,
        min_speed_kmh - 2.0,
        max_speed_kmh - 2.0,
    )

    points: List[TrackPoint] = []
    for i in range(n_samples):
        sv = float(speed_ver[i])
        sl = float(speed_lec[i])
        s_next = float(speed_ver[(i + 2) % n_samples])
        dv = s_next - sv
        brake = float(np.clip(-dv / 26.0, 0.0, 1.0)) if dv < -3.0 else 0.0
        throttle = (
            float(np.clip(0.35 + (sv - min_speed_kmh) / (max_speed_kmh - min_speed_kmh) * 0.65, 0.0, 1.0))
            if brake < 0.12
            else 0.0
        )
        if sv < 95:
            gear = 2
        elif sv < 130:
            gear = 3
        elif sv < 168:
            gear = 4
        elif sv < 208:
            gear = 5
        elif sv < 248:
            gear = 6
        elif sv < 288:
            gear = 7
        else:
            gear = 8

        active_aero = "straight" if (sv >= 262.0 and throttle >= 0.85 and brake < 0.05) else "corner"
        frac = i / n_samples
        sector = 1 if frac < 0.33 else (2 if frac < 0.67 else 3)
        dist = round(frac * total_length_m, 1)

        points.append(
            TrackPoint(
                x=round(float(pts[i, 0]), 2),
                y=round(float(pts[i, 1]), 2),
                z=round(float(pts[i, 2]), 2),
                distance=dist,
                speed_ver=round(sv, 1),
                speed_lec=round(sl, 1),
                throttle_ver=round(throttle, 3),
                brake_ver=round(brake, 3),
                gear_ver=gear,
                active_aero_ver=active_aero,
                sector=sector,
            )
        )
    return points, (mx, min_y, mz)


def _build_telemetry_points(
    ctrl: np.ndarray,
    total_length_m: float,
    max_speed_kmh: float = 326.0,
    min_speed_kmh: float = 78.0,
    ver_straight_bias: float = 1.8,
    n_samples: int = 360,
) -> List[TrackPoint]:
    points, _ = _build_telemetry_points_with_offset(
        ctrl,
        total_length_m=total_length_m,
        max_speed_kmh=max_speed_kmh,
        min_speed_kmh=min_speed_kmh,
        ver_straight_bias=ver_straight_bias,
        n_samples=n_samples,
    )
    return points


def _nearest_track_progress(track_points: List[TrackPoint], x: float, z: float) -> float:
    best_idx = 0
    best_d2 = float("inf")
    for idx, pt in enumerate(track_points):
        d2 = (pt.x - x) ** 2 + (pt.z - z) ** 2
        if d2 < best_d2:
            best_d2 = d2
            best_idx = idx
    return round(best_idx / max(1, len(track_points)), 4)


def _make_tire_model(
    compound: Compound,
    base_offset_s: float,
    linear_deg_s_per_lap: float,
    cliff_lap: int,
    cliff_quad_s: float,
    max_age: int,
    seed: int,
) -> TireCompoundModel:
    rng = np.random.default_rng(seed)
    samples: List[TireSamplePoint] = []
    for age in range(1, max_age + 1):
        cliff = max(0, age - cliff_lap)
        true_delta = base_offset_s + linear_deg_s_per_lap * (age - 1) + cliff_quad_s * (cliff ** 2)
        noisy = true_delta + float(rng.normal(0.0, 0.085))
        samples.append(TireSamplePoint(age=age, delta_s=round(noisy, 3)))
    return TireCompoundModel(
        compound=compound,
        base_offset_s=base_offset_s,
        linear_deg_s_per_lap=linear_deg_s_per_lap,
        cliff_lap=cliff_lap,
        cliff_quad_s=cliff_quad_s,
        sample_points=samples,
    )


def _build_suzuka() -> SessionPayload:
    # Authentic Suzuka figure-8 layout with overpass bridge elevation on Y axis
    # Coordinates roughly in meters (x, y_elev, z)
    ctrl = np.array(
        [
            [0.0, 0.0, 0.0],          # Start/Finish straight
            [170.0, 0.0, 0.0],        # Approach to T1
            [245.0, 1.5, -18.0],      # T1 Entry
            [260.0, 3.0, -58.0],      # T2 Exit
            [195.0, 4.5, -75.0],      # Esses 1
            [155.0, 6.0, -108.0],     # Esses 2
            [105.0, 7.5, -118.0],     # Esses 3
            [62.0, 8.5, -148.0],      # Dunlop curve
            [-12.0, 10.5, -172.0],    # Degner 1
            [-55.0, 9.0, -148.0],     # Degner 2
            [-85.0, 4.0, -105.0],     # Underpass tunnel approach (LOW)
            [-138.0, 2.5, -118.0],    # Hairpin entry
            [-170.0, 3.0, -152.0],    # Hairpin apex
            [-145.0, 4.0, -185.0],    # Hairpin exit
            [-198.0, 6.0, -210.0],    # 200R sweep
            [-275.0, 8.5, -182.0],    # Spoon entry
            [-310.0, 9.5, -135.0],    # Spoon apex
            [-268.0, 11.0, -105.0],   # Spoon exit
            [-175.0, 13.5, -105.0],   # Back straight climb
            [-90.0, 17.0, -105.0],    # Overpass bridge (HIGH over underpass!)
            [-5.0, 14.0, -78.0],      # 130R high speed left
            [42.0, 8.5, -42.0],       # Approach to Casio chicane
            [-8.0, 3.0, -18.0],       # Casio chicane left-right
            [-120.0, 0.5, 0.0],       # Final straight entry
        ],
        dtype=np.float64,
    )
    tire_models: Dict[Compound, TireCompoundModel] = {
        "SOFT": _make_tire_model("SOFT", 0.0, 0.092, 13, 0.042, 22, 101),
        "MEDIUM": _make_tire_model("MEDIUM", 0.58, 0.058, 22, 0.025, 32, 102),
        "HARD": _make_tire_model("HARD", 1.18, 0.036, 33, 0.015, 42, 103),
    }
    return SessionPayload(
        id="suzuka_2026",
        year=2026,
        grand_prix="Japanese Grand Prix",
        circuit_name="Suzuka International Racing Course",
        total_laps=53,
        pit_loss_green_s=22.4,
        pit_loss_vsc_s=14.2,
        pit_loss_sc_s=10.4,
        base_lap_time_s=90.8,
        driver_a="VER",
        driver_b="LEC",
        track_points=_build_telemetry_points(
            ctrl, total_length_m=5807.0, max_speed_kmh=328.0, min_speed_kmh=74.0, ver_straight_bias=2.4
        ),
        tire_models=tire_models,
        source="bundled",
    )


def _build_bahrain() -> SessionPayload:
    # Sakhir heavy-braking desert layout
    ctrl = np.array(
        [
            [0.0, 0.0, 0.0],
            [185.0, 0.8, 0.0],
            [245.0, 1.5, -14.0],
            [205.0, 1.2, -55.0],
            [125.0, 3.0, -72.0],
            [140.0, 5.2, -165.0],
            [62.0, 5.5, -192.0],
            [12.0, 3.5, -135.0],
            [-45.0, 2.0, -142.0],
            [-58.0, 1.0, -195.0],
            [-145.0, 2.5, -210.0],
            [-198.0, 3.2, -145.0],
            [-130.0, 2.8, -110.0],
            [-215.0, 3.8, -42.0],
            [-180.0, 2.0, 18.0],
            [-115.0, 0.5, 10.0],
        ],
        dtype=np.float64,
    )
    tire_models: Dict[Compound, TireCompoundModel] = {
        "SOFT": _make_tire_model("SOFT", 0.0, 0.135, 11, 0.058, 20, 201),
        "MEDIUM": _make_tire_model("MEDIUM", 0.62, 0.088, 18, 0.036, 28, 202),
        "HARD": _make_tire_model("HARD", 1.25, 0.054, 27, 0.022, 38, 203),
    }
    return SessionPayload(
        id="bahrain_2026",
        year=2026,
        grand_prix="Bahrain Grand Prix",
        circuit_name="Bahrain International Circuit",
        total_laps=57,
        pit_loss_green_s=23.2,
        pit_loss_vsc_s=14.8,
        pit_loss_sc_s=10.8,
        base_lap_time_s=94.2,
        driver_a="VER",
        driver_b="LEC",
        track_points=_build_telemetry_points(
            ctrl, total_length_m=5412.0, max_speed_kmh=331.0, min_speed_kmh=68.0, ver_straight_bias=2.1
        ),
        tire_models=tire_models,
        source="bundled",
    )


def _build_abudhabi() -> SessionPayload:
    # Authentic Yas Marina Circuit (counter-clockwise) with Turn 1 bridge over the subterranean pit exit tunnel
    ctrl = np.array(
        [
            [-120.0, 2.0, 0.0],
            [0.0, 2.0, 0.0],
            [115.0, 2.4, 0.0],
            [152.0, 3.6, -14.0],
            [148.0, 3.8, -46.0],     # Turn 1 overpass bridge deck (directly above pit exit tunnel)
            [140.0, 4.0, -76.0],
            [128.0, 4.2, -118.0],    # T2-T3-T4 fast Esses
            [156.0, 5.0, -168.0],
            [132.0, 4.5, -218.0],
            [144.0, 3.5, -254.0],    # T5 Hairpin
            [120.0, 3.0, -268.0],
            [94.0, 2.8, -246.0],
            [-20.0, 2.5, -238.0],    # 1.2 km Back Straight
            [-165.0, 2.2, -230.0],
            [-224.0, 2.2, -222.0],   # T6-T7 Chicane
            [-212.0, 2.2, -190.0],
            [-182.0, 2.2, -180.0],
            [-55.0, 2.4, -172.0],    # Second Straight
            [42.0, 2.6, -158.0],
            [68.0, 3.8, -124.0],     # Banked T9 Marsa Corner
            [36.0, 3.2, -88.0],
            [-28.0, 2.5, -88.0],
            [-88.0, 2.2, -92.0],     # Marina Run
            [-144.0, 2.0, -76.0],
            [-180.0, 2.0, -56.0],    # T12-T14 Yas Hotel section
            [-192.0, 2.0, -24.0],
            [-166.0, 2.0, -2.0],
            [-162.0, 2.0, 24.0],     # Final T15-T16
            [-128.0, 2.0, 12.0],
        ],
        dtype=np.float64,
    )
    pit_ctrl = np.array(
        [
            [-130.0, 2.0, 4.0],      # Pit entry off final corner
            [-105.0, 2.0, -14.0],
            [-75.0, 2.0, -22.0],
            [-65.0, 2.0, -22.0],     # P房 pit boxes start
            [0.0, 2.0, -22.0],
            [75.0, 2.0, -22.0],      # P房 pit boxes end
            [92.0, 1.0, -22.0],      # Pit exit tunnel dive entry
            [116.0, -4.2, -26.0],
            [136.0, -8.5, -36.0],
            [154.0, -9.0, -48.0],    # Directly underneath Turn 1 (main y=3.8 vs tunnel y=-9.0)
            [174.0, -7.2, -68.0],    # Emerges on outside (driver's right) of T1/T2
            [170.0, -2.5, -94.0],    # Climbing uphill ramp
            [155.0, 2.0, -114.0],
            [138.0, 4.1, -130.0],    # Merges smoothly onto outside of T2/T3
        ],
        dtype=np.float64,
    )

    track_points, (mx, min_y, mz) = _build_telemetry_points_with_offset(
        ctrl, total_length_m=5281.0, max_speed_kmh=324.0, min_speed_kmh=70.0, ver_straight_bias=2.2
    )
    pit_raw, pit_t = _catmull_rom_open(pit_ctrl, 96)
    pit_lane_points: List[PitLanePoint] = []
    for p, t in zip(pit_raw, pit_t):
        y_raw = float(p[1])
        is_pit_box = 2.8 <= float(t) <= 5.2
        is_tunnel = (5.85 <= float(t) <= 11.15) and (y_raw < 1.2)
        pit_lane_points.append(
            PitLanePoint(
                x=round(float(p[0]) - mx, 2),
                y=round(y_raw - min_y, 2),
                z=round(float(p[2]) - mz, 2),
                is_tunnel=is_tunnel,
                is_pit_box=is_pit_box,
            )
        )

    pit_entry_progress = _nearest_track_progress(track_points, pit_lane_points[0].x, pit_lane_points[0].z)
    pit_exit_progress = _nearest_track_progress(track_points, pit_lane_points[-1].x, pit_lane_points[-1].z)

    # Yas Marina C3/C4/C5 softer compound selection
    tire_models: Dict[Compound, TireCompoundModel] = {
        "SOFT": _make_tire_model("SOFT", 0.0, 0.125, 12, 0.052, 22, 301),
        "MEDIUM": _make_tire_model("MEDIUM", 0.56, 0.072, 20, 0.030, 32, 302),
        "HARD": _make_tire_model("HARD", 1.15, 0.042, 31, 0.018, 44, 303),
    }
    return SessionPayload(
        id="abudhabi_2026",
        year=2026,
        grand_prix="Abu Dhabi Grand Prix",
        circuit_name="Yas Marina Circuit",
        total_laps=58,
        pit_loss_green_s=21.8,
        pit_loss_vsc_s=13.6,
        pit_loss_sc_s=9.8,
        base_lap_time_s=86.8,
        driver_a="VER",
        driver_b="LEC",
        track_points=track_points,
        pit_lane_points=pit_lane_points,
        pit_entry_progress=pit_entry_progress,
        pit_exit_progress=pit_exit_progress,
        tire_models=tire_models,
        source="bundled",
    )


BUNDLED_SESSIONS: Dict[str, SessionPayload] = {
    "abudhabi_2026": _build_abudhabi(),
    "suzuka_2026": _build_suzuka(),
    "bahrain_2026": _build_bahrain(),
}


def list_bundled_summaries() -> List[SessionSummary]:
    return [
        SessionSummary(
            id=s.id,
            year=s.year,
            grand_prix=s.grand_prix,
            circuit_name=s.circuit_name,
            total_laps=s.total_laps,
            source=s.source,
        )
        for s in BUNDLED_SESSIONS.values()
    ]


def get_bundled_session(session_id: str) -> SessionPayload | None:
    return BUNDLED_SESSIONS.get(session_id)
