import type {
  Compound,
  DriverStrategy,
  GapBin,
  HeatmapCell,
  LapTracePoint,
  PitLanePoint,
  SessionPayload,
  SessionSummary,
  SimulateRequest,
  SimulateResponse,
  TireCompoundModel,
  TireSamplePoint,
  TrackPoint,
} from "../types/f1";

// Deterministic PRNG for reproducible fallback telemetry & local MC
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function catmullRomClosed(ctrl: [number, number, number][], nSamples: number): [number, number, number][] {
  const m = ctrl.length;
  const out: [number, number, number][] = [];
  for (let i = 0; i < nSamples; i++) {
    const t = (i / nSamples) * m;
    const seg = Math.floor(t) % m;
    const u = t - Math.floor(t);
    const p0 = ctrl[(seg - 1 + m) % m];
    const p1 = ctrl[seg % m];
    const p2 = ctrl[(seg + 1) % m];
    const p3 = ctrl[(seg + 2) % m];
    const u2 = u * u;
    const u3 = u2 * u;
    out.push([
      0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * u + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * u2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * u3),
      0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * u + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * u2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * u3),
      0.5 * (2 * p1[2] + (-p0[2] + p2[2]) * u + (2 * p0[2] - 5 * p1[2] + 4 * p2[2] - p3[2]) * u2 + (-p0[2] + 3 * p1[2] - 3 * p2[2] + p3[2]) * u3),
    ]);
  }
  return out;
}

function catmullRomOpen(ctrl: [number, number, number][], nSamples: number): { pts: [number, number, number][]; tVals: number[] } {
  const m = ctrl.length;
  const pts: [number, number, number][] = [];
  const tVals: number[] = [];
  for (let i = 0; i < nSamples; i++) {
    const t = (i / (nSamples - 1)) * (m - 1);
    const seg = Math.min(m - 2, Math.floor(t));
    const u = t - seg;
    const p0 = ctrl[Math.max(0, seg - 1)];
    const p1 = ctrl[seg];
    const p2 = ctrl[Math.min(m - 1, seg + 1)];
    const p3 = ctrl[Math.min(m - 1, seg + 2)];
    const u2 = u * u;
    const u3 = u2 * u;
    pts.push([
      0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * u + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * u2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * u3),
      0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * u + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * u2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * u3),
      0.5 * (2 * p1[2] + (-p0[2] + p2[2]) * u + (2 * p0[2] - 5 * p1[2] + 4 * p2[2] - p3[2]) * u2 + (-p0[2] + 3 * p1[2] - 3 * p2[2] + p3[2]) * u3),
    ]);
    tVals.push(t);
  }
  return { pts, tVals };
}

function nearestTrackProgress(points: TrackPoint[], x: number, z: number): number {
  let bestIdx = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < points.length; i++) {
    const dx = points[i].x - x;
    const dz = points[i].z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  return Number((bestIdx / Math.max(1, points.length)).toFixed(4));
}

function buildTelemetryWithOffset(
  ctrl: [number, number, number][],
  totalLenM: number,
  maxSpeed = 328,
  minSpeed = 74,
  verBias = 2.4
): { points: TrackPoint[]; offset: [number, number, number] } {
  const n = 360;
  const raw = catmullRomClosed(ctrl, n * 2);
  const cum: number[] = [0];
  for (let i = 1; i <= raw.length; i++) {
    const a = raw[i - 1];
    const b = raw[i % raw.length];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const perim = cum[cum.length - 1];
  const pts: [number, number, number][] = [];
  let cursor = 0;
  for (let i = 0; i < n; i++) {
    const target = (i / n) * perim;
    while (cursor < cum.length - 2 && cum[cursor + 1] < target) cursor++;
    const span = Math.max(1e-6, cum[cursor + 1] - cum[cursor]);
    const t = (target - cum[cursor]) / span;
    const a = raw[cursor];
    const b = raw[(cursor + 1) % raw.length];
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  const mx = pts.reduce((s, p) => s + p[0], 0) / n;
  const mz = pts.reduce((s, p) => s + p[2], 0) / n;
  const minY = Math.min(...pts.map((p) => p[1]));
  for (const p of pts) {
    p[0] -= mx;
    p[1] -= minY;
    p[2] -= mz;
  }

  const curv = pts.map((_, i) => {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const v1x = curr[0] - prev[0];
    const v1z = curr[2] - prev[2];
    const v2x = next[0] - curr[0];
    const v2z = next[2] - curr[2];
    const n1 = Math.hypot(v1x, v1z) + 1e-6;
    const n2 = Math.hypot(v2x, v2z) + 1e-6;
    const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (n1 * n2)));
    return Math.acos(dot) / (0.5 * (n1 + n2) + 1e-6);
  });

  const smoothCurv = curv.map((_, i) => {
    let sum = 0;
    let w = 0;
    for (let k = -6; k <= 6; k++) {
      const wt = Math.exp(-(k * k) / 10);
      sum += curv[(i + k + n) % n] * wt;
      w += wt;
    }
    return sum / w;
  });
  const sorted = [...smoothCurv].sort((a, b) => a - b);
  const p96 = sorted[Math.floor(n * 0.96)] || 1;
  const speeds = smoothCurv.map((c) => {
    const cn = Math.min(1, c / p96);
    return maxSpeed - (maxSpeed - minSpeed) * Math.pow(cn, 0.72);
  });

  for (let pass = 0; pass < 3; pass++) {
    for (let i = n - 1; i >= 0; i--) speeds[i] = Math.min(speeds[i], speeds[(i + 1) % n] + 15);
    for (let i = 0; i < n; i++) speeds[i] = Math.min(speeds[i], speeds[(i - 1 + n) % n] + 10.5);
  }

  const points = pts.map((p, i) => {
    const sv = speeds[i];
    const sNext = speeds[(i + 2) % n];
    const dv = sNext - sv;
    const brake = dv < -3 ? Math.min(1, Math.max(0, -dv / 26)) : 0;
    const throttle = brake < 0.12 ? Math.min(1, Math.max(0, 0.35 + ((sv - minSpeed) / (maxSpeed - minSpeed)) * 0.65)) : 0;
    const cn = Math.min(1, smoothCurv[i] / p96);
    const sl = Math.max(minSpeed - 2, Math.min(maxSpeed - 2, sv - (verBias * (sv - 220)) / 100 + 1.4 * cn));
    const gear = sv < 95 ? 2 : sv < 130 ? 3 : sv < 168 ? 4 : sv < 208 ? 5 : sv < 248 ? 6 : sv < 288 ? 7 : 8;
    const frac = i / n;
    return {
      x: Number(p[0].toFixed(2)),
      y: Number(p[1].toFixed(2)),
      z: Number(p[2].toFixed(2)),
      distance: Number((frac * totalLenM).toFixed(1)),
      speed_ver: Number(sv.toFixed(1)),
      speed_lec: Number(sl.toFixed(1)),
      throttle_ver: Number(throttle.toFixed(3)),
      brake_ver: Number(brake.toFixed(3)),
      gear_ver: gear,
      active_aero_ver: sv >= 262 && throttle >= 0.85 && brake < 0.05 ? "straight" : "corner",
      sector: frac < 0.33 ? 1 : frac < 0.67 ? 2 : 3,
    } as TrackPoint;
  });
  return { points, offset: [mx, minY, mz] };
}

function buildTelemetry(
  ctrl: [number, number, number][],
  totalLenM: number,
  maxSpeed = 328,
  minSpeed = 74,
  verBias = 2.4
): TrackPoint[] {
  return buildTelemetryWithOffset(ctrl, totalLenM, maxSpeed, minSpeed, verBias).points;
}

function makeTire(compound: Compound, base: number, lin: number, cliff: number, quad: number, maxAge: number, seed: number): TireCompoundModel {
  const rnd = mulberry32(seed);
  const sample_points: TireSamplePoint[] = [];
  for (let age = 1; age <= maxAge; age++) {
    const c = Math.max(0, age - cliff);
    const g = (rnd() + rnd() + rnd() - 1.5) * 0.12;
    sample_points.push({
      age,
      delta_s: Number((base + lin * (age - 1) + quad * c * c + g).toFixed(3)),
    });
  }
  return { compound, base_offset_s: base, linear_deg_s_per_lap: lin, cliff_lap: cliff, cliff_quad_s: quad, sample_points };
}

const SUZUKA_CTRL: [number, number, number][] = [
  [0, 0, 0], [170, 0, 0], [245, 1.5, -18], [260, 3.0, -58], [195, 4.5, -75],
  [155, 6.0, -108], [105, 7.5, -118], [62, 8.5, -148], [-12, 10.5, -172],
  [-55, 9.0, -148], [-85, 4.0, -105], [-138, 2.5, -118], [-170, 3.0, -152],
  [-145, 4.0, -185], [-198, 6.0, -210], [-275, 8.5, -182], [-310, 9.5, -135],
  [-268, 11.0, -105], [-175, 13.5, -105], [-90, 17.0, -105], [-5, 14.0, -78],
  [42, 8.5, -42], [-8, 3.0, -18], [-120, 0.5, 0],
];

const BAHRAIN_CTRL: [number, number, number][] = [
  [0, 0, 0], [185, 0.8, 0], [245, 1.5, -14], [205, 1.2, -55], [125, 3.0, -72],
  [140, 5.2, -165], [62, 5.5, -192], [12, 3.5, -135], [-45, 2.0, -142],
  [-58, 1.0, -195], [-145, 2.5, -210], [-198, 3.2, -145], [-130, 2.8, -110],
  [-215, 3.8, -42], [-180, 2.0, 18], [-115, 0.5, 10],
];

const ABUDHABI_CTRL: [number, number, number][] = [
  [-120, 2.0, 0], [0, 2.0, 0], [115, 2.4, 0], [152, 3.6, -14], [148, 3.8, -46], [140, 4.0, -76],
  [128, 4.2, -118], [156, 5.0, -168], [132, 4.5, -218], [144, 3.5, -254], [120, 3.0, -268], [94, 2.8, -246],
  [-20, 2.5, -238], [-165, 2.2, -230], [-224, 2.2, -222], [-212, 2.2, -190], [-182, 2.2, -180],
  [-55, 2.4, -172], [42, 2.6, -158], [68, 3.8, -124], [36, 3.2, -88], [-28, 2.5, -88],
  [-88, 2.2, -92], [-144, 2.0, -76], [-180, 2.0, -56], [-192, 2.0, -24], [-166, 2.0, -2],
  [-162, 2.0, 24], [-128, 2.0, 12],
];

const ABUDHABI_PIT_CTRL: [number, number, number][] = [
  [-130, 2.0, 4], [-105, 2.0, -14], [-75, 2.0, -22], [-65, 2.0, -22], [0, 2.0, -22], [75, 2.0, -22],
  [92, 1.0, -22], [116, -4.2, -26], [136, -8.5, -36], [154, -9.0, -48],
  [174, -7.2, -68], [170, -2.5, -94], [155, 2.0, -114], [138, 4.1, -130],
];

function buildAbuDhabiSession(): SessionPayload {
  const { points, offset } = buildTelemetryWithOffset(ABUDHABI_CTRL, 5281, 324, 70, 2.2);
  const { pts: pitRaw, tVals: pitT } = catmullRomOpen(ABUDHABI_PIT_CTRL, 96);
  const pit_lane_points: PitLanePoint[] = pitRaw.map((p, idx) => {
    const t = pitT[idx];
    const yRaw = p[1];
    return {
      x: Number((p[0] - offset[0]).toFixed(2)),
      y: Number((yRaw - offset[1]).toFixed(2)),
      z: Number((p[2] - offset[2]).toFixed(2)),
      is_pit_box: t >= 2.8 && t <= 5.2,
      is_tunnel: t >= 5.85 && t <= 11.15 && yRaw < 1.2,
    };
  });
  return {
    id: "abudhabi_2026",
    year: 2026,
    grand_prix: "Abu Dhabi Grand Prix",
    circuit_name: "Yas Marina Circuit",
    total_laps: 58,
    pit_loss_green_s: 21.8,
    pit_loss_vsc_s: 13.6,
    pit_loss_sc_s: 9.8,
    base_lap_time_s: 86.8,
    driver_a: "VER",
    driver_b: "LEC",
    track_points: points,
    pit_lane_points,
    pit_entry_progress: nearestTrackProgress(points, pit_lane_points[0].x, pit_lane_points[0].z),
    pit_exit_progress: nearestTrackProgress(points, pit_lane_points[pit_lane_points.length - 1].x, pit_lane_points[pit_lane_points.length - 1].z),
    tire_models: {
      SOFT: makeTire("SOFT", 0, 0.125, 12, 0.052, 22, 301),
      MEDIUM: makeTire("MEDIUM", 0.56, 0.072, 20, 0.030, 32, 302),
      HARD: makeTire("HARD", 1.15, 0.042, 31, 0.018, 44, 303),
    },
    source: "bundled",
  };
}

export const FALLBACK_SESSIONS: Record<string, SessionPayload> = {
  abudhabi_2026: buildAbuDhabiSession(),
  suzuka_2026: {
    id: "suzuka_2026",
    year: 2026,
    grand_prix: "Japanese Grand Prix",
    circuit_name: "Suzuka International Racing Course",
    total_laps: 53,
    pit_loss_green_s: 22.4,
    pit_loss_vsc_s: 14.2,
    pit_loss_sc_s: 10.4,
    base_lap_time_s: 90.8,
    driver_a: "VER",
    driver_b: "LEC",
    track_points: buildTelemetry(SUZUKA_CTRL, 5807, 328, 74, 2.4),
    tire_models: {
      SOFT: makeTire("SOFT", 0, 0.092, 13, 0.042, 22, 101),
      MEDIUM: makeTire("MEDIUM", 0.58, 0.058, 22, 0.025, 32, 102),
      HARD: makeTire("HARD", 1.18, 0.036, 33, 0.015, 42, 103),
    },
    source: "bundled",
  },
  bahrain_2026: {
    id: "bahrain_2026",
    year: 2026,
    grand_prix: "Bahrain Grand Prix",
    circuit_name: "Bahrain International Circuit",
    total_laps: 57,
    pit_loss_green_s: 23.2,
    pit_loss_vsc_s: 14.8,
    pit_loss_sc_s: 10.8,
    base_lap_time_s: 94.2,
    driver_a: "VER",
    driver_b: "LEC",
    track_points: buildTelemetry(BAHRAIN_CTRL, 5412, 331, 68, 2.1),
    tire_models: {
      SOFT: makeTire("SOFT", 0, 0.135, 11, 0.058, 20, 201),
      MEDIUM: makeTire("MEDIUM", 0.62, 0.088, 18, 0.036, 28, 202),
      HARD: makeTire("HARD", 1.25, 0.054, 27, 0.022, 38, 203),
    },
    source: "bundled",
  },
};

export const FALLBACK_SUMMARIES: SessionSummary[] = Object.values(FALLBACK_SESSIONS).map((s) => ({
  id: s.id,
  year: s.year,
  grand_prix: s.grand_prix,
  circuit_name: s.circuit_name,
  total_laps: s.total_laps,
  source: s.source,
}));

function buildSchedule(strategy: DriverStrategy, totalLaps: number) {
  const pits = [...strategy.pit_laps].map((p) => Math.max(2, Math.min(totalLaps - 1, Math.round(p)))).sort((a, b) => a - b);
  const cleanPits: number[] = [];
  for (const p of pits) if (!cleanPits.length || p > cleanPits[cleanPits.length - 1]) cleanPits.push(p);
  const nStints = Math.min(strategy.compounds.length, cleanPits.length + 1);
  const compounds: Compound[] = [];
  const ages: number[] = [];
  const pitMask: boolean[] = [];
  const pitSet = new Set(cleanPits.slice(0, nStints - 1));
  let sIdx = 0;
  let age = 1;
  for (let lap = 1; lap <= totalLaps; lap++) {
    compounds.push(strategy.compounds[sIdx]);
    ages.push(age);
    if (pitSet.has(lap) && sIdx + 1 < nStints) {
      pitMask.push(true);
      sIdx++;
      age = 1;
    } else {
      pitMask.push(false);
      age++;
    }
  }
  return { compounds, ages, pitMask };
}

function degArray(compounds: Compound[], ages: number[], models: Record<Compound, TireCompoundModel>) {
  return compounds.map((c, i) => {
    const m = models[c];
    const age = ages[i];
    const cliff = Math.max(0, age - m.cliff_lap);
    return m.base_offset_s + m.linear_deg_s_per_lap * (age - 1) + m.cliff_quad_s * cliff * cliff;
  });
}

function gaussian(rnd: () => number) {
  const u = Math.max(1e-7, rnd());
  const v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Lightweight TypeScript Monte Carlo fallback so UI works even without Python running. */
export function runLocalMonteCarloFallback(req: SimulateRequest): SimulateResponse {
  const t0 = performance.now();
  const rnd = mulberry32(42);
  const runs = Math.min(req.mc_runs, 1500);
  const L = req.total_laps;
  const vSched = buildSchedule(req.ver_strategy, L);
  const lSched = buildSchedule(req.lec_strategy, L);
  const vDeg = degArray(vSched.compounds, vSched.ages, req.tire_models);
  const lDeg = degArray(lSched.compounds, lSched.ages, req.tire_models);

  const runCore = (vs: DriverStrategy, ls: DriverStrategy, nRuns: number, collectTrace: boolean) => {
    const vS = vs === req.ver_strategy ? vSched : buildSchedule(vs, L);
    const lS = ls === req.lec_strategy ? lSched : buildSchedule(ls, L);
    const vd = vs === req.ver_strategy ? vDeg : degArray(vS.compounds, vS.ages, req.tire_models);
    const ld = ls === req.lec_strategy ? lDeg : degArray(lS.compounds, lS.ages, req.tire_models);

    const gaps = new Float64Array(nRuns);
    const scFlags = new Uint8Array(nRuns);
    const vscFlags = new Uint8Array(nRuns);
    const verSums = collectTrace ? new Float64Array(L) : null;
    const lecSums = collectTrace ? new Float64Array(L) : null;
    const lowLap = Math.min(5, Math.max(2, Math.floor(L / 6)));
    const highLap = Math.max(lowLap + 1, L - 3);

    for (let r = 0; r < nRuns; r++) {
      const sc = rnd() < req.sc_probability ? 1 : 0;
      const vsc = !sc && rnd() < req.vsc_probability ? 1 : 0;
      scFlags[r] = sc;
      vscFlags[r] = vsc;
      const evLap = lowLap + Math.floor(rnd() * (highLap - lowLap + 1));
      let vc = -req.initial_gap_s * 0.5;
      let lc = req.initial_gap_s * 0.5;
      const vPitJit = gaussian(rnd) * 0.42;
      const lPitJit = gaussian(rnd) * 0.42;

      for (let i = 0; i < L; i++) {
        const lap = i + 1;
        const fuel = 0.036 * (L - lap);
        const inSc = sc === 1 && lap >= evLap && lap <= evLap + 3;
        const inVsc = vsc === 1 && lap >= evLap && lap <= evLap + 1;
        let vl = inSc ? req.base_lap_time_s * 1.38 : inVsc ? req.base_lap_time_s * 1.24 : req.base_lap_time_s + fuel + vd[i] + gaussian(rnd) * 0.175;
        let ll = inSc ? req.base_lap_time_s * 1.38 : inVsc ? req.base_lap_time_s * 1.24 : req.base_lap_time_s + fuel + ld[i] + gaussian(rnd) * 0.175;
        const gap = lc - vc;
        if (!inSc && !inVsc) {
          if (gap < 0 && gap > -1.3 && ll - vl < 0.85) vl += 0.34;
          if (gap > 0 && gap < 1.3 && vl - ll < 0.85) ll += 0.34;
        }
        if (vS.pitMask[i]) {
          let pl = inSc ? req.pit_loss_sc_s : inVsc ? req.pit_loss_vsc_s : req.pit_loss_green_s;
          if (sc && Math.abs(lap - evLap) <= 1 && !inSc) pl = 0.55 * req.pit_loss_sc_s + 0.45 * req.pit_loss_green_s;
          vl += Math.max(4, pl + vPitJit);
        }
        if (lS.pitMask[i]) {
          let pl = inSc ? req.pit_loss_sc_s : inVsc ? req.pit_loss_vsc_s : req.pit_loss_green_s;
          if (sc && Math.abs(lap - evLap) <= 1 && !inSc) pl = 0.55 * req.pit_loss_sc_s + 0.45 * req.pit_loss_green_s;
          ll += Math.max(4, pl + lPitJit);
        }
        vc += vl;
        lc += ll;
        if (sc && lap === evLap + 2) {
          const g = lc - vc;
          const comp = Math.sign(g) * Math.min(Math.abs(g), 0.85);
          const mid = 0.5 * (vc + lc);
          vc = mid - 0.5 * comp;
          lc = mid + 0.5 * comp;
        }
        if (verSums && lecSums) {
          verSums[i] += vc;
          lecSums[i] += lc;
        }
      }
      gaps[r] = lc - vc;
    }
    return { gaps, scFlags, vscFlags, verSums, lecSums };
  };

  const main = runCore(req.ver_strategy, req.lec_strategy, runs, true);
  const sorted = Array.from(main.gaps).sort((a, b) => a - b);
  let verWins = 0;
  let noScCount = 0;
  let noScVerWins = 0;
  let scCount = 0;
  let scVerWins = 0;
  let scTrig = 0;
  let vscTrig = 0;
  for (let r = 0; r < runs; r++) {
    const win = main.gaps[r] >= 0;
    if (win) verWins++;
    if (main.scFlags[r]) scTrig++;
    if (main.vscFlags[r]) vscTrig++;
    if (main.scFlags[r] || main.vscFlags[r]) {
      scCount++;
      if (win) scVerWins++;
    } else {
      noScCount++;
      if (win) noScVerWins++;
    }
  }

  const p1 = Math.min(sorted[Math.floor(runs * 0.01)], -3);
  const p99 = Math.max(sorted[Math.floor(runs * 0.99)], 3);
  const bins = 26;
  const binW = (p99 - p1) / bins;
  const counts = new Array(bins).fill(0);
  for (let r = 0; r < runs; r++) {
    const idx = Math.max(0, Math.min(bins - 1, Math.floor((main.gaps[r] - p1) / binW)));
    counts[idx]++;
  }
  const gap_histogram: GapBin[] = counts.map((c, i) => {
    const center = p1 + (i + 0.5) * binW;
    return { bin_center_s: Number(center.toFixed(2)), count: c, winner: center >= 0 ? "VER" : "LEC" };
  });

  const base0 = Math.min(main.verSums![0] / runs, main.lecSums![0] / runs);
  const lap_trace: LapTracePoint[] = [];
  for (let i = 0; i < L; i++) {
    const vc = main.verSums![i] / runs;
    const lc = main.lecSums![i] / runs;
    const vComp = vSched.compounds[i];
    const lComp = lSched.compounds[i];
    lap_trace.push({
      lap: i + 1,
      ver_cum_s: Number((vc - base0).toFixed(2)),
      lec_cum_s: Number((lc - base0).toFixed(2)),
      gap_s: Number((lc - vc).toFixed(3)),
      ver_compound: vComp,
      lec_compound: lComp,
      ver_tire_wear: Number(Math.min(1, vSched.ages[i] / Math.max(1, req.tire_models[vComp].cliff_lap * 1.35)).toFixed(3)),
      lec_tire_wear: Number(Math.min(1, lSched.ages[i] / Math.max(1, req.tire_models[lComp].cliff_lap * 1.35)).toFixed(3)),
      ver_pitted: vSched.pitMask[i],
      lec_pitted: lSched.pitMask[i],
    });
  }

  // 7x7 lightweight heatmap in fallback
  const vp0 = req.ver_strategy.pit_laps[0];
  const lp0 = req.lec_strategy.pit_laps[0];
  const vRange = Array.from(new Set([-3, -2, -1, 0, 1, 2, 3].map((d) => Math.max(4, Math.min(L - 4, vp0 + d))))).sort((a, b) => a - b);
  const lRange = Array.from(new Set([-3, -2, -1, 0, 1, 2, 3].map((d) => Math.max(4, Math.min(L - 4, lp0 + d))))).sort((a, b) => a - b);
  const pit_window_heatmap: HeatmapCell[] = [];
  let bestLap = vp0;
  let bestWin = -1;
  for (const vp of vRange) {
    const vs: DriverStrategy = {
      compounds: req.ver_strategy.compounds,
      pit_laps: [vp, ...req.ver_strategy.pit_laps.slice(1).map((p) => Math.max(vp + 5, Math.min(L - 2, p)))],
    };
    for (const lp of lRange) {
      const ls: DriverStrategy = {
        compounds: req.lec_strategy.compounds,
        pit_laps: [lp, ...req.lec_strategy.pit_laps.slice(1).map((p) => Math.max(lp + 5, Math.min(L - 2, p)))],
      };
      const cell = runCore(vs, ls, 160, false);
      let cw = 0;
      let cg = 0;
      for (let r = 0; r < 160; r++) {
        if (cell.gaps[r] >= 0) cw++;
        cg += cell.gaps[r];
      }
      const wp = cw / 160;
      pit_window_heatmap.push({ ver_pit_lap: vp, lec_pit_lap: lp, ver_win_prob: Number(wp.toFixed(3)), mean_gap_s: Number((cg / 160).toFixed(2)) });
      if (lp === lp0 && wp > bestWin) {
        bestWin = wp;
        bestLap = vp;
      }
    }
  }

  return {
    ver_win_prob: Number((verWins / runs).toFixed(4)),
    lec_win_prob: Number((1 - verWins / runs).toFixed(4)),
    mean_gap_s: Number((sorted.reduce((s, v) => s + v, 0) / runs).toFixed(3)),
    median_gap_s: Number(sorted[Math.floor(runs * 0.5)].toFixed(3)),
    p10_gap_s: Number(sorted[Math.floor(runs * 0.1)].toFixed(3)),
    p90_gap_s: Number(sorted[Math.floor(runs * 0.9)].toFixed(3)),
    gap_histogram,
    lap_trace,
    pit_window_heatmap,
    sc_impact_summary: {
      no_sc_ver_win_prob: Number((noScCount ? noScVerWins / noScCount : verWins / runs).toFixed(4)),
      sc_ver_win_prob: Number((scCount ? scVerWins / scCount : verWins / runs).toFixed(4)),
      sc_triggered_pct: Number((scTrig / runs).toFixed(4)),
      vsc_triggered_pct: Number((vscTrig / runs).toFixed(4)),
      avg_ver_stops: req.ver_strategy.pit_laps.length,
      undercut_window_lap: bestLap,
    },
    elapsed_ms: Number((performance.now() - t0).toFixed(1)),
  };
}
