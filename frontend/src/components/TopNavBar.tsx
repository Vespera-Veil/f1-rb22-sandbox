import React from "react";
import { Wind, Waves, Activity, Eye, EyeOff, Cpu, Zap } from "lucide-react";
import { useSandboxStore } from "../store/useSandboxStore";
import type { AppTab, TrackCameraPreset, WindCameraPreset } from "../types/f1";

const WIND_CAMS: { id: WindCameraPreset; label: string }[] = [
  { id: "hero", label: "整车" },
  { id: "frontWing", label: "前翼" },
  { id: "diffuser", label: "扩散器" },
  { id: "topDown", label: "俯视" },
];

const TRACK_CAMS: { id: TrackCameraPreset; label: string }[] = [
  { id: "overview", label: "全局" },
  { id: "pitExit", label: "P房隧道" },
  { id: "chaseVer", label: "追尾 VER" },
  { id: "duel", label: "双车缠斗" },
];

export const TopNavBar: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    cinemaMode,
    toggleCinemaMode,
    backendOnline,
    fastf1Available,
    windCameraPreset,
    setWindCameraPreset,
    trackCameraPreset,
    setTrackCameraPreset,
  } = useSandboxStore();

  const tabs: { id: AppTab; label: string; sub: string; icon: React.ReactNode }[] = [
    { id: "windtunnel", label: "RB22 风洞", sub: "3D AERO", icon: <Wind className="w-4 h-4" /> },
    { id: "lbm", label: "LBM 实验室", sub: "GPU 2D", icon: <Waves className="w-4 h-4" /> },
    { id: "strategy", label: "策略沙盒", sub: "PIT WALL", icon: <Activity className="w-4 h-4" /> },
  ];

  return (
    <header
      className={`fixed top-3 left-3 right-3 z-40 transition-all duration-300 ${
        cinemaMode ? "opacity-0 -translate-y-4 pointer-events-none" : "opacity-100 translate-y-0"
      }`}
    >
      <div className="hud-panel rounded-2xl px-4 py-2.5 flex items-center justify-between gap-4">
        {/* Brand mark */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative w-9 h-9 rounded-xl bg-gradient-to-br from-[#0B246D] via-[#1E5BFF] to-[#E10600] flex items-center justify-center shadow-[0_0_20px_rgba(30,91,255,0.45)] shrink-0">
            <span className="font-display font-bold text-sm tracking-tight text-white">#3</span>
          </div>
          <div className="hidden sm:block leading-tight truncate">
            <div className="flex items-center gap-2">
              <span className="font-display font-bold text-sm tracking-wider text-white">ORACLE RED BULL RB22</span>
              <span className="px-1.5 py-0.5 text-[10px] font-mono-tech rounded bg-[#1E5BFF]/20 text-[#93C5FD] border border-[#1E5BFF]/40">
                2026
              </span>
            </div>
            <div className="text-[11px] text-slate-400 font-mono-tech tracking-wide">
              VER #3 <span className="text-slate-600">VS</span> LEC #16 · FORD POWERTRAINS
            </div>
          </div>
        </div>

        {/* Workspace tabs */}
        <nav className="flex items-center gap-1 p-1 rounded-xl bg-black/35 border border-white/10">
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  active
                    ? "bg-gradient-to-r from-[#1E5BFF] to-[#0B3AB5] text-white shadow-[0_0_16px_rgba(30,91,255,0.45)]"
                    : "text-slate-400 hover:text-white hover:bg-white/5"
                }`}
              >
                {t.icon}
                <span className="font-display tracking-wide">{t.label}</span>
                <span className={`hidden lg:inline text-[9px] font-mono-tech ${active ? "text-sky-200" : "text-slate-500"}`}>
                  {t.sub}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Camera pills + engine status + Cinema mode */}
        <div className="flex items-center gap-2.5">
          {activeTab === "windtunnel" && (
            <div className="hidden xl:flex items-center gap-1 bg-black/30 rounded-lg p-1 border border-white/10">
              {WIND_CAMS.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setWindCameraPreset(c.id)}
                  className={`px-2 py-1 text-[11px] rounded-md transition cursor-pointer ${
                    windCameraPreset === c.id
                      ? "bg-white/15 text-white font-medium"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}

          {activeTab === "strategy" && (
            <div className="hidden xl:flex items-center gap-1 bg-black/30 rounded-lg p-1 border border-white/10">
              {TRACK_CAMS.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setTrackCameraPreset(c.id)}
                  className={`px-2 py-1 text-[11px] rounded-md transition cursor-pointer ${
                    trackCameraPreset === c.id
                      ? "bg-white/15 text-white font-medium"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}

          <div
            className={`hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-mono-tech border ${
              backendOnline
                ? "bg-emerald-500/12 border-emerald-400/35 text-emerald-300"
                : "bg-amber-500/12 border-amber-400/30 text-amber-300"
            }`}
            title={
              backendOnline
                ? fastf1Available
                  ? "Python FastAPI + FastF1 已在线"
                  : "FastAPI 在线（未检测到 FastF1）"
                : "后端未启动，使用内置本地引擎兜底"
            }
          >
            {backendOnline ? <Zap className="w-3 h-3" /> : <Cpu className="w-3 h-3" />}
            <span>{backendOnline ? "FASTF1 LIVE" : "LOCAL ENGINE"}</span>
          </div>

          <button
            onClick={toggleCinemaMode}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white bg-white/5 hover:bg-white/12 border border-white/10 transition cursor-pointer"
            title="纯净影院模式 (快捷键 H)"
          >
            {cinemaMode ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span className="font-mono-tech text-[10px] hidden sm:inline">H</span>
          </button>
        </div>
      </div>
    </header>
  );
};
