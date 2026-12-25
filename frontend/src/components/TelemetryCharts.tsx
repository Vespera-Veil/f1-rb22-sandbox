import React, { useEffect, useRef } from "react";
import * as echarts from "echarts";
import type { Compound, SimulateResponse, TireCompoundModel } from "../types/f1";

interface Props {
  simResult: SimulateResponse;
  tireModels: Record<Compound, TireCompoundModel>;
  currentLap: number;
}

const COMP_COLORS: Record<Compound, string> = {
  SOFT: "#E10600",
  MEDIUM: "#FFD700",
  HARD: "#E2E8F0",
};

export const TelemetryCharts: React.FC<Props> = ({ simResult, tireModels, currentLap }) => {
  const histRef = useRef<HTMLDivElement | null>(null);
  const heatRef = useRef<HTMLDivElement | null>(null);
  const degRef = useRef<HTMLDivElement | null>(null);

  // 1. Monte Carlo Finish Gap Histogram
  useEffect(() => {
    if (!histRef.current) return;
    const chart = echarts.init(histRef.current, undefined, { renderer: "canvas" });
    const xs = simResult.gap_histogram.map((b) => `${b.bin_center_s > 0 ? "+" : ""}${b.bin_center_s.toFixed(1)}s`);
    const data = simResult.gap_histogram.map((b) => ({
      value: b.count,
      itemStyle: {
        color: b.winner === "VER" ? "#1E5BFF" : "#DC2626",
        borderRadius: [3, 3, 0, 0],
      },
    }));

    chart.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: "axis",
        backgroundColor: "rgba(9,13,24,0.92)",
        borderColor: "rgba(130,168,255,0.3)",
        textStyle: { color: "#F4F7FC", fontFamily: "JetBrains Mono", fontSize: 11 },
        formatter: (params: unknown) => {
          const p = (params as { name: string; value: number }[])[0];
          const win = !p.name.startsWith("-") ? "VER #3 胜" : "LEC #16 胜";
          return `完赛差距: ${p.name}<br/>样本数: ${p.value} (${win})`;
        },
      },
      grid: { left: 34, right: 12, top: 22, bottom: 26 },
      xAxis: {
        type: "category",
        data: xs,
        axisLabel: { color: "#94A3B8", fontSize: 9, fontFamily: "JetBrains Mono", interval: 4 },
        axisLine: { lineStyle: { color: "rgba(148,163,184,0.25)" } },
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: "rgba(148,163,184,0.08)" } },
        axisLabel: { color: "#94A3B8", fontSize: 9, fontFamily: "JetBrains Mono" },
      },
      series: [{ type: "bar", data, barCategoryGap: "12%" }],
    });

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(histRef.current);
    return () => {
      ro.disconnect();
      chart.dispose();
    };
  }, [simResult.gap_histogram]);

  // 2. Undercut / Overcut Pit Window Heatmap
  useEffect(() => {
    if (!heatRef.current) return;
    const chart = echarts.init(heatRef.current, undefined, { renderer: "canvas" });
    const verLaps = Array.from(new Set(simResult.pit_window_heatmap.map((c) => c.ver_pit_lap))).sort((a, b) => a - b);
    const lecLaps = Array.from(new Set(simResult.pit_window_heatmap.map((c) => c.lec_pit_lap))).sort((a, b) => a - b);

    const data = simResult.pit_window_heatmap.map((c) => [
      verLaps.indexOf(c.ver_pit_lap),
      lecLaps.indexOf(c.lec_pit_lap),
      Math.round(c.ver_win_prob * 100),
    ]);

    chart.setOption({
      animation: false,
      tooltip: {
        backgroundColor: "rgba(9,13,24,0.92)",
        borderColor: "rgba(130,168,255,0.3)",
        textStyle: { color: "#F4F7FC", fontFamily: "JetBrains Mono", fontSize: 11 },
        formatter: (params: unknown) => {
          const p = params as { value: [number, number, number] };
          return `VER 进站: L${verLaps[p.value[0]]}<br/>LEC 进站: L${lecLaps[p.value[1]]}<br/>VER 胜率: ${p.value[2]}%`;
        },
      },
      grid: { left: 42, right: 12, top: 14, bottom: 32 },
      xAxis: {
        type: "category",
        name: "VER Pit",
        nameLocation: "middle",
        nameGap: 18,
        nameTextStyle: { color: "#93C5FD", fontSize: 9, fontFamily: "JetBrains Mono" },
        data: verLaps.map((l) => `L${l}`),
        axisLabel: { color: "#94A3B8", fontSize: 9, fontFamily: "JetBrains Mono" },
      },
      yAxis: {
        type: "category",
        name: "LEC",
        nameGap: 6,
        nameTextStyle: { color: "#FCA5A5", fontSize: 9, fontFamily: "JetBrains Mono" },
        data: lecLaps.map((l) => `L${l}`),
        axisLabel: { color: "#94A3B8", fontSize: 9, fontFamily: "JetBrains Mono" },
      },
      visualMap: {
        min: 0,
        max: 100,
        show: false,
        inRange: { color: ["#B91C1C", "#334155", "#1E5BFF", "#22D3EE"] },
      },
      series: [
        {
          type: "heatmap",
          data,
          label: { show: true, fontSize: 8, color: "#F8FAFC", fontFamily: "JetBrains Mono" },
          itemStyle: { borderWidth: 1, borderColor: "#07090F", borderRadius: 2 },
        },
      ],
    });

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(heatRef.current);
    return () => {
      ro.disconnect();
      chart.dispose();
    };
  }, [simResult.pit_window_heatmap]);

  // 3. Fuel-Corrected Tire Degradation Curves & Gap Trace
  useEffect(() => {
    if (!degRef.current) return;
    const chart = echarts.init(degRef.current, undefined, { renderer: "canvas" });
    const ages = Array.from({ length: 36 }, (_, i) => i + 1);
    const series = (["SOFT", "MEDIUM", "HARD"] as Compound[]).map((comp) => {
      const m = tireModels[comp];
      const curve = ages.map((a) => {
        const c = Math.max(0, a - m.cliff_lap);
        return Number((m.base_offset_s + m.linear_deg_s_per_lap * (a - 1) + m.cliff_quad_s * c * c).toFixed(2));
      });
      return {
        name: comp,
        type: "line",
        smooth: true,
        showSymbol: false,
        lineStyle: { width: 2.2, color: COMP_COLORS[comp] },
        itemStyle: { color: COMP_COLORS[comp] },
        data: curve,
      };
    });

    chart.setOption({
      animationDuration: 250,
      legend: {
        top: 0,
        right: 4,
        textStyle: { color: "#CBD5E1", fontSize: 9, fontFamily: "JetBrains Mono" },
        itemWidth: 12,
        itemHeight: 3,
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: "rgba(9,13,24,0.92)",
        borderColor: "rgba(130,168,255,0.3)",
        textStyle: { color: "#F4F7FC", fontFamily: "JetBrains Mono", fontSize: 11 },
      },
      grid: { left: 36, right: 12, top: 24, bottom: 26 },
      xAxis: {
        type: "category",
        data: ages.map((a) => `L${a}`),
        axisLabel: { color: "#94A3B8", fontSize: 9, fontFamily: "JetBrains Mono", interval: 5 },
      },
      yAxis: {
        type: "value",
        name: "+s/圈",
        nameTextStyle: { color: "#94A3B8", fontSize: 9 },
        max: (val: { max: number }) => Math.min(8, Math.ceil(val.max)),
        splitLine: { lineStyle: { color: "rgba(148,163,184,0.08)" } },
        axisLabel: { color: "#94A3B8", fontSize: 9, fontFamily: "JetBrains Mono" },
      },
      series,
    });

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(degRef.current);
    return () => {
      ro.disconnect();
      chart.dispose();
    };
  }, [tireModels, currentLap]);

  return (
    <div className="space-y-3">
      <div className="hud-panel rounded-2xl p-3">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[10px] font-mono-tech text-slate-300 tracking-wider">
            蒙特卡洛完赛差距分布 (VER - LEC)
          </span>
          <span className="text-[9px] font-mono-tech text-cyan-300">
            P10 {simResult.p10_gap_s.toFixed(1)}s · P90 {simResult.p90_gap_s.toFixed(1)}s
          </span>
        </div>
        <div ref={histRef} className="w-full h-36" />
      </div>

      <div className="hud-panel rounded-2xl p-3">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[10px] font-mono-tech text-slate-300 tracking-wider">
            UNDERCUT / OVERCUT 进站窗口热力图
          </span>
          {simResult.sc_impact_summary.undercut_window_lap && (
            <span className="text-[9px] font-mono-tech text-[#FFD700]">
              推荐窗口 L{simResult.sc_impact_summary.undercut_window_lap}
            </span>
          )}
        </div>
        <div ref={heatRef} className="w-full h-44" />
      </div>

      <div className="hud-panel rounded-2xl p-3">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[10px] font-mono-tech text-slate-300 tracking-wider">
            燃油修正轮胎衰减曲线 (S / M / H)
          </span>
          <span className="text-[9px] font-mono-tech text-slate-400">{simResult.elapsed_ms.toFixed(0)} ms</span>
        </div>
        <div ref={degRef} className="w-full h-36" />
      </div>
    </div>
  );
};
