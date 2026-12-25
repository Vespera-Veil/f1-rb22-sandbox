import React, { useEffect, useRef, useState } from "react";
import { Play, Pause, Wind, Download, ShieldAlert, Loader2 } from "lucide-react";
import { Track3DScene } from "../three/Track3DScene";
import { TelemetryCharts } from "./TelemetryCharts";
import { useSandboxStore } from "../store/useSandboxStore";
import { fetchBundledSession, fetchFastF1Session, simulateStrategy } from "../api/client";
import type { Compound, TrackPoint } from "../types/f1";

const COMPOUNDS: Compound[] = ["SOFT", "MEDIUM", "HARD"];
const COMP_BADGE: Record<Compound, { label: string; color: string }> = {
  SOFT: { label: "S", color: "#E10600" },
  MEDIUM: { label: "M", color: "#FFD700" },
  HARD: { label: "H", color: "#F1F5F9" },
};

export const StrategyView: React.FC = () => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<Track3DScene | null>(null);

  const {
    session,
    setSession,
    verStrategy,
    lecStrategy,
    setVerStrategy,
    setLecStrategy,
    initialGapS,
    scProbability,
    vscProbability,
    setInitialGapS,
    setScProbability,
    setVscProbability,
    simResult,
    setSimResult,
    simLoading,
    setSimLoading,
    isPlaying,
    setIsPlaying,
    currentLap,
    setCurrentLap,
    playbackSpeed,
    setPlaybackSpeed,
    trackCameraPreset,
    setTrackCameraPreset,
    cinemaMode,
    backendOnline,
    sendTelemetryToWindTunnel,
    showToast,
  } = useSandboxStore();

  const [livePoint, setLivePoint] = useState<TrackPoint>(session.track_points[0]);
  const [showFastF1Modal, setShowFastF1Modal] = useState(false);
  const [f1Year, setF1Year] = useState(2025);
  const [f1Gp, setF1Gp] = useState("Suzuka");
  const [f1Loading, setF1Loading] = useState(false);

  // Mount 3D circuit scene
  useEffect(() => {
    if (!trackRef.current) return;
    const sc = new Track3DScene(trackRef.current, session, (_u, pt) => {
      setLivePoint(pt);
    });
    sceneRef.current = sc;
    return () => {
      sc.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    sceneRef.current?.loadSession(session);
  }, [session]);

  useEffect(() => {
    sceneRef.current?.setCameraPreset(trackCameraPreset);
  }, [trackCameraPreset]);

  // Sync replay gap & ghost position with current lap trace
  useEffect(() => {
    const trace = simResult.lap_trace[Math.min(simResult.lap_trace.length - 1, Math.max(0, currentLap - 1))];
    sceneRef.current?.updateReplayState({
      isPlaying,
      playbackSpeed,
      gapSeconds: trace?.gap_s ?? initialGapS,
      ghostDeltaSeconds: simResult.median_gap_s,
      verPitted: Boolean(trace?.ver_pitted),
      lecPitted: Boolean(trace?.lec_pitted),
    });
  }, [isPlaying, playbackSpeed, currentLap, simResult, initialGapS]);

  // Debounced Monte Carlo simulation whenever strategy parameters change
  useEffect(() => {
    const timer = window.setTimeout(async () => {
      setSimLoading(true);
      const { result } = await simulateStrategy({
        session_id: session.id,
        total_laps: session.total_laps,
        base_lap_time_s: session.base_lap_time_s,
        pit_loss_green_s: session.pit_loss_green_s,
        pit_loss_vsc_s: session.pit_loss_vsc_s,
        pit_loss_sc_s: session.pit_loss_sc_s,
        initial_gap_s: initialGapS,
        sc_probability: scProbability,
        vsc_probability: vscProbability,
        mc_runs: backendOnline ? 5000 : 1500,
        ver_strategy: verStrategy,
        lec_strategy: lecStrategy,
        tire_models: session.tire_models,
      });
      setSimResult(result);
      setSimLoading(false);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [session, verStrategy, lecStrategy, initialGapS, scProbability, vscProbability, backendOnline, setSimLoading, setSimResult]);

  const switchBundled = async (id: string) => {
    const { session: loaded } = await fetchBundledSession(id);
    setSession(loaded);
    showToast(`已切换赛道快照: ${loaded.grand_prix}`);
  };

  const handleFetchFastF1 = async () => {
    setF1Loading(true);
    try {
      const loaded = await fetchFastF1Session({ year: f1Year, grand_prix: f1Gp, session_type: "R" });
      setSession(loaded);
      setShowFastF1Modal(false);
      showToast(`FastF1 已拉取并缓存: ${loaded.year} ${loaded.grand_prix}`);
    } catch (err) {
      showToast(`FastF1 拉取失败: ${err instanceof Error ? err.message : "请确认后端在线"}`);
    } finally {
      setF1Loading(false);
    }
  };

  const toggleStops = (who: "VER" | "LEC", stops: 1 | 2) => {
    const current = who === "VER" ? verStrategy : lecStrategy;
    const setter = who === "VER" ? setVerStrategy : setLecStrategy;
    if (stops === 1) {
      setter({ compounds: [current.compounds[0], "HARD"], pit_laps: [Math.round(session.total_laps * 0.42)] });
    } else {
      setter({
        compounds: ["SOFT", "MEDIUM", "HARD"],
        pit_laps: [Math.round(session.total_laps * 0.27), Math.round(session.total_laps * 0.62)],
      });
    }
  };

  const cycleCompound = (who: "VER" | "LEC", stintIdx: number) => {
    const current = who === "VER" ? verStrategy : lecStrategy;
    const setter = who === "VER" ? setVerStrategy : setLecStrategy;
    const nextComp = COMPOUNDS[(COMPOUNDS.indexOf(current.compounds[stintIdx]) + 1) % COMPOUNDS.length];
    const nextComps = [...current.compounds];
    nextComps[stintIdx] = nextComp;
    setter({ ...current, compounds: nextComps });
  };

  const activeTrace = simResult.lap_trace[Math.min(simResult.lap_trace.length - 1, Math.max(0, currentLap - 1))];
  const verWinPct = Math.round(simResult.ver_win_prob * 100);
  const lecWinPct = 100 - verWinPct;

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#060911]">
      {/* Fullscreen 3D Circuit Telemetry Canvas */}
      <div ref={trackRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {/* Left Strategy Control Deck */}
      <aside
        className={`fixed top-20 left-3 w-80 max-h-[calc(100vh-110px)] overflow-y-auto z-30 transition-all duration-300 ${
          cinemaMode ? "opacity-0 -translate-x-6 pointer-events-none" : "opacity-100 translate-x-0"
        }`}
      >
        <div className="hud-panel rounded-2xl p-4 space-y-3.5">
          {/* Circuit selector */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex gap-1">
                <button
                  onClick={() => switchBundled("abudhabi_2026")}
                  className={`px-2 py-1 rounded-lg text-[11px] border cursor-pointer whitespace-nowrap ${
                    session.id === "abudhabi_2026"
                      ? "bg-[#1E5BFF]/25 border-cyan-400/60 text-white font-semibold"
                      : "bg-white/4 border-white/10 text-slate-400"
                  }`}
                >
                  阿布扎比 3D
                </button>
                <button
                  onClick={() => switchBundled("suzuka_2026")}
                  className={`px-2 py-1 rounded-lg text-[11px] border cursor-pointer whitespace-nowrap ${
                    session.id === "suzuka_2026"
                      ? "bg-[#1E5BFF]/25 border-blue-400/60 text-white font-semibold"
                      : "bg-white/4 border-white/10 text-slate-400"
                  }`}
                >
                  铃鹿 3D
                </button>
                <button
                  onClick={() => switchBundled("bahrain_2026")}
                  className={`px-2 py-1 rounded-lg text-[11px] border cursor-pointer whitespace-nowrap ${
                    session.id === "bahrain_2026"
                      ? "bg-[#1E5BFF]/25 border-blue-400/60 text-white font-semibold"
                      : "bg-white/4 border-white/10 text-slate-400"
                  }`}
                >
                  巴林
                </button>
              </div>
              <button
                onClick={() => setShowFastF1Modal((v) => !v)}
                className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] bg-white/6 hover:bg-white/12 border border-white/12 text-cyan-200 cursor-pointer shrink-0"
              >
                <Download className="w-3 h-3" /> FastF1
              </button>
            </div>
            {(session.pit_lane_points?.length ?? 0) > 0 && (
              <button
                onClick={() => {
                  setTrackCameraPreset("pitExit");
                  showToast("已切换至 P房地下出站通道（Turn 1 上下交错视角）");
                }}
                className={`w-full py-1.5 px-2.5 rounded-lg text-[11px] border transition cursor-pointer flex items-center justify-center gap-1.5 ${
                  trackCameraPreset === "pitExit"
                    ? "bg-amber-500/25 border-amber-400/60 text-amber-100 font-semibold shadow-[0_0_14px_rgba(245,158,11,0.28)]"
                    : "bg-cyan-500/12 border-cyan-400/35 text-cyan-200 hover:bg-cyan-500/20"
                }`}
              >
                <span>特写：P房上下交错出站隧道</span>
              </button>
            )}
          </div>

          {showFastF1Modal && (
            <div className="p-2.5 rounded-xl bg-black/50 border border-cyan-500/30 space-y-2">
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="number"
                  value={f1Year}
                  min={2018}
                  max={2026}
                  onChange={(e) => setF1Year(Number(e.target.value))}
                  className="bg-white/5 border border-white/15 rounded px-2 py-1 text-xs font-mono-tech text-white"
                />
                <input
                  type="text"
                  value={f1Gp}
                  onChange={(e) => setF1Gp(e.target.value)}
                  placeholder="Suzuka / Monza"
                  className="col-span-2 bg-white/5 border border-white/15 rounded px-2 py-1 text-xs text-white"
                />
              </div>
              <button
                onClick={handleFetchFastF1}
                disabled={f1Loading}
                className="w-full py-1.5 rounded-lg text-xs font-semibold bg-cyan-500/25 hover:bg-cyan-500/35 border border-cyan-400/40 text-cyan-100 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {f1Loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{f1Loading ? "正在从 FastF1 拉取遥测..." : "拉取并拟合轮胎衰减"}</span>
              </button>
            </div>
          )}

          {/* Hero Win Probability Split Bar */}
          <div className="space-y-1.5 pt-1 border-t border-white/10">
            <div className="flex items-end justify-between font-display">
              <div>
                <div className="text-[10px] text-sky-300">VER #3</div>
                <div className="text-2xl font-bold leading-none text-white">{verWinPct}%</div>
              </div>
              <div className="text-center pb-0.5">
                <div className="text-[9px] font-mono-tech text-slate-400">
                  {simLoading ? "模拟中..." : `${backendOnline ? "5,000" : "1,500"} RUNS`}
                </div>
                <div className="text-[11px] font-mono-tech text-[#FFD700]">
                  {simResult.median_gap_s >= 0 ? `+${simResult.median_gap_s.toFixed(1)}s` : `${simResult.median_gap_s.toFixed(1)}s`}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[10px] text-red-400">LEC #16</div>
                <div className="text-2xl font-bold leading-none text-red-300">{lecWinPct}%</div>
              </div>
            </div>
            <div className="w-full h-2.5 rounded-full overflow-hidden flex bg-slate-800">
              <div
                className="h-full bg-gradient-to-r from-[#0B3AB5] to-[#1E5BFF] transition-all duration-300"
                style={{ width: `${verWinPct}%` }}
              />
              <div
                className="h-full bg-gradient-to-r from-[#DC2626] to-[#991B1B] transition-all duration-300"
                style={{ width: `${lecWinPct}%` }}
              />
            </div>
          </div>

          {/* VER #3 Strategy */}
          <div className="p-2.5 rounded-xl bg-[#1E5BFF]/10 border border-[#3B82F6]/30 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-display font-bold text-sky-200">VER #3 进站策略</span>
              <div className="flex gap-1">
                {([1, 2] as const).map((n) => (
                  <button
                    key={n}
                    onClick={() => toggleStops("VER", n)}
                    className={`px-2 py-0.5 text-[10px] rounded cursor-pointer ${
                      verStrategy.pit_laps.length === n ? "bg-[#1E5BFF] text-white" : "bg-white/10 text-slate-300"
                    }`}
                  >
                    {n}停
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {verStrategy.compounds.map((c, idx) => (
                <button
                  key={idx}
                  onClick={() => cycleCompound("VER", idx)}
                  className="px-2.5 py-1 rounded-md text-xs font-mono-tech font-bold border bg-black/40 cursor-pointer"
                  style={{ color: COMP_BADGE[c].color, borderColor: COMP_BADGE[c].color }}
                  title="点击切换轮胎配方"
                >
                  {COMP_BADGE[c].label}
                </button>
              ))}
              <span className="text-[10px] text-slate-400 ml-auto">点击切换配方</span>
            </div>
            {verStrategy.pit_laps.map((pl, idx) => (
              <div key={idx}>
                <div className="flex justify-between text-[10px] mb-0.5">
                  <span className="text-slate-300">第 {idx + 1} 次进站圈</span>
                  <span className="font-mono-tech text-white">LAP {pl}</span>
                </div>
                <input
                  type="range"
                  min={idx === 0 ? 5 : verStrategy.pit_laps[0] + 6}
                  max={idx === 0 ? Math.min(session.total_laps - 8, 38) : session.total_laps - 4}
                  value={pl}
                  onChange={(e) => {
                    const next = [...verStrategy.pit_laps];
                    next[idx] = Number(e.target.value);
                    setVerStrategy({ ...verStrategy, pit_laps: next });
                  }}
                  className="rb-slider"
                />
              </div>
            ))}
          </div>

          {/* LEC #16 Strategy */}
          <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-400/25 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-display font-bold text-red-200">LEC #16 进站策略</span>
              <div className="flex gap-1">
                {([1, 2] as const).map((n) => (
                  <button
                    key={n}
                    onClick={() => toggleStops("LEC", n)}
                    className={`px-2 py-0.5 text-[10px] rounded cursor-pointer ${
                      lecStrategy.pit_laps.length === n ? "bg-red-600 text-white" : "bg-white/10 text-slate-300"
                    }`}
                  >
                    {n}停
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {lecStrategy.compounds.map((c, idx) => (
                <button
                  key={idx}
                  onClick={() => cycleCompound("LEC", idx)}
                  className="px-2.5 py-1 rounded-md text-xs font-mono-tech font-bold border bg-black/40 cursor-pointer"
                  style={{ color: COMP_BADGE[c].color, borderColor: COMP_BADGE[c].color }}
                >
                  {COMP_BADGE[c].label}
                </button>
              ))}
            </div>
            {lecStrategy.pit_laps.map((pl, idx) => (
              <div key={idx}>
                <div className="flex justify-between text-[10px] mb-0.5">
                  <span className="text-slate-300">第 {idx + 1} 次进站圈</span>
                  <span className="font-mono-tech text-red-200">LAP {pl}</span>
                </div>
                <input
                  type="range"
                  min={idx === 0 ? 5 : lecStrategy.pit_laps[0] + 6}
                  max={idx === 0 ? Math.min(session.total_laps - 8, 38) : session.total_laps - 4}
                  value={pl}
                  onChange={(e) => {
                    const next = [...lecStrategy.pit_laps];
                    next[idx] = Number(e.target.value);
                    setLecStrategy({ ...lecStrategy, pit_laps: next });
                  }}
                  className="rb-slider rb-slider-red"
                />
              </div>
            ))}
          </div>

          {/* Race Perturbations (SC/VSC/Initial Gap) */}
          <div className="space-y-2 pt-1 border-t border-white/10">
            <div className="flex items-center gap-1.5 text-[10px] font-mono-tech text-amber-300">
              <ShieldAlert className="w-3.5 h-3.5" /> 蒙特卡洛扰动参数
            </div>
            <div>
              <div className="flex justify-between text-[10px] mb-0.5">
                <span className="text-slate-300">初始差距 (+ = VER 领先)</span>
                <span className="font-mono-tech text-white">{initialGapS >= 0 ? `+${initialGapS.toFixed(1)}s` : `${initialGapS.toFixed(1)}s`}</span>
              </div>
              <input type="range" min={-8} max={8} step={0.2} value={initialGapS} onChange={(e) => setInitialGapS(Number(e.target.value))} className="rb-slider" />
            </div>
            <div>
              <div className="flex justify-between text-[10px] mb-0.5">
                <span className="text-slate-300">安全车 (SC) 概率</span>
                <span className="font-mono-tech text-[#FFD700]">{Math.round(scProbability * 100)}%</span>
              </div>
              <input type="range" min={0} max={1} step={0.05} value={scProbability} onChange={(e) => setScProbability(Number(e.target.value))} className="rb-slider" />
            </div>
            <div>
              <div className="flex justify-between text-[10px] mb-0.5">
                <span className="text-slate-300">虚拟安全车 (VSC) 概率</span>
                <span className="font-mono-tech text-amber-200">{Math.round(vscProbability * 100)}%</span>
              </div>
              <input type="range" min={0} max={1} step={0.05} value={vscProbability} onChange={(e) => setVscProbability(Number(e.target.value))} className="rb-slider" />
            </div>
          </div>
        </div>
      </aside>

      {/* Right Analytics ECharts Stack */}
      <aside
        className={`fixed top-20 right-3 w-[340px] max-h-[calc(100vh-110px)] overflow-y-auto z-30 transition-all duration-300 hidden lg:block ${
          cinemaMode ? "opacity-0 translate-x-6 pointer-events-none" : "opacity-100 translate-x-0"
        }`}
      >
        <TelemetryCharts simResult={simResult} tireModels={session.tire_models} currentLap={currentLap} />
      </aside>

      {/* Bottom Live Telemetry Playback & "Send to Wind Tunnel" Bridge */}
      <div
        className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-30 transition-all duration-300 max-w-[92vw] ${
          cinemaMode ? "opacity-0 translate-y-6 pointer-events-none" : "opacity-100 translate-y-0"
        }`}
      >
        <div className="hud-panel rounded-2xl px-4 py-2.5 flex items-center gap-4">
          <button
            onClick={() => setIsPlaying(!isPlaying)}
            className="w-8 h-8 rounded-full bg-[#1E5BFF] hover:bg-[#3B82F6] flex items-center justify-center text-white cursor-pointer shrink-0"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>

          <div className="flex items-center gap-3 min-w-[215px]">
            <div className="whitespace-nowrap">
              <div className="text-[9px] font-mono-tech text-slate-400">RACE LAP</div>
              <div className="font-mono-tech text-sm font-bold text-white whitespace-nowrap">
                {currentLap} / {session.total_laps}
              </div>
            </div>
            <input
              type="range"
              min={1}
              max={session.total_laps}
              value={currentLap}
              onChange={(e) => setCurrentLap(Number(e.target.value))}
              className="rb-slider w-28"
            />
          </div>

          <div className="hidden md:flex items-center gap-3 border-l border-white/10 pl-3 font-mono-tech text-xs">
            <div>
              <div className="text-[9px] text-slate-400">SPEED</div>
              <div className="text-cyan-300 font-bold">{Math.round(livePoint.speed_ver)} km/h</div>
            </div>
            <div>
              <div className="text-[9px] text-slate-400">GEAR</div>
              <div className="text-white font-bold">G{livePoint.gear_ver}</div>
            </div>
            <div>
              <div className="text-[9px] text-slate-400">AERO</div>
              <div className={livePoint.active_aero_ver === "straight" ? "text-cyan-300 font-bold" : "text-amber-300 font-bold"}>
                {livePoint.active_aero_ver === "straight" ? "X-MODE" : "Z-MODE"}
              </div>
            </div>
          </div>

          <div className="flex gap-1 border-l border-white/10 pl-3">
            {[1, 3].map((spd) => (
              <button
                key={spd}
                onClick={() => setPlaybackSpeed(spd)}
                className={`px-2 py-1 text-[10px] font-mono-tech rounded cursor-pointer ${
                  playbackSpeed === spd ? "bg-white/20 text-white" : "text-slate-400 hover:text-white"
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          {/* Signature Cross-Module Link Button */}
          <button
            onClick={() =>
              sendTelemetryToWindTunnel(
                livePoint,
                activeTrace?.ver_compound ?? verStrategy.compounds[0],
                activeTrace?.ver_tire_wear ?? 0.25
              )
            }
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#1E5BFF] to-cyan-500 text-white text-xs font-display font-semibold shadow-[0_0_16px_rgba(34,211,238,0.4)] hover:brightness-110 transition cursor-pointer whitespace-nowrap"
          >
            <Wind className="w-3.5 h-3.5" />
            <span>送入 3D 风洞</span>
          </button>
        </div>
      </div>
    </div>
  );
};
