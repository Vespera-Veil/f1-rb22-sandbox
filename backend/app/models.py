from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field

ActiveAeroMode = Literal["straight", "corner"]
Compound = Literal["SOFT", "MEDIUM", "HARD"]


class TrackPoint(BaseModel):
    x: float
    y: float
    z: float
    distance: float
    speed_ver: float
    speed_lec: float
    throttle_ver: float
    brake_ver: float
    gear_ver: int
    active_aero_ver: ActiveAeroMode
    sector: Literal[1, 2, 3]


class PitLanePoint(BaseModel):
    x: float
    y: float
    z: float
    is_tunnel: bool = False
    is_pit_box: bool = False


class TireSamplePoint(BaseModel):
    age: int
    delta_s: float


class TireCompoundModel(BaseModel):
    compound: Compound
    base_offset_s: float
    linear_deg_s_per_lap: float
    cliff_lap: int
    cliff_quad_s: float
    sample_points: List[TireSamplePoint] = Field(default_factory=list)


class SessionSummary(BaseModel):
    id: str
    year: int
    grand_prix: str
    circuit_name: str
    total_laps: int
    source: Literal["bundled", "fastf1"]


class SessionPayload(BaseModel):
    id: str
    year: int
    grand_prix: str
    circuit_name: str
    total_laps: int
    pit_loss_green_s: float
    pit_loss_vsc_s: float
    pit_loss_sc_s: float
    base_lap_time_s: float
    driver_a: str = "VER"
    driver_b: str = "LEC"
    track_points: List[TrackPoint]
    pit_lane_points: List[PitLanePoint] = Field(default_factory=list)
    pit_entry_progress: Optional[float] = None
    pit_exit_progress: Optional[float] = None
    tire_models: Dict[Compound, TireCompoundModel]
    source: Literal["bundled", "fastf1"] = "bundled"


class DriverStrategy(BaseModel):
    compounds: List[Compound] = Field(..., min_length=2, max_length=3)
    pit_laps: List[int] = Field(..., min_length=1, max_length=2)


class SimulateRequest(BaseModel):
    session_id: str = "suzuka_2026"
    total_laps: int = Field(53, ge=15, le=90)
    base_lap_time_s: float = Field(91.5, ge=50.0, le=150.0)
    pit_loss_green_s: float = Field(22.5, ge=12.0, le=35.0)
    pit_loss_vsc_s: float = Field(14.5, ge=7.0, le=25.0)
    pit_loss_sc_s: float = Field(10.5, ge=5.0, le=22.0)
    initial_gap_s: float = Field(0.0, ge=-25.0, le=25.0)
    sc_probability: float = Field(0.35, ge=0.0, le=1.0)
    vsc_probability: float = Field(0.40, ge=0.0, le=1.0)
    mc_runs: int = Field(5000, ge=200, le=20000)
    ver_strategy: DriverStrategy
    lec_strategy: DriverStrategy
    tire_models: Dict[Compound, TireCompoundModel]


class GapBin(BaseModel):
    bin_center_s: float
    count: int
    winner: Literal["VER", "LEC"]


class LapTracePoint(BaseModel):
    lap: int
    ver_cum_s: float
    lec_cum_s: float
    gap_s: float
    ver_compound: Compound
    lec_compound: Compound
    ver_tire_wear: float
    lec_tire_wear: float
    ver_pitted: bool
    lec_pitted: bool


class HeatmapCell(BaseModel):
    ver_pit_lap: int
    lec_pit_lap: int
    ver_win_prob: float
    mean_gap_s: float


class ScImpactSummary(BaseModel):
    no_sc_ver_win_prob: float
    sc_ver_win_prob: float
    sc_triggered_pct: float
    vsc_triggered_pct: float
    avg_ver_stops: float
    undercut_window_lap: Optional[int] = None


class SimulateResponse(BaseModel):
    ver_win_prob: float
    lec_win_prob: float
    mean_gap_s: float
    median_gap_s: float
    p10_gap_s: float
    p90_gap_s: float
    gap_histogram: List[GapBin]
    lap_trace: List[LapTracePoint]
    pit_window_heatmap: List[HeatmapCell]
    sc_impact_summary: ScImpactSummary
    elapsed_ms: float


class FastF1LoadRequest(BaseModel):
    year: int = Field(2025, ge=2018, le=2026)
    grand_prix: str = Field("Suzuka", min_length=2, max_length=60)
    session_type: str = Field("R", min_length=1, max_length=4)
    driver_a: str = Field("VER", min_length=2, max_length=4)
    driver_b: str = Field("LEC", min_length=2, max_length=4)
