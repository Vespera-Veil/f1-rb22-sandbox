from __future__ import annotations

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from .bundled_data import get_bundled_session, list_bundled_summaries
from .fastf1_service import load_fastf1_session
from .models import (
    FastF1LoadRequest,
    SessionPayload,
    SessionSummary,
    SimulateRequest,
    SimulateResponse,
)
from .strategy_engine import run_monte_carlo_simulation

app = FastAPI(
    title="F1 RB22 Strategy & Telemetry API",
    version="1.0.0",
    description="FastF1 telemetry loader, tire degradation fitter, and vectorized Monte Carlo strategy engine (VER #3 vs LEC #16).",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict:
    fastf1_ok = False
    fastf1_ver = None
    try:
        import fastf1

        fastf1_ok = True
        fastf1_ver = getattr(fastf1, "__version__", "installed")
    except ImportError:
        pass
    return {
        "status": "ok",
        "engine": "fastapi-numpy-scipy",
        "fastf1_available": fastf1_ok,
        "fastf1_version": fastf1_ver,
    }


@app.get("/api/sessions/bundled", response_model=list[SessionSummary])
def get_bundled_list() -> list[SessionSummary]:
    return list_bundled_summaries()


@app.get("/api/sessions/bundled/{session_id}", response_model=SessionPayload)
def get_bundled_detail(session_id: str) -> SessionPayload:
    session = get_bundled_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"Unknown bundled session: {session_id}")
    return session


@app.post("/api/sessions/load", response_model=SessionPayload)
def post_load_fastf1(req: FastF1LoadRequest) -> SessionPayload:
    try:
        return load_fastf1_session(req)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/strategy/simulate", response_model=SimulateResponse)
def post_simulate(req: SimulateRequest) -> SimulateResponse:
    return run_monte_carlo_simulation(req)
