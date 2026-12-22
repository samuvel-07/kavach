from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import secrets
import threading
import time
import wave
from typing import Any

import numpy as np
from fastapi import FastAPI, File, Form, Header, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from asr import FasterWhisperEngine, detect_gpu_info
from auth import is_origin_allowed, issue_token, verify_token
from config import CUDA_DLL_DIRS, settings
from state_machine import VoiceState, VoiceStateMachine
from vad import SileroVadAdapter

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("kavach.voice.main")

app = FastAPI(title="KAVACH 2.0 Voice Engine", version="0.3.1")


@app.on_event("startup")
def _preload_asr_background() -> None:
    """Warm up Faster-Whisper in the background so /health responds immediately."""
    if os.getenv("VOICE_PRELOAD_ASR", "true").lower() == "false":
        return
    def _worker() -> None:
        try:
            asr_engine.ensure_loaded()
        except Exception as exc:
            logger.warning("Background ASR preload failed: %s", exc)
    threading.Thread(target=_worker, name="kavach-asr-preload", daemon=True).start()

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Voice-Token"],
)

vad_adapter = SileroVadAdapter(sample_rate=settings.sample_rate, threshold=settings.vad_threshold)
asr_engine = FasterWhisperEngine(
    model_name=settings.asr_model,
    device=settings.asr_device,
    compute_type=settings.asr_compute_type,
)

# Ephemeral local dev secret (only used when ALLOW_LOCAL_DEV_SESSION=true and VOICE_SESSION_SECRET unset)
_LOCAL_EPHEMERAL_SECRET = secrets.token_hex(24)
_ACTIVE_SESSIONS: set[str] = set()


def _effective_secret() -> str:
    if settings.session_secret:
        return settings.session_secret
    return _LOCAL_EPHEMERAL_SECRET if settings.allow_local_dev_session else ""


def _parse_wav_bytes_to_f32_16k(raw: bytes) -> np.ndarray:
    with wave.open(io.BytesIO(raw), "rb") as wf:
        channels = wf.getnchannels()
        sample_width = wf.getsampwidth()
        rate = wf.getframerate()
        frames = wf.readframes(wf.getnframes())

    if sample_width != 2:
        raise ValueError("Only 16-bit PCM WAV audio is supported.")
    audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    if rate != 16000 and len(audio) > 0:
        ratio = 16000.0 / float(rate)
        out_len = max(1, int(len(audio) * ratio))
        idx = np.linspace(0, len(audio) - 1, out_len)
        audio = np.interp(idx, np.arange(len(audio)), audio).astype(np.float32)
    return audio


@app.get("/health")
def health() -> dict[str, Any]:
    gpu = detect_gpu_info()
    resolved_device = (
        asr_engine.active_device
        if asr_engine.loaded
        else ("cuda-available" if gpu["cudaDeviceCount"] > 0 and not asr_engine.fallback_reason else "cpu")
    )
    resolved_compute = (
        asr_engine.active_compute_type
        if asr_engine.loaded
        else ("int8" if resolved_device == "cpu" else "auto")
    )
    status_str = "error" if asr_engine.last_error else ("ready" if asr_engine.loaded else "starting")
    return {
        "ok": True,
        "status": status_str,
        "asr_ready": asr_engine.loaded,
        "model": asr_engine.model_name,
        "device": resolved_device,
        "compute_type": resolved_compute,
        "vad_ready": vad_adapter.backend == "silero-onnx",
        "service": "kavach-voice-engine",
        "version": "0.3.1",
        "asrModel": asr_engine.model_name,
        "modelLoaded": asr_engine.loaded,
        "computeType": resolved_compute,
        "lastLoadMs": asr_engine.last_load_ms,
        "lastError": asr_engine.last_error,
        "fallbackReason": asr_engine.fallback_reason,
        "vadBackend": vad_adapter.backend,
        "supportedLanguages": settings.supported_languages,
        "activeSessions": len(_ACTIVE_SESSIONS),
        "retainRawAudio": False,
        "authMode": "shared_secret" if settings.session_secret else ("local_dev_ephemeral" if settings.allow_local_dev_session else "disabled"),
        "cudaDllDirsCount": len(CUDA_DLL_DIRS),
        "gpu": gpu,
    }


@app.post("/api/dev-session")
def create_local_dev_session(origin: str | None = Header(default=None)) -> dict[str, Any]:
    """Issues a short-lived local-only token ONLY when ALLOW_LOCAL_DEV_SESSION=true."""
    if not settings.allow_local_dev_session:
        raise HTTPException(status_code=403, detail="Local dev session issuance disabled.")
    if not is_origin_allowed(origin):
        raise HTTPException(status_code=403, detail="Origin not permitted.")
    sec = _effective_secret()
    issued = issue_token("local-voice-session@localhost", "LocalSession", sec, ttl_s=600)
    return {
        "token": issued["token"],
        "expiresAt": issued["exp"],
        "wsUrl": f"ws://{settings.host}:{settings.port}/ws/voice",
        "authMode": "local_dev_ephemeral" if not settings.session_secret else "shared_secret",
    }


@app.post("/api/transcribe-wav")
async def transcribe_wav(
    file: UploadFile = File(...),
    language: str = Form("auto"),
    x_voice_token: str | None = Header(default=None),
) -> dict[str, Any]:
    if not verify_token(x_voice_token or "", _effective_secret()):
        raise HTTPException(status_code=401, detail="Invalid or missing voice session token.")

    name = (file.filename or "").lower()
    ctype = (file.content_type or "").lower()
    if not name.endswith(".wav") and "wav" not in ctype:
        raise HTTPException(status_code=415, detail="Unsupported audio format. Provide 16-bit PCM .wav audio.")

    raw = await file.read()
    if len(raw) > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Audio exceeds 5 MB limit.")

    try:
        audio = _parse_wav_bytes_to_f32_16k(raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid WAV audio: {exc}") from exc

    max_samples = settings.sample_rate * settings.max_utterance_seconds
    if len(audio) > max_samples:
        raise HTTPException(status_code=413, detail=f"Audio exceeds {settings.max_utterance_seconds}s limit.")

    try:
        result = await asyncio.to_thread(
            asr_engine.transcribe,
            audio,
            language=language,
            partial=False,
            supported_languages=settings.supported_languages,
        )
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"ASR unavailable: {exc}") from exc


async def _send_json(ws: WebSocket, payload: dict[str, Any]) -> None:
    try:
        await ws.send_text(json.dumps(payload))
    except Exception:
        pass


@app.websocket("/ws/voice")
async def voice_ws(ws: WebSocket, token: str = Query(default="")) -> None:
    origin = ws.headers.get("origin")
    if not is_origin_allowed(origin):
        await ws.close(code=1008, reason="Origin not allowed")
        return

    claims = verify_token(token, _effective_secret())
    if not claims:
        await ws.close(code=1008, reason="Unauthorized voice session")
        return

    await ws.accept()
    session_id = f"vs_{secrets.token_hex(4)}"
    _ACTIVE_SESSIONS.add(session_id)

    sm = VoiceStateMachine(VoiceState.CONNECTING)
    vad_stream = vad_adapter.create_stream()
    language = "auto"
    muted = False
    turn_id = 0
    last_activity = time.monotonic()

    # In-memory audio buffer (strictly never persisted to disk)
    pcm_pending = np.empty(0, dtype=np.float32)
    utterance_chunks: list[np.ndarray] = []
    utterance_samples = 0
    in_speech = False
    speech_ms = 0
    silence_ms = 0
    last_partial_at = 0.0
    partial_task: asyncio.Task[None] | None = None
    final_task: asyncio.Task[None] | None = None

    async def set_state(target: VoiceState, *, force: bool = False) -> None:
        try:
            prev, curr = sm.transition(target, force=force)
        except ValueError:
            prev, curr = sm.transition(target, force=True)
        if prev != curr:
            await _send_json(ws, {"type": "state", "state": curr.value, "prevState": prev.value, "turnId": turn_id})

    def cancel_tasks() -> None:
        nonlocal partial_task, final_task
        if partial_task and not partial_task.done():
            partial_task.cancel()
        if final_task and not final_task.done():
            final_task.cancel()
        partial_task = None
        final_task = None

    def clear_utterance() -> None:
        nonlocal utterance_chunks, utterance_samples, in_speech, speech_ms, silence_ms
        utterance_chunks = []
        utterance_samples = 0
        in_speech = False
        speech_ms = 0
        silence_ms = 0

    async def run_partial(my_turn: int, snapshot: np.ndarray, lang: str) -> None:
        try:
            res = await asyncio.to_thread(
                asr_engine.transcribe,
                snapshot,
                language=lang,
                partial=True,
                supported_languages=settings.supported_languages,
            )
            if my_turn != turn_id:
                return
            if res["text"]:
                await _send_json(ws, {
                    "type": "partial",
                    "turnId": my_turn,
                    "text": res["text"],
                    "language": res["language"],
                    "latencyMs": res["latencyMs"],
                })
        except asyncio.CancelledError:
            return
        except Exception as exc:
            logger.debug("Partial transcription skipped: %s", exc)

    async def run_final(my_turn: int, audio: np.ndarray, lang: str) -> None:
        try:
            await set_state(VoiceState.TRANSCRIBING, force=True)
            res = await asyncio.to_thread(
                asr_engine.transcribe,
                audio,
                language=lang,
                partial=False,
                supported_languages=settings.supported_languages,
            )
            if my_turn != turn_id:
                return  # Invalidated by barge-in or cancel
            await _send_json(ws, {"type": "final", "turnId": my_turn, **res})
            await set_state(VoiceState.UNDERSTANDING if res["text"] else VoiceState.LISTENING, force=True)
        except asyncio.CancelledError:
            return
        except Exception as exc:
            if my_turn == turn_id:
                await _send_json(ws, {"type": "error", "code": "ASR_ERROR", "message": str(exc)})
                await set_state(VoiceState.ERROR, force=True)

    async def finalize_utterance() -> None:
        nonlocal turn_id, final_task
        if not utterance_chunks or speech_ms < settings.min_speech_ms:
            clear_utterance()
            if sm.state == VoiceState.SPEECH_DETECTED:
                await set_state(VoiceState.LISTENING, force=True)
            return

        if partial_task and not partial_task.done():
            partial_task.cancel()
        audio = np.concatenate(utterance_chunks)
        my_turn = turn_id
        clear_utterance()
        final_task = asyncio.create_task(run_final(my_turn, audio, language))

    await _send_json(ws, {
        "type": "session_ready",
        "sessionId": session_id,
        "userEmail": claims.get("email"),
        "model": asr_engine.model_name,
        "device": asr_engine.active_device if asr_engine.loaded else ("cuda" if asr_engine.gpu_info["cudaDeviceCount"] > 0 and not asr_engine.fallback_reason else "cpu"),
        "computeType": asr_engine.active_compute_type,
        "vadBackend": vad_adapter.backend,
        "supportedLanguages": settings.supported_languages,
        "idleTimeoutS": settings.session_idle_timeout_s,
    })
    await set_state(VoiceState.LISTENING)

    frame_ms = int((settings.frame_samples / settings.sample_rate) * 1000)
    max_samples = settings.sample_rate * settings.max_utterance_seconds

    try:
        while True:
            try:
                msg = await asyncio.wait_for(ws.receive(), timeout=5.0)
            except asyncio.TimeoutError:
                if time.monotonic() - last_activity > settings.session_idle_timeout_s:
                    await _send_json(ws, {"type": "error", "code": "SESSION_TIMEOUT", "message": "Voice session timed out due to inactivity."})
                    await ws.close(code=1000, reason="Idle timeout")
                    break
                continue

            if msg["type"] == "websocket.disconnect":
                break

            last_activity = time.monotonic()

            # ---- Control JSON frame ----
            if "text" in msg and msg["text"] is not None:
                try:
                    data = json.loads(msg["text"])
                except Exception:
                    continue
                mtype = data.get("type")

                if mtype == "ping":
                    await _send_json(ws, {"type": "pong", "ts": time.time()})
                elif mtype == "config":
                    req_lang = str(data.get("language", "auto")).lower()
                    if req_lang == "auto" or req_lang in settings.supported_languages:
                        language = req_lang
                    else:
                        await _send_json(ws, {"type": "error", "code": "UNSUPPORTED_LANGUAGE", "message": f"Unsupported language: {req_lang}"})
                elif mtype == "mute":
                    muted = bool(data.get("muted", False))
                    if muted:
                        clear_utterance()
                        vad_stream.reset()
                elif mtype == "client_state":
                    target_raw = str(data.get("state", "")).upper()
                    try:
                        await set_state(VoiceState(target_raw), force=True)
                    except ValueError:
                        pass
                elif mtype == "interrupt":
                    turn_id += 1
                    cancel_tasks()
                    clear_utterance()
                    await set_state(VoiceState.INTERRUPTED, force=True)
                    await set_state(VoiceState.LISTENING, force=True)
                elif mtype == "commit":
                    await finalize_utterance()
                elif mtype == "end":
                    cancel_tasks()
                    clear_utterance()
                    await set_state(VoiceState.IDLE, force=True)
                    await ws.close(code=1000, reason="Client ended session")
                    break
                continue

            # ---- Binary 16-bit PCM audio frame ----
            raw = msg.get("bytes")
            if not raw or muted:
                continue
            if len(raw) > settings.max_packet_bytes:
                await _send_json(ws, {"type": "error", "code": "PACKET_TOO_LARGE", "message": "Audio packet exceeded maximum allowed size."})
                continue
            if len(raw) % 2 != 0:
                continue

            chunk_f32 = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            pcm_pending = np.concatenate((pcm_pending, chunk_f32))

            while len(pcm_pending) >= settings.frame_samples:
                frame = pcm_pending[:settings.frame_samples]
                pcm_pending = pcm_pending[settings.frame_samples:]

                prob, energy = vad_stream.frame_probability(frame)
                is_voice = prob >= settings.vad_threshold

                await _send_json(ws, {
                    "type": "vad",
                    "active": is_voice,
                    "prob": round(prob, 3),
                    "energy": round(energy, 4),
                })

                # Echo prevention: while SPEAKING, only trigger barge-in on strong sustained voice
                if sm.state == VoiceState.SPEAKING:
                    if prob >= max(0.72, settings.vad_threshold + 0.18) and energy >= 0.035:
                        turn_id += 1
                        cancel_tasks()
                        clear_utterance()
                        await set_state(VoiceState.INTERRUPTED, force=True)
                        await _send_json(ws, {"type": "barge_in", "turnId": turn_id})
                        in_speech = True
                        speech_ms = frame_ms
                        utterance_chunks.append(frame.copy())
                        utterance_samples += len(frame)
                        await set_state(VoiceState.SPEECH_DETECTED, force=True)
                    continue

                if is_voice:
                    if not in_speech:
                        turn_id += 1
                        in_speech = True
                        speech_ms = 0
                        silence_ms = 0
                        last_partial_at = time.monotonic()
                        await set_state(VoiceState.SPEECH_DETECTED, force=True)
                    speech_ms += frame_ms
                    silence_ms = 0
                    utterance_chunks.append(frame.copy())
                    utterance_samples += len(frame)

                    now = time.monotonic()
                    if (
                        speech_ms >= 600
                        and (now - last_partial_at) * 1000 >= settings.partial_interval_ms
                        and (partial_task is None or partial_task.done())
                    ):
                        last_partial_at = now
                        snapshot = np.concatenate(utterance_chunks)
                        partial_task = asyncio.create_task(run_partial(turn_id, snapshot, language))

                    if utterance_samples >= max_samples:
                        await finalize_utterance()
                elif in_speech:
                    silence_ms += frame_ms
                    utterance_chunks.append(frame.copy())
                    utterance_samples += len(frame)
                    if silence_ms >= settings.silence_end_ms:
                        await finalize_utterance()

    except WebSocketDisconnect:
        pass
    finally:
        cancel_tasks()
        clear_utterance()
        _ACTIVE_SESSIONS.discard(session_id)
