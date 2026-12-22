# KAVACH 2.0 — One-Click Catalyst Full-Stack Startup
# Run with: powershell -ExecutionPolicy Bypass -File .\start-kavach.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$kavachDir = Join-Path $root "kavach"

if (-not (Get-Command catalyst -ErrorAction SilentlyContinue)) {
  Write-Error "zcatalyst-cli ('catalyst') not found on PATH. Install with: npm install -g zcatalyst-cli"
  exit 1
}

try {
  $h = Invoke-RestMethod -Uri "http://localhost:3000/server/api/health" -TimeoutSec 2
  Write-Host "Catalyst API is already running on http://localhost:3000 (version=$($h.version), provider=$($h.activeAiProvider))" -ForegroundColor Green
  exit 0
} catch { }

Set-Location $kavachDir
Write-Host "Starting KAVACH Catalyst server on http://localhost:3000/app/ ..." -ForegroundColor Cyan
catalyst serve
