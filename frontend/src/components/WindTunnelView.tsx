import React, { useEffect, useRef } from "react";
import { Upload, RotateCcw, Gauge, Flame, Layers, Sparkles, SlidersHorizontal, ArrowUpRight } from "lucide-react";
import { WindTunnelScene } from "../three/WindTunnelScene";
import { useSandboxStore } from "../store/useSandboxStore";
import type { Compound, WindCameraPreset } from "../types/f1";

const COMPOUNDS: { id: Compound; label: string; color: string; bg: string }[] = [
  { id: "SOFT", label: "S 软胎", color: "#E10600", bg: "rgba(225,6,0,0.18)" },
  { id: "MEDIUM", label: "M 中胎", color: "#FFD700", bg: "rgba(255,215,0,0.16)" },
  { id: "HARD", label: "H 硬胎", color: "#F2F4F8", bg: "rgba(242,244,248,0.14)" },
];

export const WindTunnelView: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<WindTunnelScene | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const {
    aeroState,
    updateAero,
    toggleActiveAero,
    windCameraPreset,
    setWindCameraPreset,
    cinemaMode,
    showToast,
    setActiveTab,
  } = useSandboxStore();

  useEffect(() => {
    if (!containerRef.current) return;
    const sc = new WindTunnelScene(containerRef.current, useSandboxStore.getState().aeroState);
    sceneRef.current = sc;
    return () => {
      sc.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setAeroState(aeroState);
  }, [aeroState]);

  useEffect(() => {
    sceneRef.current?.setCameraPreset(windCameraPreset);
  }, [windCameraPreset]);

  // Derived real-time qualitative aero metrics for RB22
  const vNorm = aeroState.windSpeedKmh / 300;
  const isStraight = aeroState.activeAeroMode === "straight";
  const downforceKn = ((isStraight ? 11.8 : 26.4) * vNorm * vNorm).toFixed(1);
  const dragKn = ((isStraight ? 4.4 : 8.9) * vNorm * vNorm).toFixed(1);
  const aeroEff = (Number(downforceKn) / Math.max(0.1, Number(dragKn))).toFixed(2);

  const handleGlbUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (aeroState.customGlbUrl) URL.revokeObjectURL(aeroState.customGlbUrl);
    const url = URL.createObjectURL(file);
    updateAero({ customGlbUrl: url, customGlbName: file.name });
    showToast(`已热替换 3D 模型: ${file.name}`);
  };

  const resetToRB22 = () => {
    if (aeroState.customGlbUrl) URL.revokeObjectURL(aeroState.customGlbUrl);
    updateAero({ customGlbUrl: null, customGlbName: null });
    showToast("已恢复程序化 2026 RB22 #3 底盘");
  };

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#060911]">
      {/* Fullscreen 3D Wind Tunnel Canvas */}
      <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {/* Left Control Deck */}
      <aside
        className={`fixed top-20 left-3 w-76 max-h-[calc(100vh-110px)] overflow-y-auto z-30 transition-all duration-300 ${
          cinemaMode ? "opacity-0 -translate-x-6 pointer-events-none" : "opacity-100 translate-x-0"
        }`}
      >
        <div className="hud-panel rounded-2xl p-4 space-y-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[#38BDF8]" />
              <h2 className="font-display font-semibold text-sm tracking-wider text-white">风洞控制台</h2>
            </div>
            <span className="text-[10px] font-mono-tech text-slate-400">MILTON KEYNES</span>
          </div>

          {/* 2026 Active Aero Switch */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-300 font-medium">2026 主动空气动力 (Active Aero)</span>
              <span className={`font-mono-tech ${isStraight ? "text-cyan-300" : "text-amber-300"}`}>
                {isStraight ? "X-MODE" : "Z-MODE"}
              </span>
            </div>
            <button
              onClick={toggleActiveAero}
              className={`w-full py-2.5 px-3 rounded-xl border text-xs font-display font-semibold tracking-wide transition flex items-center justify-between cursor-pointer ${
                isStraight
                  ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-100 shadow-[0_0_20px_rgba(34,211,238,0.22)]"
                  : "bg-[#1E5BFF]/22 border-[#3B82F6]/55 text-white shadow-[0_0_20px_rgba(30,91,255,0.25)]"
              }`}
            >
              <span>{isStraight ? "直道低阻模式 (翼片打开)" : "弯道高下压力模式 (翼片闭合)"}</span>
              <span className="w-2 h-2 rounded-full animate-subtle-pulse" style={{ background: isStraight ? "#22D3EE" : "#FFD700" }} />
            </button>
          </div>

          {/* Wind Speed Slider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-300 flex items-center gap-1.5">
                <Gauge className="w-3.5 h-3.5 text-sky-400" /> 风洞流速
              </span>
              <span className="font-mono-tech text-white font-semibold">{aeroState.windSpeedKmh} km/h</span>
            </div>
            <input
              type="range"
              min={80}
              max={350}
              value={aeroState.windSpeedKmh}
              onChange={(e) => updateAero({ windSpeedKmh: Number(e.target.value) })}
              className="rb-slider"
            />
            <div className="flex justify-between text-[9px] font-mono-tech text-slate-500">
              <span>80 (低速弯)</span>
              <span>210 (高速S)</span>
              <span>350 (尾速)</span>
            </div>
          </div>

          {/* Brake disc glow */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-300 flex items-center gap-1.5">
                <Flame className="w-3.5 h-3.5 text-orange-400" /> 碳陶刹车盘热辐射
              </span>
              <span className="font-mono-tech text-orange-300">{Math.round(aeroState.brakeGlow * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={aeroState.brakeGlow}
              onChange={(e) => updateAero({ brakeGlow: Number(e.target.value) })}
              className="rb-slider rb-slider-red"
            />
          </div>

          {/* Pirelli Compound Selector (Synced with Strategy!) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-300">Pirelli 胎壁配方（与策略同步）</span>
              <span className="font-mono-tech text-slate-400">磨损 {Math.round(aeroState.tireWear * 100)}%</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {COMPOUNDS.map((c) => {
                const active = aeroState.compound === c.id;
                return (
                  <button
                    key={c.id}
                    onClick={() => updateAero({ compound: c.id })}
                    className={`py-1.5 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                      active ? "scale-[1.02]" : "opacity-60 hover:opacity-100"
                    }`}
                    style={{
                      color: c.color,
                      background: active ? c.bg : "rgba(255,255,255,0.03)",
                      borderColor: active ? c.color : "rgba(255,255,255,0.12)",
                    }}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Flow visualization toggles */}
          <div className="space-y-2 pt-1 border-t border-white/10">
            <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" /> 流场图层叠加
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { key: "showStreamlines" as const, label: "3D 发光流线" },
                { key: "showParticles" as const, label: "涡流烟雾粒子" },
                { key: "showLbmSlice" as const, label: "中轴压差切片" },
                { key: "showPressureMap" as const, label: "Cp 压差着色" },
              ].map((item) => {
                const on = aeroState[item.key];
                return (
                  <button
                    key={item.key}
                    onClick={() => updateAero({ [item.key]: !on })}
                    className={`py-1.5 px-2 rounded-lg text-[11px] border transition cursor-pointer ${
                      on
                        ? "bg-[#1E5BFF]/20 border-[#3B82F6]/45 text-sky-100"
                        : "bg-white/3 border-white/10 text-slate-500 hover:text-slate-300"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom .glb hot-swap */}
          <div className="pt-2 border-t border-white/10 space-y-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".glb,.gltf"
              className="hidden"
              onChange={handleGlbUpload}
            />
            <div className="flex gap-1.5">
              <button
                onClick={() => fileInputRef.current?.click()}
                className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-[11px] bg-white/6 hover:bg-white/12 border border-white/12 text-slate-200 transition cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>热替换 .GLB</span>
              </button>
              {aeroState.customGlbUrl && (
                <button
                  onClick={resetToRB22}
                  className="px-2.5 py-1.5 rounded-lg text-[11px] bg-red-500/15 hover:bg-red-500/25 border border-red-400/35 text-red-200 transition cursor-pointer"
                  title="恢复内置 RB22 模型"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              onClick={() => setActiveTab("lbm")}
              className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-[11px] font-medium bg-gradient-to-r from-cyan-500/18 to-[#1E5BFF]/20 hover:from-cyan-500/28 hover:to-[#1E5BFF]/30 border border-cyan-400/30 text-cyan-100 transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>打开真物理 2D LBM 拖放风洞</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Right Floating Live Aero KPI Card */}
      <div
        className={`fixed top-20 right-3 w-56 z-30 transition-all duration-300 ${
          cinemaMode ? "opacity-0 translate-x-6 pointer-events-none" : "opacity-100 translate-x-0"
        }`}
      >
        <div className="hud-panel rounded-2xl p-4 space-y-3">
          <div className="text-[10px] font-mono-tech text-slate-400 tracking-wider">ESTIMATED AERO LOAD</div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-[10px] text-slate-400">总下压力</div>
              <div className="font-mono-tech text-xl font-bold text-cyan-300">{downforceKn}</div>
              <div className="text-[9px] font-mono-tech text-slate-500">kN (est.)</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">气动阻力</div>
              <div className="font-mono-tech text-xl font-bold text-rose-400">{dragKn}</div>
              <div className="text-[9px] font-mono-tech text-slate-500">kN (est.)</div>
            </div>
          </div>
          <div className="pt-2 border-t border-white/10 flex items-baseline justify-between">
            <span className="text-[11px] text-slate-400">气动效率 L/D</span>
            <span className="font-mono-tech text-lg font-bold text-[#FFD700]">{aeroEff}</span>
          </div>
          <div className="flex items-center justify-between text-[9px] font-mono-tech pt-1">
            <span className="flex items-center gap-1 text-cyan-300">
              <span className="w-2 h-2 rounded-full bg-cyan-400" /> 低压吸附
            </span>
            <span className="flex items-center gap-1 text-rose-400">
              <span className="w-2 h-2 rounded-full bg-rose-500" /> 高压驻点
            </span>
          </div>
        </div>
      </div>

      {/* Bottom Camera Bar */}
      <div
        className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-30 transition-all duration-300 ${
          cinemaMode ? "opacity-0 translate-y-6 pointer-events-none" : "opacity-100 translate-y-0"
        }`}
      >
        <div className="hud-panel-subtle rounded-full px-2 py-1.5 flex items-center gap-1">
          {(
            [
              { id: "hero", label: "整车环绕" },
              { id: "frontWing", label: "前翼主动气动" },
              { id: "diffuser", label: "尾流扩散器" },
              { id: "topDown", label: "俯视洗流" },
            ] as { id: WindCameraPreset; label: string }[]
          ).map((cam) => (
            <button
              key={cam.id}
              onClick={() => setWindCameraPreset(cam.id)}
              className={`px-3.5 py-1 rounded-full text-xs transition cursor-pointer ${
                windCameraPreset === cam.id
                  ? "bg-[#1E5BFF] text-white font-medium shadow-[0_0_12px_rgba(30,91,255,0.6)]"
                  : "text-slate-300 hover:text-white hover:bg-white/10"
              }`}
            >
              {cam.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
