import React, { useEffect } from "react";
import { TopNavBar } from "./components/TopNavBar";
import { WindTunnelView } from "./components/WindTunnelView";
import { LbmLabView } from "./components/LbmLabView";
import { StrategyView } from "./components/StrategyView";
import { useSandboxStore } from "./store/useSandboxStore";
import { checkBackendHealth, fetchBundledSession } from "./api/client";

export const App: React.FC = () => {
  const { activeTab, cinemaMode, toggleCinemaMode, setBackendStatus, setSession, toastMessage } =
    useSandboxStore();

  // Check backend availability & load live bundled session on startup
  useEffect(() => {
    let alive = true;
    (async () => {
      const health = await checkBackendHealth();
      if (!alive) return;
      setBackendStatus(health.online, health.fastf1Available);
      if (health.online) {
        const { session } = await fetchBundledSession("suzuka_2026");
        if (alive) setSession(session);
      }
    })();
    return () => {
      alive = false;
    };
  }, [setBackendStatus, setSession]);

  // Global 'H' hotkey for Cinema Mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "h" || e.key === "H") {
        toggleCinemaMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleCinemaMode]);

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#07090F] text-[#F4F7FC]">
      <TopNavBar />

      {/* Render only active WebGL canvas to stay well inside GPU context budget */}
      <div className="w-full h-full">
        {activeTab === "windtunnel" && <WindTunnelView />}
        {activeTab === "lbm" && <LbmLabView />}
        {activeTab === "strategy" && <StrategyView />}
      </div>

      {/* Subtle Cinema Mode exit hint */}
      {cinemaMode && (
        <button
          onClick={toggleCinemaMode}
          className="fixed bottom-4 right-4 z-50 px-3 py-1.5 rounded-full bg-black/50 hover:bg-black/75 border border-white/15 text-[11px] font-mono-tech text-slate-300 backdrop-blur-md transition cursor-pointer"
        >
          影院模式 · 按 H 退出
        </button>
      )}

      {/* Telemetry sync toast notification */}
      {toastMessage && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#0B1F5C]/90 border border-cyan-400/50 text-xs font-mono-tech text-cyan-100 shadow-[0_0_24px_rgba(34,211,238,0.35)] backdrop-blur-md pointer-events-none">
          {toastMessage}
        </div>
      )}
    </main>
  );
};

export default App;
