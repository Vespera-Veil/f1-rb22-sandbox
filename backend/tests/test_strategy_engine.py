from __future__ import annotations

import pandas as pd
from fastapi.testclient import TestClient

from app.bundled_data import get_bundled_session
from app.main import app
from app.models import DriverStrategy, SimulateRequest
from app.strategy_engine import fit_tire_degradation, run_monte_carlo_simulation

client = TestClient(app)


def test_health_endpoint() -> None:
    resp = client.get("/api/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"


def test_bundled_sessions_valid() -> None:
    resp = client.get("/api/sessions/bundled")
    assert resp.status_code == 200
    items = resp.json()
    assert len(items) >= 3
    ids = {item["id"] for item in items}
    assert "abudhabi_2026" in ids
    for item in items:
        detail = client.get(f"/api/sessions/bundled/{item['id']}")
        assert detail.status_code == 200
        payload = detail.json()
        assert len(payload["track_points"]) == 360
        assert set(payload["tire_models"].keys()) == {"SOFT", "MEDIUM", "HARD"}
        if item["id"] == "abudhabi_2026":
            assert len(payload["pit_lane_points"]) >= 60
            assert any(p["is_tunnel"] and p["y"] < -2.0 for p in payload["pit_lane_points"])
            assert any(p["is_pit_box"] for p in payload["pit_lane_points"])


def test_fit_tire_degradation_synthetic() -> None:
    rows = []
    for comp, base, slope in [("SOFT", 91.0, 0.11), ("MEDIUM", 91.6, 0.065), ("HARD", 92.2, 0.035)]:
        for age in range(1, 18):
            rows.append(
                {
                    "Compound": comp,
                    "TyreLife": age,
                    "LapNumber": age + 2,
                    "LapTimeSeconds": base + slope * (age - 1) + 0.036 * (53 - (age + 2)),
                }
            )
    models = fit_tire_degradation(pd.DataFrame(rows), total_laps=53)
    assert models["SOFT"].base_offset_s < models["HARD"].base_offset_s
    assert models["SOFT"].linear_deg_s_per_lap > models["HARD"].linear_deg_s_per_lap


def test_monte_carlo_speed_and_sanity() -> None:
    session = get_bundled_session("suzuka_2026")
    assert session is not None

    req_low_sc = SimulateRequest(
        session_id=session.id,
        total_laps=session.total_laps,
        base_lap_time_s=session.base_lap_time_s,
        pit_loss_green_s=session.pit_loss_green_s,
        pit_loss_vsc_s=session.pit_loss_vsc_s,
        pit_loss_sc_s=session.pit_loss_sc_s,
        initial_gap_s=0.0,
        sc_probability=0.0,
        vsc_probability=0.0,
        mc_runs=5000,
        ver_strategy=DriverStrategy(compounds=["MEDIUM", "HARD"], pit_laps=[15]),
        lec_strategy=DriverStrategy(compounds=["HARD", "MEDIUM"], pit_laps=[31]),
        tire_models=session.tire_models,
    )
    res_low = run_monte_carlo_simulation(req_low_sc)
    assert res_low.elapsed_ms < 800.0
    assert 0.0 <= res_low.ver_win_prob <= 1.0
    assert abs(res_low.ver_win_prob + res_low.lec_win_prob - 1.0) < 1e-3
    assert len(res_low.lap_trace) == session.total_laps
    assert len(res_low.pit_window_heatmap) > 0

    req_high_sc = req_low_sc.model_copy(update={"sc_probability": 0.9, "vsc_probability": 0.1})
    res_high = run_monte_carlo_simulation(req_high_sc)
    spread_low = res_low.p90_gap_s - res_low.p10_gap_s
    spread_high = res_high.p90_gap_s - res_high.p10_gap_s
    # Divergent pit laps + high SC probability creates wider strategic outcome spread
    assert spread_high > spread_low


def test_simulate_api_contract() -> None:
    session = get_bundled_session("bahrain_2026")
    assert session is not None
    payload = {
        "session_id": session.id,
        "total_laps": session.total_laps,
        "base_lap_time_s": session.base_lap_time_s,
        "pit_loss_green_s": session.pit_loss_green_s,
        "pit_loss_vsc_s": session.pit_loss_vsc_s,
        "pit_loss_sc_s": session.pit_loss_sc_s,
        "initial_gap_s": -1.2,
        "sc_probability": 0.4,
        "vsc_probability": 0.35,
        "mc_runs": 2000,
        "ver_strategy": {"compounds": ["SOFT", "MEDIUM", "HARD"], "pit_laps": [14, 34]},
        "lec_strategy": {"compounds": ["SOFT", "HARD", "MEDIUM"], "pit_laps": [16, 36]},
        "tire_models": {k: v.model_dump() for k, v in session.tire_models.items()},
    }
    resp = client.post("/api/strategy/simulate", json=payload)
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["gap_histogram"]) == 26
    assert "sc_impact_summary" in body
