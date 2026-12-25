import {
  FALLBACK_SESSIONS,
  FALLBACK_SUMMARIES,
  runLocalMonteCarloFallback,
} from "../data/fallbackSnapshot";
import type {
  SessionPayload,
  SessionSummary,
  SimulateRequest,
  SimulateResponse,
} from "../types/f1";

export interface HealthInfo {
  online: boolean;
  fastf1Available: boolean;
  fastf1Version: string | null;
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 4500): Promise<T> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, signal: ctrl.signal });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(text || `HTTP ${resp.status}`);
    }
    return (await resp.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function checkBackendHealth(): Promise<HealthInfo> {
  try {
    const res = await fetchJson<{
      status: string;
      fastf1_available: boolean;
      fastf1_version: string | null;
    }>("/api/health", undefined, 1800);
    return {
      online: res.status === "ok",
      fastf1Available: Boolean(res.fastf1_available),
      fastf1Version: res.fastf1_version,
    };
  } catch {
    return { online: false, fastf1Available: false, fastf1Version: null };
  }
}

export async function fetchBundledList(): Promise<{ items: SessionSummary[]; live: boolean }> {
  try {
    const items = await fetchJson<SessionSummary[]>("/api/sessions/bundled", undefined, 2200);
    return { items, live: true };
  } catch {
    return { items: FALLBACK_SUMMARIES, live: false };
  }
}

export async function fetchBundledSession(sessionId: string): Promise<{ session: SessionPayload; live: boolean }> {
  try {
    const session = await fetchJson<SessionPayload>(`/api/sessions/bundled/${sessionId}`, undefined, 2500);
    return { session, live: true };
  } catch {
    return {
      session: FALLBACK_SESSIONS[sessionId] ?? FALLBACK_SESSIONS.suzuka_2026,
      live: false,
    };
  }
}

export async function fetchFastF1Session(params: {
  year: number;
  grand_prix: string;
  session_type: string;
}): Promise<SessionPayload> {
  return await fetchJson<SessionPayload>(
    "/api/sessions/load",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        year: params.year,
        grand_prix: params.grand_prix,
        session_type: params.session_type,
        driver_a: "VER",
        driver_b: "LEC",
      }),
    },
    120_000
  );
}

export async function simulateStrategy(req: SimulateRequest): Promise<{ result: SimulateResponse; live: boolean }> {
  try {
    const result = await fetchJson<SimulateResponse>(
      "/api/strategy/simulate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      },
      6000
    );
    return { result, live: true };
  } catch {
    return { result: runLocalMonteCarloFallback(req), live: false };
  }
}
