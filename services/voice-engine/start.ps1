# KAVACH 2.0 Voice Engine startup script (localhost-only default)
$ErrorActionPreference = "Stop"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$py = Join-Path $dir ".venv\Scripts\python.exe"
if (-not (Test-Path $py)) {
  Write-Error "Virtual environment missing at $py. Run uv venv + uv pip install -r requirements.txt first."
  exit 1
}
Set-Location $dir
& $py -m uvicorn main:app --host 127.0.0.1 --port 8010
