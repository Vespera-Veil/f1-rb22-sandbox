export type ActiveAeroMode = "straight" | "corner";
export type Compound = "SOFT" | "MEDIUM" | "HARD";
export type AppTab = "windtunnel" | "lbm" | "strategy";
export type WindCameraPreset = "hero" | "frontWing" | "diffuser" | "topDown";
export type TrackCameraPreset = "overview" | "chaseVer" | "duel" | "pitExit";
export type LbmColorMode = "vorticity" | "speed" | "pressure" | "smoke";
export type LbmPresetId = "rb22_profile" | "active_wing" | "diffuser" | "cylinder";

export interface PitLanePoint {
  x: number;
  y: number;
  z: number;
  is_tunnel: boolean;
  is_pit_box: boolean;
}

export interface TrackPoint {
  x: number;
  y: number;
  z: number;
  distance: number;
  speed_ver: number;
  speed_lec: number;
  throttle_ver: number;
  brake_ver: number;
  gear_ver: number;
  active_aero_ver: ActiveAeroMode;
  sector: 1 | 2 | 3;
}

export interface TireSamplePoint {
  age: number;
  delta_s: number;
}

export interface TireCompoundModel {
  compound: Compound;
  base_offset_s: number;
  linear_deg_s_per_lap: number;
  cliff_lap: number;
  cliff_quad_s: number;
  sample_points: TireSamplePoint[];
}

export interface SessionSummary {
  id: string;
  year: number;
  grand_prix: string;
  circuit_name: string;
  total_laps: number;
  source: "bundled" | "fastf1";
}

export interface SessionPayload {
  id: string;
  year: number;
  grand_prix: string;
  circuit_name: string;
  total_laps: number;
  pit_loss_green_s: number;
  pit_loss_vsc_s: number;
  pit_loss_sc_s: number;
  base_lap_time_s: number;
  driver_a: string;
  driver_b: string;
  track_points: TrackPoint[];
  pit_lane_points?: PitLanePoint[];
  pit_entry_progress?: number | null;
  pit_exit_progress?: number | null;
  tire_models: Record<Compound, TireCompoundModel>;
  source: "bundled" | "fastf1";
}

export interface DriverStrategy {
  compounds: Compound[];
  pit_laps: number[];
}

export interface SimulateRequest {
  session_id: string;
  total_laps: number;
  base_lap_time_s: number;
  pit_loss_green_s: number;
  pit_loss_vsc_s: number;
  pit_loss_sc_s: number;
  initial_gap_s: number;
  sc_probability: number;
  vsc_probability: number;
  mc_runs: number;
  ver_strategy: DriverStrategy;
  lec_strategy: DriverStrategy;
  tire_models: Record<Compound, TireCompoundModel>;
}

export interface GapBin {
  bin_center_s: number;
  count: number;
  winner: "VER" | "LEC";
}

export interface LapTracePoint {
  lap: number;
  ver_cum_s: number;
  lec_cum_s: number;
  gap_s: number;
  ver_compound: Compound;
  lec_compound: Compound;
  ver_tire_wear: number;
  lec_tire_wear: number;
  ver_pitted: boolean;
  lec_pitted: boolean;
}

export interface HeatmapCell {
  ver_pit_lap: number;
  lec_pit_lap: number;
  ver_win_prob: number;
  mean_gap_s: number;
}

export interface ScImpactSummary {
  no_sc_ver_win_prob: number;
  sc_ver_win_prob: number;
  sc_triggered_pct: number;
  vsc_triggered_pct: number;
  avg_ver_stops: number;
  undercut_window_lap: number | null;
}

export interface SimulateResponse {
  ver_win_prob: number;
  lec_win_prob: number;
  mean_gap_s: number;
  median_gap_s: number;
  p10_gap_s: number;
  p90_gap_s: number;
  gap_histogram: GapBin[];
  lap_trace: LapTracePoint[];
  pit_window_heatmap: HeatmapCell[];
  sc_impact_summary: ScImpactSummary;
  elapsed_ms: number;
}

export interface AeroState {
  windSpeedKmh: number;
  activeAeroMode: ActiveAeroMode;
  compound: Compound;
  tireWear: number;
  brakeGlow: number;
  showStreamlines: boolean;
  showParticles: boolean;
  showLbmSlice: boolean;
  showPressureMap: boolean;
  customGlbUrl: string | null;
  customGlbName: string | null;
}

export type LbmShapeKind = "naca" | "cylinder" | "gurney" | "diffuser" | "plate";

export interface LbmShape {
  id: string;
  label: string;
  kind: LbmShapeKind;
  /** Normalized tunnel coordinates: x in [0, 1], y in [0, 1] (0 = bottom floor, 1 = top) */
  x: number;
  y: number;
  /** Chord/diameter in grid pixels */
  size: number;
  thickness: number;
  /** Degrees (positive pitches nose up; negative = downforce inverted wing) */
  angleDeg: number;
  camber: number;
  /** If true, reacts to the 2026 Active Aero Corner/Straight switch */
  isActiveFlap?: boolean;
}
