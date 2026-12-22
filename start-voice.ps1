# KAVACH 2.0 | One-Click Local Voice Engine Startup (localhost only)
# Run with: powershell -ExecutionPolicy Bypass -File .\start-voice.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$voiceDir = Join-Path $root "services\voice-engine"
$py = Join-Path $voiceDir ".venv\Scripts\python.exe"

if (-not (Test-Path $py)) {
  Write-Error "Isolated venv missing at $py. Setup: cd services\voice-engine; uv venv .venv --python C:\Users\<you>\AppData\Local\Programs\Python\Python312\python.exe; uv pip install --python .venv\Scripts\python.exe -r requirements.txt"
  exit 1
}

try {
  $h = Invoke-RestMethod -Uri "http://127.0.0.1:8010/health" -TimeoutSec 2
  Write-Host "Voice Engine is already running on http://127.0.0.1:8010 (status=$($h.status), asr_ready=$($h.asr_ready), device=$($h.device)/$($h.compute_type))" -ForegroundColor Green
  exit 0
} catch { }

Set-Location $voiceDir
Write-Host "Starting KAVACH 2.0 Voice Engine on http://127.0.0.1:8010 ..." -ForegroundColor Cyan
& $py -m uvicorn main:app --host 127.0.0.1 --port 8010
