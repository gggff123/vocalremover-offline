"""Pitch shifting that preserves duration (phase vocoder)."""
from __future__ import annotations

import numpy as np

from backend.audio_loader import AudioError


def shift_pitch(audio: np.ndarray, sample_rate: int, semitones: float) -> np.ndarray:
    """Shift pitch by semitones while keeping the same number of samples."""
    try:
        semitones = float(semitones)
    except (TypeError, ValueError) as exc:
        raise AudioError("The pitch amount must be a number.", "bad_pitch") from exc
    if not np.isfinite(semitones):
        raise AudioError("The pitch amount is invalid.", "bad_pitch")
    if abs(semitones) < 0.001:
        return np.ascontiguousarray(audio, dtype=np.float32)
    if semitones < -24 or semitones > 24:
        raise AudioError("Pitch shift must stay between -24 and +24 semitones.",
                         "bad_pitch")
    import librosa

    source = audio if audio.ndim == 2 else audio[None, :]
    channels: list[np.ndarray] = []
    for channel in source:
        shifted = librosa.effects.pitch_shift(
            y=np.asarray(channel, dtype=np.float32),
            sr=int(sample_rate),
            n_steps=float(semitones),
            bins_per_octave=12,
            res_type="soxr_hq",
        )
        channels.append(np.asarray(shifted, dtype=np.float32))
    return np.ascontiguousarray(np.vstack(channels), dtype=np.float32)
