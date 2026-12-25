import { create } from "zustand";
import { FALLBACK_SESSIONS, runLocalMonteCarloFallback } from "../data/fallbackSnapshot";
import type {
  ActiveAeroMode,
  AeroState,
  AppTab,
  Compound,
  DriverStrategy,
  SessionPayload,
  SimulateResponse,
  TrackCameraPreset,
  TrackPoint,
  WindCameraPreset,
} from "../types/f1";

const initialSession = FALLBACK_SESSIONS.abudhabi_2026;
const initialVerStrategy: DriverStrategy = {
  compounds: ["MEDIUM", "HARD"],
  pit_laps: [22],
};
const initialLecStrategy: DriverStrategy = {
  compounds: ["MEDIUM", "HARD"],
  pit_laps: [25],
};

const initialSimulation = runLocalMonteCarloFallback({
  session_id: initialSession.id,
  total_laps: initialSession.total_laps,
  base_lap_time_s: initialSession.base_lap_time_s,
  pit_loss_green_s: initialSession.pit_loss_green_s,
  pit_loss_vsc_s: initialSession.pit_loss_vsc_s,
  pit_loss_sc_s: initialSession.pit_loss_sc_s,
  initial_gap_s: 0.4,
  sc_probability: 0.35,
  vsc_probability: 0.4,
  mc_runs: 1500,
  ver_strategy: initialVerStrategy,
  lec_strategy: initialLecStrategy,
  tire_models: initialSession.tire_models,
});

interface SandboxStore {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;

  cinemaMode: boolean;
  toggleCinemaMode: () => void;
  setCinemaMode: (val: boolean) => void;

  backendOnline: boolean;
  fastf1Available: boolean;
  setBackendStatus: (online: boolean, fastf1Available: boolean) => void;

  toastMessage: string | null;
  showToast: (msg: string) => void;

  windCameraPreset: WindCameraPreset;
  setWindCameraPreset: (p: WindCameraPreset) => void;

  trackCameraPreset: TrackCameraPreset;
  setTrackCameraPreset: (p: TrackCameraPreset) => void;

  aeroState: AeroState;
  updateAero: (partial: Partial<AeroState>) => void;
  toggleActiveAero: () => void;

  // Strategy & Telemetry state
  session: SessionPayload;
  setSession: (s: SessionPayload) => void;
  verStrategy: DriverStrategy;
  lecStrategy: DriverStrategy;
  setVerStrategy: (st: DriverStrategy) => void;
  setLecStrategy: (st: DriverStrategy) => void;
  initialGapS: number;
  scProbability: number;
  vscProbability: number;
  setInitialGapS: (v: number) => void;
  setScProbability: (v: number) => void;
  setVscProbability: (v: number) => void;

  simResult: SimulateResponse;
  simLoading: boolean;
  setSimResult: (res: SimulateResponse) => void;
  setSimLoading: (loading: boolean) => void;

  // Track playback
  isPlaying: boolean;
  setIsPlaying: (p: boolean) => void;
  currentLap: number;
  lapProgress: number; // 0..1 around the circuit
  playbackSpeed: number;
  setCurrentLap: (lap: number) => void;
  setLapProgress: (progress: number) => void;
  setPlaybackSpeed: (speed: number) => void;

  // Cross-module bridge
  sendTelemetryToWindTunnel: (point: TrackPoint, compound: Compound, wear: number) => void;
}

let toastTimer: number | null = null;

export const useSandboxStore = create<SandboxStore>((set, get) => ({
  activeTab: "windtunnel",
  setActiveTab: (tab) => set({ activeTab: tab }),

  cinemaMode: false,
  toggleCinemaMode: () => set((s) => ({ cinemaMode: !s.cinemaMode })),
  setCinemaMode: (val) => set({ cinemaMode: val }),

  backendOnline: false,
  fastf1Available: false,
  setBackendStatus: (online, fastf1Available) => set({ backendOnline: online, fastf1Available }),

  toastMessage: null,
  showToast: (msg) => {
    set({ toastMessage: msg });
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => set({ toastMessage: null }), 3200);
  },

  windCameraPreset: "hero",
  setWindCameraPreset: (p) => set({ windCameraPreset: p }),

  trackCameraPreset: "overview",
  setTrackCameraPreset: (p) => set({ trackCameraPreset: p }),

  aeroState: {
    windSpeedKmh: 285,
    activeAeroMode: "corner",
    compound: "MEDIUM",
    tireWear: 0.22,
    brakeGlow: 0.0,
    showStreamlines: true,
    showParticles: true,
    showLbmSlice: true,
    showPressureMap: true,
    customGlbUrl: null,
    customGlbName: null,
  },
  updateAero: (partial) => set((s) => ({ aeroState: { ...s.aeroState, ...partial } })),
  toggleActiveAero: () =>
    set((s) => ({
      aeroState: {
        ...s.aeroState,
        activeAeroMode: s.aeroState.activeAeroMode === "corner" ? "straight" : "corner",
      },
    })),

  session: initialSession,
  setSession: (s) => {
    const p1 = Math.round(s.total_laps * 0.39);
    const p2 = Math.round(s.total_laps * 0.43);
    set({
      session: s,
      currentLap: 1,
      lapProgress: 0,
      verStrategy: { compounds: ["MEDIUM", "HARD"], pit_laps: [p1] },
      lecStrategy: { compounds: ["MEDIUM", "HARD"], pit_laps: [p2] },
    });
  },
  verStrategy: initialVerStrategy,
  lecStrategy: initialLecStrategy,
  setVerStrategy: (st) => {
    set({ verStrategy: st });
    // Keep Wind Tunnel Pirelli sidewall synced with active lap compound
    const { currentLap, aeroState } = get();
    const pit1 = st.pit_laps[0] ?? 999;
    const pit2 = st.pit_laps[1] ?? 999;
    const activeComp = currentLap > pit2 ? st.compounds[2] ?? st.compounds[1] : currentLap > pit1 ? st.compounds[1] : st.compounds[0];
    if (activeComp && activeComp !== aeroState.compound) {
      set((s) => ({ aeroState: { ...s.aeroState, compound: activeComp } }));
    }
  },
  setLecStrategy: (st) => set({ lecStrategy: st }),

  initialGapS: 0.4,
  scProbability: 0.35,
  vscProbability: 0.4,
  setInitialGapS: (v) => set({ initialGapS: v }),
  setScProbability: (v) => set({ scProbability: v }),
  setVscProbability: (v) => set({ vscProbability: v }),

  simResult: initialSimulation,
  simLoading: false,
  setSimResult: (res) => set({ simResult: res }),
  setSimLoading: (loading) => set({ simLoading: loading }),

  isPlaying: true,
  setIsPlaying: (p) => set({ isPlaying: p }),
  currentLap: 14,
  lapProgress: 0.12,
  playbackSpeed: 1,
  setCurrentLap: (lap) => {
    const { simResult, verStrategy } = get();
    const clamped = Math.max(1, Math.min(simResult.lap_trace.length || 53, Math.round(lap)));
    const trace = simResult.lap_trace[clamped - 1];
    const comp: Compound = trace?.ver_compound ?? verStrategy.compounds[0];
    const wear = trace?.ver_tire_wear ?? 0.2;
    set((s) => ({
      currentLap: clamped,
      aeroState: { ...s.aeroState, compound: comp, tireWear: wear },
    }));
  },
  setLapProgress: (progress) => set({ lapProgress: ((progress % 1) + 1) % 1 }),
  setPlaybackSpeed: (speed) => set({ playbackSpeed: speed }),

  sendTelemetryToWindTunnel: (point, compound, wear) => {
    const mode: ActiveAeroMode = point.active_aero_ver;
    set((s) => ({
      activeTab: "windtunnel",
      aeroState: {
        ...s.aeroState,
        windSpeedKmh: Math.round(point.speed_ver),
        activeAeroMode: mode,
        compound,
        tireWear: wear,
        brakeGlow: Math.min(1, point.brake_ver * 1.15),
      },
    }));
    get().showToast(
      `已同步遥测帧 → ${Math.round(point.speed_ver)} km/h · ${mode === "straight" ? "直道低阻 X-Mode" : "弯道高下压 Z-Mode"} · ${compound}`
    );
  },
}));
