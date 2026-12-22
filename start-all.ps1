# KAVACH 2.0 — One-Click All-Services Startup & Health Check
# Run with: powershell -ExecutionPolicy Bypass -File .\start-all.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$voiceDir = Join-Path $root "services\voice-engine"
$voicePy = Join-Path $voiceDir ".venv\Scripts\python.exe"
$kavachDir = Join-Path $root "kavach"

Write-Host "=== KAVACH 2.0 Service Orchestrator ===" -ForegroundColor Cyan

# 1. Dependency validation
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Error "Node.js not found on PATH."; exit 1 }
if (-not (Get-Command catalyst -ErrorAction SilentlyContinue)) { Write-Error "zcatalyst-cli ('catalyst') not found on PATH."; exit 1 }
if (-not (Test-Path $voicePy)) { Write-Warning "Voice engine venv missing at $voicePy (continuing without local Whisper)." }

# 2. Check / start Voice Engine (127.0.0.1:8010)
$voiceOnline = $false
try {
  $vh = Invoke-RestMethod -Uri "http://127.0.0.1:8010/health" -TimeoutSec 2
  if ($vh.ok) { $voiceOnline = $true; Write-Host "[OK] Voice Engine already running (status=$($vh.status), device=$($vh.device)/$($vh.compute_type))" -ForegroundColor Green }
} catch { }

if (-not $voiceOnline -and (Test-Path $voicePy)) {
  Write-Host "[..] Launching Voice Engine on http://127.0.0.1:8010 ..." -ForegroundColor Yellow
  Start-Process -FilePath $voicePy -ArgumentList "-m","uvicorn","main:app","--host","127.0.0.1","--port","8010" -WorkingDirectory $voiceDir -WindowStyle Minimized | Out-Null
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $vh = Invoke-RestMethod -Uri "http://127.0.0.1:8010/health" -TimeoutSec 2
      if ($vh.ok -and $vh.asr_ready) {
        $voiceOnline = $true
        Write-Host "[OK] Voice Engine ready (model=$($vh.model), device=$($vh.device)/$($vh.compute_type), vad=$($vh.vadBackend))" -ForegroundColor Green
        break
      } elseif ($vh.ok) {
        Write-Host "     waiting for ASR preload (status=$($vh.status))..." -ForegroundColor DarkGray
      }
    } catch { }
  }
  if (-not $voiceOnline) { Write-Warning "Voice Engine did not report ready within 15s. Check services/voice-engine logs." }
}

# 3. Check / start Catalyst full stack (localhost:3000)
$apiOnline = $false
try {
  $ah = Invoke-RestMethod -Uri "http://localhost:3000/server/api/health" -TimeoutSec 2
  if ($ah.ok) { $apiOnline = $true; Write-Host "[OK] Catalyst server already running (version=$($ah.version))" -ForegroundColor Green }
} catch { }

if (-not $apiOnline) {
  Write-Host "[..] Launching Catalyst server in $kavachDir ..." -ForegroundColor Yellow
  Start-Process -FilePath "catalyst" -ArgumentList "serve" -WorkingDirectory $kavachDir -WindowStyle Normal | Out-Null
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 750
    try {
      $ah = Invoke-RestMethod -Uri "http://localhost:3000/server/api/health" -TimeoutSec 2
      if ($ah.ok) { $apiOnline = $true; break }
    } catch { }
  }
  if (-not $apiOnline) { Write-Error "Catalyst API failed to respond at http://localhost:3000/server/api/health within 30s."; exit 1 }
}

# 4. Run sanitized health summary
& (Join-Path $root "check-health.ps1")
