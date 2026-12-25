# F1 RB22 Sandbox One-Click Launcher (Windows PowerShell)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  F1 RB22 Engineering Workbench — Starting Services  " -ForegroundColor Cyan
Write-Host "=====================================================" -ForegroundColor Cyan

# Backend (FastAPI + FastF1)
$VenvPython = Join-Path $Root "backend\.venv\Scripts\python.exe"
if (Test-Path $VenvPython) {
    Write-Host "[1/2] Starting FastAPI + FastF1 backend on http://127.0.0.1:8000 ..." -ForegroundColor Yellow
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$Root\backend'; & '$VenvPython' -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload"
} else {
    Write-Host "[1/2] backend/.venv not found; frontend will use built-in LOCAL ENGINE fallback." -ForegroundColor DarkYellow
}

# Frontend (Vite + React + Three.js)
Write-Host "[2/2] Starting Vite frontend on http://localhost:5173 ..." -ForegroundColor Yellow
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$Root\frontend'; npm run dev"

Start-Sleep -Seconds 2
Write-Host ""
Write-Host "Open http://localhost:5173 in Chrome/Edge." -ForegroundColor Green
Write-Host "Press 'H' inside the app to toggle Cinema Mode." -ForegroundColor Gray
