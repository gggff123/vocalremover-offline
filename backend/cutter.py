"""Waveform trimming with sample-accurate selection."""
from __future__ import annotations

import numpy as np

from backend.audio_loader import AudioError


def _fade(signal: np.ndarray, sample_rate: int, fade_ms: float,
          direction: str) -> np.ndarray:
    fade_samples = min(int(sample_rate * max(0.0, fade_ms) / 1000.0),
                       signal.shape[-1])
    if fade_samples <= 0:
        return signal
    curve = np.linspace(0.0, 1.0, fade_samples, dtype=np.float32)
    if direction == "in":
        signal = signal.copy()
        signal[..., :fade_samples] *= curve
    else:
        signal = signal.copy()
        signal[..., -fade_samples:] *= curve[::-1]
    return signal


def cut_audio(audio: np.ndarray, sample_rate: int, start: float, end: float,
              fade_ms: float = 5.0) -> dict:
    try:
        start = float(start)
        end = float(end)
        fade_ms = float(fade_ms)
    except (TypeError, ValueError) as exc:
        raise AudioError("Start and end must be numbers.", "bad_selection") from exc
    if not np.isfinite(start) or not np.isfinite(end):
        raise AudioError("The selection is invalid.", "bad_selection")

    source = audio if audio.ndim == 2 else audio[None, :]
    total = source.shape[1] / float(sample_rate)
    start = max(0.0, min(start, total))
    end = max(0.0, min(end, total))
    if end - start < 0.01:
        raise AudioError("Select at least 0.01 seconds of audio.", "bad_selection")
    start_sample = int(round(start * sample_rate))
    end_sample = int(round(end * sample_rate))
    if end_sample <= start_sample:
        raise AudioError("The selection is too short.", "bad_selection")
    output = np.ascontiguousarray(source[:, start_sample:end_sample], dtype=np.float32)
    output = _fade(output, sample_rate, min(fade_ms, 50.0), "in")
    output = _fade(output, sample_rate, min(fade_ms, 50.0), "out")
    return {
        "audio": output,
        "start": round(start_sample / sample_rate, 6),
        "end": round(end_sample / sample_rate, 6),
        "duration": round((end_sample - start_sample) / sample_rate, 6),
    }
