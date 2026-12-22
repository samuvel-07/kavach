"""Benchmark Faster-Whisper compute modes (int8_float16, float16, cpu int8) on real synthesized speech."""
from __future__ import annotations

import json
import subprocess
import tempfile
import time
import wave
from pathlib import Path

import numpy as np

from asr import FasterWhisperEngine, _has_cuda_blas_runtime, detect_gpu_info


def make_tts_wav(text: str, out_path: Path) -> None:
    ps = (
        "Add-Type -AssemblyName System.Speech; "
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        "$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono'); "
        f"$s.SetOutputToWaveFile('{str(out_path)}', $f); "
        f"$s.Speak('{text}'); $s.Dispose()"
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)


def load_wav_f32(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wf:
        raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def main() -> None:
    gpu_before = detect_gpu_info()
    model_name = "base"
    modes = []
    if gpu_before["cudaDeviceCount"] > 0:
        modes.extend([("cuda", "int8_float16"), ("cuda", "float16")])
    modes.append(("cpu", "int8"))

    with tempfile.TemporaryDirectory() as tmp:
        short_wav = Path(tmp) / "short.wav"
        long_wav = Path(tmp) / "long.wav"
        make_tts_wav("How many robbery cases in 2025", short_wav)
        make_tts_wav(
            "Show all chain snatching and house burglary cases registered in Bengaluru City and Hubballi City during 2025 that are still under investigation",
            long_wav,
        )
        short_audio = load_wav_f32(short_wav)
        long_audio = load_wav_f32(long_wav)
        silence = np.zeros(16000 * 2, dtype=np.float32)
        rng = np.random.default_rng(7)
        noise = (rng.normal(0, 0.015, 16000 * 2)).astype(np.float32)

        results = []
        cuda_ok, cuda_reason = _has_cuda_blas_runtime()
        for device, ctype in modes:
            row = {"model": model_name, "device": device, "computeType": ctype}
            if device == "cuda" and not cuda_ok:
                row["ok"] = False
                row["skipped"] = True
                row["error"] = cuda_reason
                results.append(row)
                print(json.dumps(row, indent=2))
                continue
            try:
                eng = FasterWhisperEngine(model_name=model_name, device=device, compute_type=ctype)
                eng.ensure_loaded()
                row["ok"] = True
                row["loadMs"] = eng.last_load_ms
                row["gpuAfterLoad"] = detect_gpu_info().get("freeMb")
                row["short"] = eng.transcribe(short_audio, language="en")
                row["long"] = eng.transcribe(long_audio, language="en")
                row["silence"] = eng.transcribe(silence, language="en")
                row["noise"] = eng.transcribe(noise, language="en")
                del eng
            except Exception as exc:
                row["ok"] = False
                row["error"] = str(exc)
            results.append(row)
            print(json.dumps(row, indent=2))

        out = Path(__file__).parent / "benchmark_results.json"
        out.write_text(json.dumps({"gpuBefore": gpu_before, "results": results}, indent=2), encoding="utf-8")
        print(f"Saved {out}")


if __name__ == "__main__":
    main()
