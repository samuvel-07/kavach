from __future__ import annotations

import logging
import numpy as np

logger = logging.getLogger("kavach.voice.vad")

_FRAME_SAMPLES = 512
_CONTEXT_SAMPLES = 64


class SileroVadStream:
    """Per-session stateful streaming wrapper around Silero VAD ONNX (preserves LSTM h/c & context)."""

    def __init__(self, session, threshold: float = 0.50) -> None:
        self._session = session
        self.threshold = threshold
        self._h = np.zeros((1, 1, 128), dtype=np.float32)
        self._c = np.zeros((1, 1, 128), dtype=np.float32)
        self._context = np.zeros((1, _CONTEXT_SAMPLES), dtype=np.float32)

    def reset(self) -> None:
        self._h.fill(0.0)
        self._c.fill(0.0)
        self._context.fill(0.0)

    def frame_probability(self, frame_f32: np.ndarray) -> tuple[float, float]:
        """Returns (speech_probability, rms_energy) for a mono float32 chunk at 16 kHz."""
        if frame_f32.size == 0:
            return 0.0, 0.0

        rms = float(np.sqrt(np.mean(np.square(frame_f32))))
        if self._session is None:
            energy_prob = max(0.0, min(1.0, (rms - 0.008) / 0.045))
            return energy_prob, rms

        audio = frame_f32.astype(np.float32, copy=False).reshape(-1)
        if audio.size < _FRAME_SAMPLES:
            padded = np.zeros(_FRAME_SAMPLES, dtype=np.float32)
            padded[: audio.size] = audio
            audio = padded

        max_prob = 0.0
        n_chunks = audio.size // _FRAME_SAMPLES
        try:
            for i in range(n_chunks):
                chunk = audio[i * _FRAME_SAMPLES : (i + 1) * _FRAME_SAMPLES].reshape(1, _FRAME_SAMPLES)
                inp = np.concatenate((self._context, chunk), axis=1)
                self._context = chunk[:, -_CONTEXT_SAMPLES:].copy()
                probs, self._h, self._c = self._session.run(
                    None,
                    {"input": inp, "h": self._h, "c": self._c},
                )
                prob = float(np.max(probs))
                if prob > max_prob:
                    max_prob = prob
            return max(0.0, min(1.0, max_prob)), rms
        except Exception as exc:
            logger.debug("Silero stream step fallback to RMS energy: %s", exc)
            energy_prob = max(0.0, min(1.0, (rms - 0.008) / 0.045))
            return energy_prob, rms


class SileroVadAdapter:
    """
    Wraps faster-whisper's bundled Silero VAD ONNX model (no PyTorch required).
    Creates isolated per-WebSocket streaming states so LSTM context stays accurate
    without leaking across sessions.
    """

    def __init__(self, sample_rate: int = 16000, threshold: float = 0.50) -> None:
        self.sample_rate = sample_rate
        self.threshold = threshold
        self.backend = "energy-fallback"
        self._model = None
        self._session = None
        self._load()

    def _load(self) -> None:
        try:
            from faster_whisper.vad import get_vad_model
            self._model = get_vad_model()
            self._session = getattr(self._model, "session", None)
            self.backend = "silero-onnx"
            logger.info("Loaded bundled Silero VAD (ONNX Runtime, stateful=%s)", self._session is not None)
        except Exception as exc:
            logger.warning("Silero VAD unavailable, using RMS energy fallback: %s", exc)
            self._model = None
            self._session = None
            self.backend = "energy-fallback"

    def create_stream(self) -> SileroVadStream:
        """Returns a fresh stateful VAD stream for one WebSocket session."""
        return SileroVadStream(self._session, threshold=self.threshold)

    def frame_probability(self, frame_f32: np.ndarray) -> tuple[float, float]:
        """Stateless single-chunk helper (creates a fresh stream per call)."""
        return self.create_stream().frame_probability(frame_f32)
