# KAVACH 2.0 | Local Streaming Voice Engine

Isolated Python 3.12 FastAPI + WebSocket service providing continuous streaming audio, **Silero VAD** (via `faster-whisper`'s bundled ONNX Runtime model), and **Faster-Whisper** multilingual ASR (`en`, `kn`, `hi`, `ta`, `auto`) with GPU/CPU auto-fallback and **zero raw audio retention**.

## Architecture

```text
React VoiceView (16 kHz Int16 PCM + AEC/NS)
  -> POST /server/api/api/voice/session  (Catalyst auth -> HMAC token)
  -> WS ws://127.0.0.1:8010/ws/voice?token=...
  -> Silero VAD (ONNX Runtime, 32 ms frames)
  -> Faster-Whisper (CUDA int8_float16 / float16 -> CPU int8 fallback)
  -> Live provisional + final transcript events
  -> KAVACH /api/ask (read-only governed query)
  -> Browser SpeechSynthesis (honest text-only fallback if KN voice missing)
```

## Setup (Isolated Virtual Environment)

Does **not** modify system-wide Python or system CUDA installations:

```powershell
cd services/voice-engine
uv venv .venv --python "C:\Users\samuv\AppData\Local\Programs\Python\Python312\python.exe"
uv pip install --python .venv\Scripts\python.exe -r requirements.txt
Copy-Item .env.example .env
```

`requirements.txt` includes `python-multipart` (needed for `/api/transcribe-wav` uploads) and uses `faster-whisper`'s bundled **stateful streaming Silero VAD** (per-session ONNX LSTM state, zero PyTorch required).

### Optional RTX 4050 GPU Acceleration (CUDA 12 DLLs)

If no system-wide CUDA Toolkit is installed, `asr.py` automatically detects missing `cublas64_12.dll` and falls back cleanly to **CPU `int8`** without slowing startup. To enable RTX 4050 `int8_float16` / `float16` inference inside the isolated venv (~1.2 GB download):

```powershell
uv pip install --python .venv\Scripts\python.exe -r requirements-cuda.txt
```

`config.py` registers `.venv\Lib\site-packages\nvidia\*\bin` automatically via `os.add_dll_directory()`.

## Start Locally

```powershell
.\start.ps1
```

Defaults strictly to **`127.0.0.1:8010`** with `ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000`.

Health check:
```powershell
curl http://127.0.0.1:8010/health
```

## Benchmark & Tests

```powershell
.\.venv\Scripts\python.exe benchmark.py
.\.venv\Scripts\python.exe -m pytest tests/test_voice_engine.py -v
```

## Cloud / HTTPS Connectivity Notes

- A Zoho Catalyst cloud function **cannot** reach a user's `127.0.0.1`. Voice streaming runs **browser -> local voice engine**, while `/api/ask` and `/api/voice/session` talk to Catalyst.
- Browsers require a secure context (`http://localhost:3000` or `https://`) for microphone capture (`getUserMedia`) and `wss://` when the frontend is served over HTTPS.
- When this local service is offline, the React UI stays fully functional and degrades gracefully to **Zoho Zia WAV fallback** (if configured) or **text-only mode**.
- Set `ALLOW_LOCAL_DEV_SESSION=false` and configure matching `VOICE_SESSION_SECRET` in both `services/voice-engine/.env` and `kavach/functions/api/.env` for strict Catalyst-signed session auth.
