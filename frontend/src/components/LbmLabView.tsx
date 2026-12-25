import React, { useEffect, useRef, useState } from "react";
import { RotateCcw, Plus, Trash2, Paintbrush, Eraser, Move, Wind, AlertTriangle } from "lucide-react";
import * as echarts from "echarts";
import {
  getLbmPresetShapes,
  LbmSolverGPU,
  type LbmMetrics,
} from "../three/LbmSolverGPU";
import { useSandboxStore } from "../store/useSandboxStore";
import type { LbmColorMode, LbmPresetId, LbmShape, LbmShapeKind } from "../types/f1";

const PRESETS: { id: LbmPresetId; label: string; desc: string }[] = [
  { id: "rb22_profile", label: "RB22 整车侧视剖面", desc: "前翼+座舱+文丘里底板+主动尾翼" },
  { id: "active_wing", label: "2026 主动双层尾翼", desc: "NACA翼型+主动翼片+Gurney襟翼" },
  { id: "diffuser", label: "文丘里扩散器", desc: "地面效应低压抽吸实验" },
  { id: "cylinder", label: "卡门涡街圆柱", desc: "教科书级周期性交替涡街" },
];

const COLOR_MODES: { id: LbmColorMode; label: string }[] = [
  { id: "vorticity", label: "涡量 + 烟带" },
  { id: "speed", label: "流速分布" },
  { id: "pressure", label: "压差 ΔP" },
  { id: "smoke", label: "纯烟雾" },
];

export const LbmLabView: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sparkRef = useRef<HTMLDivElement | null>(null);
  const sparkChart = useRef<echarts.ECharts | null>(null);
  const solverRef = useRef<LbmSolverGPU | null>(null);

  const { aeroState, updateAero, toggleActiveAero, cinemaMode } = useSandboxStore();

  const [preset, setPreset] = useState<LbmPresetId>("rb22_profile");
  const [colorMode, setColorMode] = useState<LbmColorMode>("vorticity");
  const [shapes, setShapes] = useState<LbmShape[]>(() => getLbmPresetShapes("rb22_profile"));
  const [selectedId, setSelectedId] = useState<string | null>("rw_flap");
  const [tau, setTau] = useState(0.6);
  const [groundEffect, setGroundEffect] = useState(true);
  const [tool, setTool] = useState<"drag" | "brush" | "erase">("drag");
  const [gpuError, setGpuError] = useState<string | null>(null);

  const [metrics, setMetrics] = useState<LbmMetrics>({
    cl: 1.85,
    cd: 0.62,
    ld: 2.98,
    reApprox: 210,
    fps: 60,
    mode: "float32",
  });
  const historyRef = useRef<{ cl: number[]; cd: number[] }>({ cl: [], cd: [] });
  const dragStateRef = useRef<{ id: string | null; active: boolean }>({ id: null, active: false });

  // Initialize GPU WebGL2 LBM solver
  useEffect(() => {
    if (!canvasRef.current) return;
    try {
      const solver = new LbmSolverGPU(canvasRef.current, (m) => {
        setMetrics(m);
        const h = historyRef.current;
        h.cl.push(m.cl);
        h.cd.push(m.cd);
        if (h.cl.length > 50) {
          h.cl.shift();
          h.cd.shift();
        }
        sparkChart.current?.setOption({
          series: [{ data: [...h.cl] }, { data: [...h.cd] }],
        });
      });
      solver.setWindSpeedKmh(aeroState.windSpeedKmh);
      solver.setActiveAero(aeroState.activeAeroMode);
      solver.setViscosityTau(tau);
      solver.setColorMode(colorMode);
      solver.setGroundEffect(groundEffect);
      solverRef.current = solver;
      setGpuError(null);
    } catch (err) {
      setGpuError(err instanceof Error ? err.message : "WebGL2 LBM 初始化失败");
    }
    return () => {
      solverRef.current?.dispose();
      solverRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Init live Cl/Cd sparkline EChart
  useEffect(() => {
    if (!sparkRef.current) return;
    const chart = echarts.init(sparkRef.current, undefined, { renderer: "canvas" });
    chart.setOption({
      animation: false,
      grid: { left: 4, right: 4, top: 8, bottom: 4 },
      xAxis: { type: "category", show: false, data: Array.from({ length: 50 }, (_, i) => i) },
      yAxis: { type: "value", show: false },
      series: [
        { name: "CL", type: "line", smooth: true, showSymbol: false, lineStyle: { width: 2, color: "#22D3EE" }, data: [] },
        { name: "CD", type: "line", smooth: true, showSymbol: false, lineStyle: { width: 1.5, color: "#F43F5E" }, data: [] },
      ],
    });
    sparkChart.current = chart;
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(sparkRef.current);
    return () => {
      ro.disconnect();
      chart.dispose();
      sparkChart.current = null;
    };
  }, []);

  useEffect(() => {
    solverRef.current?.setWindSpeedKmh(aeroState.windSpeedKmh);
  }, [aeroState.windSpeedKmh]);

  useEffect(() => {
    solverRef.current?.setActiveAero(aeroState.activeAeroMode);
  }, [aeroState.activeAeroMode]);

  useEffect(() => {
    solverRef.current?.setColorMode(colorMode);
  }, [colorMode]);

  useEffect(() => {
    solverRef.current?.setViscosityTau(tau);
  }, [tau]);

  useEffect(() => {
    solverRef.current?.setGroundEffect(groundEffect);
  }, [groundEffect]);

  useEffect(() => {
    solverRef.current?.setShapes(shapes);
  }, [shapes]);

  const applyPreset = (id: LbmPresetId) => {
    setPreset(id);
    const next = getLbmPresetShapes(id);
    setShapes(next);
    setSelectedId(next[next.length - 1]?.id ?? null);
    solverRef.current?.clearBrush();
    solverRef.current?.resetField();
  };

  const addShape = (kind: LbmShapeKind) => {
    const id = `${kind}_${Date.now()}`;
    const shape: LbmShape =
      kind === "cylinder"
        ? { id, label: "圆柱障碍", kind, x: 0.35, y: 0.5, size: 28, thickness: 1, angleDeg: 0, camber: 0 }
        : kind === "gurney"
          ? { id, label: "格尼襟翼", kind, x: 0.5, y: 0.5, size: 16, thickness: 0.3, angleDeg: 0, camber: 0 }
          : kind === "diffuser"
            ? { id, label: "文丘里板", kind, x: 0.45, y: 0.16, size: 88, thickness: 0.14, angleDeg: 0, camber: 0 }
            : { id, label: "NACA 翼型", kind: "naca", x: 0.42, y: 0.52, size: 54, thickness: 0.15, angleDeg: -16, camber: -0.1, isActiveFlap: true };
    setShapes((prev) => [...prev, shape]);
    setSelectedId(id);
    setTool("drag");
  };

  const selectedShape = shapes.find((s) => s.id === selectedId) ?? null;

  const updateSelected = (patch: Partial<LbmShape>) => {
    if (!selectedId) return;
    setShapes((prev) => prev.map((s) => (s.id === selectedId ? { ...s, ...patch } : s)));
  };

  const getNormCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.02, Math.min(0.98, 1 - (e.clientY - rect.top) / rect.height));
    return { nx, ny };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { nx, ny } = getNormCoords(e);
    e.currentTarget.setPointerCapture(e.pointerId);

    if (tool === "brush" || tool === "erase") {
      dragStateRef.current = { id: null, active: true };
      solverRef.current?.paintBrush(nx, ny, 7, tool === "erase");
      return;
    }

    // Hit-test closest parametric shape
    let best: LbmShape | null = null;
    let bestD = 0.09;
    for (const sh of shapes) {
      const d = Math.hypot(sh.x - nx, (sh.y - ny) * 0.6);
      if (d < bestD) {
        bestD = d;
        best = sh;
      }
    }
    if (best) {
      setSelectedId(best.id);
      dragStateRef.current = { id: best.id, active: true };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStateRef.current.active) return;
    const { nx, ny } = getNormCoords(e);
    if (tool === "brush" || tool === "erase") {
      solverRef.current?.paintBrush(nx, ny, 7, tool === "erase");
      return;
    }
    const id = dragStateRef.current.id;
    if (!id) return;
    setShapes((prev) => prev.map((s) => (s.id === id ? { ...s, x: nx, y: ny } : s)));
  };

  const handlePointerUp = () => {
    dragStateRef.current = { id: null, active: false };
  };

  const isStraight = aeroState.activeAeroMode === "straight";

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#060911]">
      {/* Fullscreen WebGL2 D2Q9 LBM Canvas */}
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`w-full h-full block touch-none ${tool === "drag" ? "cursor-move" : "cursor-crosshair"}`}
      />

      {/* Interactive drag handles overlay (hidden in Cinema Mode) */}
      {!cinemaMode && tool === "drag" && (
        <div className="pointer-events-none fixed inset-0 z-10">
          {shapes.map((sh) => {
            const active = sh.id === selectedId;
            return (
              <div
                key={sh.id}
                className={`absolute -translate-x-1/2 translate-y-1/2 px-1.5 py-0.5 rounded text-[9px] font-mono-tech transition-opacity ${
                  active
                    ? "bg-[#1E5BFF]/85 text-white border border-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.6)] opacity-100"
                    : "bg-black/45 text-slate-300 border border-white/15 opacity-55"
                }`}
                style={{ left: `${sh.x * 100}%`, bottom: `${sh.y * 100}%` }}
              >
                {sh.label}
              </div>
            );
          })}
        </div>
      )}

      {gpuError && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6">
          <div className="hud-panel rounded-2xl p-6 max-w-md space-y-3 border-red-500/40">
            <div className="flex items-center gap-2 text-red-400 font-display font-semibold">
              <AlertTriangle className="w-5 h-5" /> WebGL2 GPU 求解器受限
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">{gpuError}</p>
          </div>
        </div>
      )}

      {/* Left Control Panel */}
      <aside
        className={`fixed top-20 left-3 w-76 max-h-[calc(100vh-110px)] overflow-y-auto z-30 transition-all duration-300 ${
          cinemaMode ? "opacity-0 -translate-x-6 pointer-events-none" : "opacity-100 translate-x-0"
        }`}
      >
        <div className="hud-panel rounded-2xl p-4 space-y-3.5">
          <div className="flex items-center justify-between border-b border-white/10 pb-2">
            <div className="flex items-center gap-2">
              <Wind className="w-4 h-4 text-cyan-400" />
              <h2 className="font-display font-semibold text-sm tracking-wider">D2Q9 LBM 风洞</h2>
            </div>
            <span className="text-[10px] font-mono-tech text-emerald-300">
              {metrics.fps} FPS · {metrics.mode}
            </span>
          </div>

          {/* Preset selector */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-mono-tech text-slate-400">气动预设 PRESETS</div>
            <div className="grid grid-cols-1 gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => applyPreset(p.id)}
                  className={`text-left px-2.5 py-1.5 rounded-lg border transition cursor-pointer ${
                    preset === p.id
                      ? "bg-[#1E5BFF]/22 border-[#3B82F6]/55 text-white"
                      : "bg-white/4 border-white/10 text-slate-300 hover:bg-white/8"
                  }`}
                >
                  <div className="text-[11px] font-semibold">{p.label}</div>
                  <div className="text-[9px] text-slate-400">{p.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Visualization channel */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-mono-tech text-slate-400">可视化通道 CHANNEL</div>
            <div className="grid grid-cols-2 gap-1.5">
              {COLOR_MODES.map((m) => (
                <button
                  key={m.id}
                  onClick={() => setColorMode(m.id)}
                  className={`py-1.5 rounded-lg text-[11px] border transition cursor-pointer ${
                    colorMode === m.id
                      ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-100"
                      : "bg-white/4 border-white/10 text-slate-400 hover:text-white"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* 2026 Active Aero Sync */}
          <button
            onClick={toggleActiveAero}
            className={`w-full py-2 px-3 rounded-xl border text-[11px] font-display font-semibold flex items-center justify-between cursor-pointer transition ${
              isStraight
                ? "bg-cyan-500/18 border-cyan-400/50 text-cyan-100"
                : "bg-[#1E5BFF]/20 border-[#3B82F6]/50 text-white"
            }`}
          >
            <span>2026 主动翼片: {isStraight ? "STRAIGHT 低阻" : "CORNER 高下压"}</span>
            <span className="w-2 h-2 rounded-full" style={{ background: isStraight ? "#22D3EE" : "#FFD700" }} />
          </button>

          {/* Tunnel speed & viscosity */}
          <div className="space-y-2.5 pt-1">
            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-300">来流风速</span>
                <span className="font-mono-tech text-white">{aeroState.windSpeedKmh} km/h</span>
              </div>
              <input
                type="range"
                min={80}
                max={350}
                value={aeroState.windSpeedKmh}
                onChange={(e) => updateAero({ windSpeedKmh: Number(e.target.value) })}
                className="rb-slider"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-300">粘性松弛 τ (Re ≈ {metrics.reApprox})</span>
                <span className="font-mono-tech text-white">{tau.toFixed(3)}</span>
              </div>
              <input
                type="range"
                min={0.56}
                max={0.82}
                step={0.01}
                value={tau}
                onChange={(e) => setTau(Number(e.target.value))}
                className="rb-slider"
              />
            </div>
          </div>

          {/* Ground effect + Reset */}
          <div className="flex gap-1.5 pt-1">
            <button
              onClick={() => setGroundEffect(!groundEffect)}
              className={`flex-1 py-1.5 rounded-lg text-[11px] border cursor-pointer transition ${
                groundEffect
                  ? "bg-emerald-500/18 border-emerald-400/40 text-emerald-200"
                  : "bg-white/4 border-white/10 text-slate-400"
              }`}
            >
              移动地面效应: {groundEffect ? "开" : "关"}
            </button>
            <button
              onClick={() => {
                solverRef.current?.clearBrush();
                solverRef.current?.resetField();
              }}
              className="px-2.5 py-1.5 rounded-lg text-[11px] bg-white/6 hover:bg-white/12 border border-white/12 text-slate-200 cursor-pointer flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" /> 重置
            </button>
          </div>

          {/* Interaction Tool + Add Component */}
          <div className="pt-2 border-t border-white/10 space-y-2">
            <div className="grid grid-cols-3 gap-1">
              {[
                { id: "drag" as const, icon: <Move className="w-3.5 h-3.5" />, label: "拖放" },
                { id: "brush" as const, icon: <Paintbrush className="w-3.5 h-3.5" />, label: "画笔" },
                { id: "erase" as const, icon: <Eraser className="w-3.5 h-3.5" />, label: "橡皮" },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTool(t.id)}
                  className={`py-1.5 rounded-lg text-[11px] flex items-center justify-center gap-1 border cursor-pointer ${
                    tool === t.id
                      ? "bg-[#1E5BFF]/25 border-blue-400/55 text-white"
                      : "bg-white/4 border-white/10 text-slate-400 hover:text-white"
                  }`}
                >
                  {t.icon} {t.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button onClick={() => addShape("naca")} className="py-1 px-2 rounded-lg text-[10px] bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 flex items-center justify-center gap-1 cursor-pointer">
                <Plus className="w-3 h-3" /> 翼型
              </button>
              <button onClick={() => addShape("cylinder")} className="py-1 px-2 rounded-lg text-[10px] bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 flex items-center justify-center gap-1 cursor-pointer">
                <Plus className="w-3 h-3" /> 圆柱
              </button>
              <button onClick={() => addShape("gurney")} className="py-1 px-2 rounded-lg text-[10px] bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 flex items-center justify-center gap-1 cursor-pointer">
                <Plus className="w-3 h-3" /> Gurney
              </button>
              <button onClick={() => addShape("diffuser")} className="py-1 px-2 rounded-lg text-[10px] bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 flex items-center justify-center gap-1 cursor-pointer">
                <Plus className="w-3 h-3" /> 扩散器
              </button>
            </div>
          </div>

          {/* Selected Shape Inspector */}
          {selectedShape && (
            <div className="pt-2 border-t border-white/10 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-cyan-200 truncate">{selectedShape.label}</span>
                <button
                  onClick={() => {
                    setShapes((prev) => prev.filter((s) => s.id !== selectedShape.id));
                    setSelectedId(null);
                  }}
                  className="text-red-400 hover:text-red-300 cursor-pointer"
                  title="删除组件"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                  <span>攻角 AoA</span>
                  <span className="font-mono-tech text-white">{selectedShape.angleDeg}°</span>
                </div>
                <input
                  type="range"
                  min={-45}
                  max={45}
                  value={selectedShape.angleDeg}
                  onChange={(e) => updateSelected({ angleDeg: Number(e.target.value) })}
                  className="rb-slider"
                />
              </div>
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                  <span>弦长 / 尺寸</span>
                  <span className="font-mono-tech text-white">{selectedShape.size} px</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={180}
                  value={selectedShape.size}
                  onChange={(e) => updateSelected({ size: Number(e.target.value) })}
                  className="rb-slider"
                />
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Right Telemetry KPI + Live Sparkline */}
      <div
        className={`fixed top-20 right-3 w-60 z-30 transition-all duration-300 ${
          cinemaMode ? "opacity-0 translate-x-6 pointer-events-none" : "opacity-100 translate-x-0"
        }`}
      >
        <div className="hud-panel rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between text-[10px] font-mono-tech text-slate-400">
            <span>REAL-TIME LBM FORCES</span>
            <span className="text-cyan-400">416×176</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <div className="text-[9px] text-slate-400">下压力 CL</div>
              <div className="font-mono-tech text-lg font-bold text-cyan-300">{metrics.cl.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-[9px] text-slate-400">阻力 CD</div>
              <div className="font-mono-tech text-lg font-bold text-rose-400">{metrics.cd.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-[9px] text-slate-400">L / D</div>
              <div className="font-mono-tech text-lg font-bold text-[#FFD700]">{metrics.ld.toFixed(2)}</div>
            </div>
          </div>
          <div ref={sparkRef} className="w-full h-20 rounded-lg bg-black/30 border border-white/5" />
          <div className="text-[10px] text-slate-400 leading-relaxed">
            提示：在「拖放」模式下直接拖动画面上的翼型或组件，流场会实时重算卡门涡街与压差（无 NaN 崩溃保护）。
          </div>
        </div>
      </div>
    </div>
  );
};
