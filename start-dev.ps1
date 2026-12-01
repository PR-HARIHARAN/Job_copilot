<#
.SYNOPSIS
    Starts both the FastAPI backend (port 8000) and Next.js frontend (port 3000) locally.
#>

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$UvicornExe = Join-Path $BackendDir ".venv\Scripts\uvicorn.exe"

if (-not (Test-Path $UvicornExe)) {
    Write-Error "Backend virtualenv not found at $UvicornExe. Run 'cd backend; uv venv .venv; uv pip install -r requirements.txt' first."
    exit 1
}

Write-Host "Starting FastAPI Backend on http://localhost:8000 ..." -ForegroundColor Cyan
$backendProc = Start-Process -FilePath $UvicornExe `
    -ArgumentList "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload" `
    -WorkingDirectory $BackendDir `
    -PassThru

Write-Host "Starting Next.js Frontend on http://localhost:3000 ..." -ForegroundColor Green
$frontendProc = Start-Process -FilePath "npm.cmd" `
    -ArgumentList "run", "dev" `
    -WorkingDirectory $FrontendDir `
    -PassThru

Write-Host ""
Write-Host "Both servers are running!" -ForegroundColor Yellow
Write-Host "  Frontend : http://localhost:3000"
Write-Host "  Backend  : http://localhost:8000"
Write-Host "Press Ctrl+C to stop both servers."

try {
    Wait-Process -Id $backendProc.Id, $frontendProc.Id
}
finally {
    if ($backendProc -and -not $backendProc.HasExited) {
        Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue
    }
    if ($frontendProc -and -not $frontendProc.HasExited) {
        Stop-Process -Id $frontendProc.Id -Force -ErrorAction SilentlyContinue
    }
    Write-Host "Stopped backend and frontend servers." -ForegroundColor DarkGray
}

