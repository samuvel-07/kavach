from __future__ import annotations

import os
import sys
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env", override=False)


def _register_venv_cuda_dlls() -> list[str]:
    """Expose CUDA 12 DLLs installed inside the isolated venv without altering system CUDA."""
    added: list[str] = []
    if sys.platform != "win32":
        return added
    site_packages = Path(sys.prefix) / "Lib" / "site-packages"
    candidates = [
        site_packages / "nvidia" / "cublas" / "bin",
        site_packages / "nvidia" / "cudnn" / "bin",
        site_packages / "nvidia" / "cuda_nvrtc" / "bin",
        site_packages / "nvidia" / "cuda_runtime" / "bin",
    ]
    for folder in candidates:
        if folder.is_dir():
            p = str(folder)
            if hasattr(os, "add_dll_directory"):
                os.add_dll_directory(p)
            os.environ["PATH"] = p + os.pathsep + os.environ.get("PATH", "")
            added.append(p)
    return added


CUDA_DLL_DIRS = _register_venv_cuda_dlls()


def _parse_csv(val: str, default: str) -> list[str]:
    raw = val if val else default
    return [item.strip() for item in raw.split(",") if item.strip()]


class Settings:
    host: str = os.getenv("VOICE_HOST", "127.0.0.1")
    port: int = int(os.getenv("VOICE_PORT", "8010"))
    allowed_origins: list[str] = _parse_csv(
        os.getenv("VOICE_ALLOWED_ORIGINS", ""),
        "http://localhost:3000,http://127.0.0.1:3000",
    )

    session_secret: str = os.getenv("VOICE_SESSION_SECRET", "")
    allow_local_dev_session: bool = os.getenv("ALLOW_LOCAL_DEV_SESSION", "true").lower() == "true"

    asr_model: str = os.getenv("ASR_MODEL", "base")
    asr_device: str = os.getenv("ASR_DEVICE", "auto")
    asr_compute_type: str = os.getenv("ASR_COMPUTE_TYPE", "auto")
    supported_languages: list[str] = _parse_csv(
        os.getenv("SUPPORTED_LANGUAGES", ""),
        "en,kn,hi,ta",
    )

    sample_rate: int = 16000
    frame_samples: int = 512  # 32 ms @ 16 kHz (matches Silero VAD)
    vad_threshold: float = float(os.getenv("VAD_THRESHOLD", "0.50"))
    min_speech_ms: int = int(os.getenv("MIN_SPEECH_MS", "240"))
    silence_end_ms: int = int(os.getenv("SILENCE_END_MS", "900"))
    partial_interval_ms: int = int(os.getenv("PARTIAL_INTERVAL_MS", "1200"))

    max_packet_bytes: int = int(os.getenv("MAX_PACKET_BYTES", "131072"))  # 128 KB
    max_utterance_seconds: int = int(os.getenv("MAX_UTTERANCE_SECONDS", "30"))
    session_idle_timeout_s: int = int(os.getenv("SESSION_IDLE_TIMEOUT_S", "180"))
    retain_raw_audio: bool = False  # Hard privacy default: never persist raw audio


settings = Settings()
