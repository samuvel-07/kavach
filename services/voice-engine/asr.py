from __future__ import annotations

import ctypes
import logging
import subprocess
import sys
import threading
import time
from typing import Any

import ctranslate2
import numpy as np
from faster_whisper import WhisperModel

logger = logging.getLogger("kavach.voice.asr")


def _has_cuda_blas_runtime() -> tuple[bool, str | None]:
    """Quick preflight check for CUDA BLAS DLLs so CPU fallback avoids slow failed GPU loads."""
    if sys.platform != "win32":
        return True, None
    for dll in ("cublas64_12.dll",):
        try:
            ctypes.WinDLL(dll)
        except OSError:
            return False, f"{dll} not found (install optional requirements-cuda.txt for GPU acceleration)"
    return True, None


def detect_gpu_info() -> dict[str, Any]:
    info: dict[str, Any] = {
        "cudaDeviceCount": 0,
        "gpuName": None,
        "totalMb": None,
        "freeMb": None,
        "supportedCudaComputeTypes": [],
        "supportedCpuComputeTypes": sorted(ctranslate2.get_supported_compute_types("cpu")),
    }
    try:
        info["cudaDeviceCount"] = ctranslate2.get_cuda_device_count()
        if info["cudaDeviceCount"] > 0:
            info["supportedCudaComputeTypes"] = sorted(ctranslate2.get_supported_compute_types("cuda"))
    except Exception:
        pass

    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"],
            text=True,
            timeout=3,
        ).strip()
        if out:
            name, total, free = [p.strip() for p in out.splitlines()[0].split(",")]
            info["gpuName"] = name
            info["totalMb"] = int(total)
            info["freeMb"] = int(free)
    except Exception:
        pass

    return info


class FasterWhisperEngine:
    """Single-model Faster-Whisper inference engine with automatic CUDA -> CPU fallback."""

    def __init__(self, model_name: str = "base", device: str = "auto", compute_type: str = "auto") -> None:
        self.model_name = model_name
        self.requested_device = device
        self.requested_compute_type = compute_type
        self.active_device: str = "unloaded"
        self.active_compute_type: str = "unloaded"
        self.gpu_info: dict[str, Any] = detect_gpu_info()
        self.last_load_ms: int | None = None
        self._model: WhisperModel | None = None
        self._lock = threading.Lock()
        self.last_error: str | None = None
        self.fallback_reason: str | None = None

    @property
    def loaded(self) -> bool:
        return self._model is not None

    def _candidate_configs(self) -> list[tuple[str, str]]:
        if self.requested_device != "auto" and self.requested_compute_type != "auto":
            return [(self.requested_device, self.requested_compute_type)]
        if self.requested_device == "cpu":
            return [("cpu", "int8" if self.requested_compute_type == "auto" else self.requested_compute_type)]

        candidates: list[tuple[str, str]] = []
        if self.gpu_info.get("cudaDeviceCount", 0) > 0:
            cuda_ok, cuda_reason = _has_cuda_blas_runtime()
            if cuda_ok:
                cuda_types = set(self.gpu_info.get("supportedCudaComputeTypes", []))
                if self.requested_compute_type != "auto":
                    candidates.append(("cuda", self.requested_compute_type))
                else:
                    if "int8_float16" in cuda_types:
                        candidates.append(("cuda", "int8_float16"))
                    if "float16" in cuda_types:
                        candidates.append(("cuda", "float16"))
                    candidates.append(("cuda", "int8"))
            else:
                self.fallback_reason = cuda_reason
                logger.info("Skipping CUDA candidates: %s; falling back to CPU int8", cuda_reason)
        candidates.append(("cpu", "int8"))
        return candidates

    def ensure_loaded(self) -> None:
        with self._lock:
            if self._model is not None:
                return
            errors = []
            skip_cuda = False
            for device, ctype in self._candidate_configs():
                if skip_cuda and device == "cuda":
                    continue
                t0 = time.perf_counter()
                try:
                    logger.info("Loading faster-whisper model=%s device=%s compute_type=%s", self.model_name, device, ctype)
                    model = WhisperModel(self.model_name, device=device, compute_type=ctype)
                    # Smoke check tiny silent tensor on CUDA so missing DLL errors trigger fallback immediately
                    dummy = np.zeros(1600, dtype=np.float32)
                    list(model.transcribe(dummy, beam_size=1, vad_filter=False)[0])
                    self._model = model
                    self.active_device = device
                    self.active_compute_type = ctype
                    self.last_load_ms = int((time.perf_counter() - t0) * 1000)
                    self.last_error = None
                    logger.info("Loaded %s on %s (%s) in %dms", self.model_name, device, ctype, self.last_load_ms)
                    return
                except Exception as exc:
                    err = f"{device}/{ctype}: {exc}"
                    logger.warning("ASR init failed (%s)", err)
                    errors.append(err)
                    low = str(exc).lower()
                    if device == "cuda" and any(k in low for k in ("cublas", "cudnn", "not found", "cannot be loaded")):
                        skip_cuda = True
                        self.fallback_reason = str(exc)
            self.last_error = "; ".join(errors)
            raise RuntimeError(f"Failed to load Whisper model '{self.model_name}': {self.last_error}")

    def transcribe(
        self,
        audio_f32: np.ndarray,
        *,
        language: str | None = None,
        partial: bool = False,
        supported_languages: list[str] | None = None,
    ) -> dict[str, Any]:
        self.ensure_loaded()
        assert self._model is not None

        norm_lang = None if (not language or language == "auto") else language.lower().strip()
        if norm_lang and supported_languages and norm_lang not in supported_languages:
            raise ValueError(f"Unsupported language: {norm_lang}")

        duration_ms = int((len(audio_f32) / 16000.0) * 1000)
        t0 = time.perf_counter()

        with self._lock:
            segments, info = self._model.transcribe(
                audio_f32,
                language=norm_lang,
                beam_size=1 if partial else 3,
                best_of=1 if partial else 3,
                temperature=0.0,
                condition_on_previous_text=False,
                vad_filter=False,
                without_timestamps=True,
            )
            text = " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()

        latency_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "text": text,
            "language": info.language or norm_lang or "en",
            "languageProb": round(float(info.language_probability or 0.0), 3),
            "durationMs": duration_ms,
            "latencyMs": latency_ms,
            "device": self.active_device,
            "computeType": self.active_compute_type,
            "model": self.model_name,
        }
