"""Tempo changes with optional pitch preservation."""
from __future__ import annotations

from fractions import Fraction

import numpy as np

from backend.audio_loader import AudioError


def change_speed(audio: np.ndarray, sample_rate: int, rate: float,
                 preserve_pitch: bool = True) -> np.ndarray:
    """Change playback speed by ``rate`` (0.5x - 2.0x).

    When preserve_pitch is True a phase-vocoder time stretch is used. When it
    is False the signal is resampled, which changes speed *and* pitch, matching
    a tape-style speed change.
    """
    try:
        rate = float(rate)
    except (TypeError, ValueError) as exc:
        raise AudioError("The speed must be a number.", "bad_speed") from exc
    if not np.isfinite(rate):
        raise AudioError("The speed is invalid.", "bad_speed")
    if rate < 0.25 or rate > 4.0:
        raise AudioError("Speed must be between 0.25x and 4.0x.", "bad_speed")
    if abs(rate - 1.0) < 0.0001:
        return np.ascontiguousarray(audio, dtype=np.float32)

    source = audio if audio.ndim == 2 else audio[None, :]
    if preserve_pitch:
        import librosa
        channels = [
            np.asarray(
                librosa.effects.time_stretch(
                    y=np.asarray(channel, dtype=np.float32), rate=rate,
                ),
                dtype=np.float32,
            )
            for channel in source
        ]
        return np.ascontiguousarray(np.vstack(channels), dtype=np.float32)

    fraction = Fraction(rate).limit_denominator(2000)
    from scipy.signal import resample_poly
    output = resample_poly(source, fraction.denominator, fraction.numerator, axis=1)
    return np.ascontiguousarray(output, dtype=np.float32)
