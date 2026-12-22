from __future__ import annotations

import io
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

import main as voice_main
from auth import issue_token, verify_token
from state_machine import VoiceState, VoiceStateMachine
from vad import SileroVadAdapter


def _make_wav_bytes(audio_f32: np.ndarray, sample_rate: int = 16000) -> bytes:
    pcm = (np.clip(audio_f32, -1.0, 1.0) * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())
    return buf.getvalue()


def _synth_speech_wav(text: str) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "speech.wav"
        ps = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            "$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono'); "
            f"$s.SetOutputToWaveFile('{str(out)}', $f); "
            f"$s.Speak('{text}'); $s.Dispose()"
        )
        subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)
        return out.read_bytes()


def test_state_machine_valid_and_invalid_transitions():
    sm = VoiceStateMachine()
    assert sm.state == VoiceState.IDLE
    sm.transition(VoiceState.CONNECTING)
    sm.transition(VoiceState.LISTENING)
    sm.transition(VoiceState.SPEECH_DETECTED)
    sm.transition(VoiceState.TRANSCRIBING)
    sm.transition(VoiceState.UNDERSTANDING)
    sm.transition(VoiceState.RETRIEVING)
    sm.transition(VoiceState.VERIFYING)
    sm.transition(VoiceState.SPEAKING)
    sm.transition(VoiceState.INTERRUPTED)
    sm.transition(VoiceState.LISTENING)
    with pytest.raises(ValueError):
        sm.transition(VoiceState.VERIFYING)


def test_auth_token_sign_verify_and_tamper():
    issued = issue_token("officer@ksp.gov.in", "Supervisor", "test-secret", ttl_s=60)
    claims = verify_token(issued["token"], "test-secret")
    assert claims is not None
    assert claims["email"] == "officer@ksp.gov.in"
    assert verify_token(issued["token"], "wrong-secret") is None
    assert verify_token(issued["token"] + "x", "test-secret") is None
    expired = issue_token("officer@ksp.gov.in", "Supervisor", "test-secret", ttl_s=-5)
    assert verify_token(expired["token"], "test-secret") is None


def test_health_and_unsupported_audio_format():
    client = TestClient(voice_main.app)
    r = client.get("/health")
    assert r.status_code == 200
    data = r.json()
    assert data["ok"] is True
    assert data["retainRawAudio"] is False
    assert "vadBackend" in data

    tok = client.post("/api/dev-session").json()["token"]
    bad = client.post(
        "/api/transcribe-wav",
        files={"file": ("clip.webm", b"not-wav", "audio/webm")},
        headers={"X-Voice-Token": tok},
    )
    assert bad.status_code == 415

    unauth = client.post(
        "/api/transcribe-wav",
        files={"file": ("clip.wav", _make_wav_bytes(np.zeros(1600, dtype=np.float32)), "audio/wav")},
    )
    assert unauth.status_code == 401


def test_vad_distinguishes_silence_and_noise():
    vad = SileroVadAdapter()
    silence = np.zeros(512, dtype=np.float32)
    prob_s, energy_s = vad.frame_probability(silence)
    assert energy_s == 0.0
    assert prob_s < 0.3

    rng = np.random.default_rng(1)
    low_noise = rng.normal(0, 0.002, 512).astype(np.float32)
    prob_n, _ = vad.frame_probability(low_noise)
    assert prob_n < 0.5


def test_ws_rejects_unauth_and_handles_barge_in():
    client = TestClient(voice_main.app)
    with pytest.raises(Exception):
        with client.websocket_connect("/ws/voice?token=invalid"):
            pass

    tok = client.post("/api/dev-session").json()["token"]
    with client.websocket_connect(f"/ws/voice?token={tok}") as ws:
        ready = ws.receive_json()
        assert ready["type"] == "session_ready"
        st = ws.receive_json()
        assert st["state"] == "LISTENING"

        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"

        # Simulate unsupported language
        ws.send_json({"type": "config", "language": "xx"})
        err = ws.receive_json()
        assert err["type"] == "error" and err["code"] == "UNSUPPORTED_LANGUAGE"

        # Oversized audio packet rejected
        ws.send_bytes(b"\x00" * (voice_main.settings.max_packet_bytes + 4))
        pkt_err = ws.receive_json()
        assert pkt_err["type"] == "error" and pkt_err["code"] == "PACKET_TOO_LARGE"

        # Speaking -> Interrupt barge-in transitions cleanly back to LISTENING
        ws.send_json({"type": "client_state", "state": "SPEAKING"})
        assert ws.receive_json()["state"] == "SPEAKING"
        ws.send_json({"type": "interrupt"})
        assert ws.receive_json()["state"] == "INTERRUPTED"
        assert ws.receive_json()["state"] == "LISTENING"


def _wav_bytes_to_f32(raw: bytes) -> np.ndarray:
    with wave.open(io.BytesIO(raw), "rb") as wf:
        pcm = wf.readframes(wf.getnframes())
    return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0


def test_vad_streaming_detects_speech_and_rejects_noise():
    vad = SileroVadAdapter()
    assert vad.backend == "silero-onnx"
    stream = vad.create_stream()
    wav_bytes = _synth_speech_wav("How many robbery cases were registered in 2025")
    audio = _wav_bytes_to_f32(wav_bytes)
    probs = [stream.frame_probability(audio[i : i + 512])[0] for i in range(0, len(audio) - 512, 512)]
    assert max(probs) > 0.7, f"Expected Silero VAD speech probability > 0.7, got {max(probs)}"

    stream.reset()
    rng = np.random.default_rng(42)
    noise = rng.normal(0, 0.015, 16000).astype(np.float32)
    noise_probs = [stream.frame_probability(noise[i : i + 512])[0] for i in range(0, len(noise) - 512, 512)]
    assert max(noise_probs) < 0.5, f"Expected noise prob < 0.5, got {max(noise_probs)}"


def test_transcribe_english_short_long_noise_and_cpu_fallback():
    client = TestClient(voice_main.app)
    tok = client.post("/api/dev-session").json()["token"]

    # Short command (uses auto -> clean CPU int8 fallback when CUDA DLLs absent)
    short_wav = _synth_speech_wav("How many robbery cases were registered in 2025")
    resp = client.post(
        "/api/transcribe-wav",
        files={"file": ("robbery.wav", short_wav, "audio/wav")},
        data={"language": "en"},
        headers={"X-Voice-Token": tok},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    text = body["text"].lower()
    assert "robbery" in text and "2025" in text
    assert body["device"] in ("cuda", "cpu")

    # Long command
    long_wav = _synth_speech_wav(
        "Show all chain snatching and house burglary cases registered in Hubballi City during 2025 that are still under investigation"
    )
    r_long = client.post(
        "/api/transcribe-wav",
        files={"file": ("long.wav", long_wav, "audio/wav")},
        data={"language": "en"},
        headers={"X-Voice-Token": tok},
    )
    assert r_long.status_code == 200, r_long.text
    t_long = r_long.json()["text"].lower()
    assert "burglary" in t_long and "2025" in t_long

    # Background noise & silence do not crash and return structured response
    rng = np.random.default_rng(7)
    noise_wav = _make_wav_bytes(rng.normal(0, 0.015, 16000 * 2).astype(np.float32))
    r_noise = client.post(
        "/api/transcribe-wav",
        files={"file": ("noise.wav", noise_wav, "audio/wav")},
        data={"language": "en"},
        headers={"X-Voice-Token": tok},
    )
    assert r_noise.status_code == 200
    assert "text" in r_noise.json()

    silence_wav = _make_wav_bytes(np.zeros(16000, dtype=np.float32))
    r_sil = client.post(
        "/api/transcribe-wav",
        files={"file": ("silence.wav", silence_wav, "audio/wav")},
        data={"language": "en"},
        headers={"X-Voice-Token": tok},
    )
    assert r_sil.status_code == 200
    assert r_sil.json()["text"].strip() == ""


def test_ws_streaming_multiturn_and_reconnect():
    client = TestClient(voice_main.app)
    tok = client.post("/api/dev-session").json()["token"]

    speech1 = _wav_bytes_to_f32(_synth_speech_wav("How many robbery cases in 2025"))
    speech2 = _wav_bytes_to_f32(_synth_speech_wav("Show cases in Hubballi City"))
    silence = np.zeros(int(16000 * 1.1), dtype=np.float32)

    def stream_turn(ws, audio: np.ndarray) -> tuple[dict, int]:
        pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype(np.int16)
        chunk_samples = 1600  # 100 ms frames
        for i in range(0, len(pcm), chunk_samples):
            ws.send_bytes(pcm[i : i + chunk_samples].tobytes())
        ws.send_json({"type": "commit"})
        seen_states = 0
        for _ in range(400):
            ev = ws.receive_json()
            if ev.get("type") == "state":
                seen_states += 1
            if ev.get("type") == "final":
                return ev, seen_states
        raise AssertionError("Timed out waiting for final transcript event")

    with client.websocket_connect(f"/ws/voice?token={tok}") as ws:
        assert ws.receive_json()["type"] == "session_ready"
        assert ws.receive_json()["state"] == "LISTENING"
        ws.send_json({"type": "config", "language": "en"})

        turn1, _ = stream_turn(ws, np.concatenate((speech1, silence)))
        assert "robbery" in turn1["text"].lower() and "2025" in turn1["text"].lower()

        turn2, _ = stream_turn(ws, np.concatenate((speech2, silence)))
        assert "cases" in turn2["text"].lower()
        assert turn2["turnId"] > turn1["turnId"]
        ws.send_json({"type": "end"})

    # Confirm session cleanup & clean reconnect
    health = client.get("/health").json()
    assert health["activeSessions"] == 0

    with client.websocket_connect(f"/ws/voice?token={tok}") as ws2:
        assert ws2.receive_json()["type"] == "session_ready"
        assert ws2.receive_json()["state"] == "LISTENING"
        ws2.send_json({"type": "end"})

    assert client.get("/health").json()["activeSessions"] == 0
