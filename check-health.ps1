# KAVACH 2.0 — Sanitized Health & Credential Diagnostic (NEVER prints secrets)
# Run with: powershell -ExecutionPolicy Bypass -File .\check-health.ps1
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Write-Host "=== KAVACH 2.0 Health Diagnostic ===" -ForegroundColor Cyan

# 1. Safe env presence check
$checkEnv = Join-Path $root "kavach\functions\api\check-env.js"
if (Test-Path $checkEnv) {
  & node $checkEnv
}

# 2. Frontend check
Write-Host "`n--- Service Probes ---" -ForegroundColor Cyan
try {
  $fe = Invoke-WebRequest -Uri "http://localhost:3000/app/" -UseBasicParsing -TimeoutSec 4
  Write-Host "Frontend (/app/)             : HTTP $($fe.StatusCode)" -ForegroundColor Green
} catch {
  Write-Host "Frontend (/app/)             : UNREACHABLE ($($_.Exception.Message))" -ForegroundColor Red
}

# 3. API Gateway + AI Providers
try {
  $api = Invoke-RestMethod -Uri "http://localhost:3000/server/api/health" -TimeoutSec 5
  Write-Host "API Gateway (/health)        : ONLINE ($($api.version)) | activeAI=$($api.activeAiProvider) ($($api.activeAiModel)) | ziaConfigured=$($api.ziaConfigured)" -ForegroundColor Green
  if ($api.providers) {
    foreach ($p in $api.providers) {
      Write-Host ("  - {0,-14} : {1} {2}" -f $p.name, $p.state, $(if ($p.model) { "($($p.model))" } else { "" }))
    }
  }
} catch {
  Write-Host "API Gateway (/health)        : UNREACHABLE ($($_.Exception.Message))" -ForegroundColor Red
}

# 4. Local Voice Engine
try {
  $ve = Invoke-RestMethod -Uri "http://127.0.0.1:8010/health" -TimeoutSec 3
  Write-Host "Voice Engine (127.0.0.1:8010): $($ve.status.ToUpper()) | asr_ready=$($ve.asr_ready) | vad_ready=$($ve.vad_ready) | model=$($ve.model) | $($ve.device)/$($ve.compute_type)" -ForegroundColor Green
  if ($ve.fallbackReason) { Write-Host "  Fallback note  : $($ve.fallbackReason)" -ForegroundColor Yellow }
} catch {
  Write-Host "Voice Engine (127.0.0.1:8010): OFFLINE (start with .\start-voice.ps1)" -ForegroundColor Yellow
}
