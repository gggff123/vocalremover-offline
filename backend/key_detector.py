"""Musical key estimation using chroma and Krumhansl-Kessler profiles."""
from __future__ import annotations

import numpy as np

from backend.audio_loader import AudioError, to_mono

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Krumhansl-Kessler key profiles.
_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66,
                   2.29, 2.88], dtype=np.float64)
_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69,
                   3.34, 3.17], dtype=np.float64)


def detect_key(audio: np.ndarray, sample_rate: int) -> dict:
    mono = to_mono(audio)
    if mono.size < sample_rate * 1.5:
        raise AudioError("Audio must be at least 1.5 seconds long for key detection.",
                         "too_short")
    import librosa

    analysis_sr = 22050
    if sample_rate != analysis_sr:
        mono = librosa.resample(mono, orig_sr=sample_rate, target_sr=analysis_sr,
                                res_type="soxr_hq")
    mono = np.asarray(mono, dtype=np.float32)
    try:
        chroma = librosa.feature.chroma_cqt(
            y=mono, sr=analysis_sr, hop_length=2048, bins_per_octave=12
        )
    except Exception:  # noqa: BLE001 - fall back to STFT chroma
        chroma = librosa.feature.chroma_stft(y=mono, sr=analysis_sr, hop_length=2048)
    profile = chroma.mean(axis=1)
    if not np.all(np.isfinite(profile)) or float(profile.sum()) <= 1e-9:
        raise AudioError("The audio is too quiet or silent for key detection.",
                         "silent_audio")
    profile = profile / profile.sum()

    scores: list[tuple[float, int, str]] = []
    for tonic in range(12):
        for mode, template in (("major", _MAJOR), ("minor", _MINOR)):
            rotated = np.roll(template, tonic)
            rotated = rotated / rotated.sum()
            score = float(np.dot(profile, rotated))
            scores.append((score, tonic, mode))
    scores.sort(reverse=True)
    best_score, tonic, mode = scores[0]
    runner_up = scores[1][0]
    margin = max(0.0, (best_score - runner_up) / best_score) if best_score else 0.0

    # Correlation margin is a relative separation score, not a calibrated
    # probability. The API labels it as such so the UI never invents confidence.
    return {
        "key": NOTE_NAMES[tonic],
        "mode": mode,
        "label": f"{NOTE_NAMES[tonic]} {mode}",
        "tonic": tonic,
        "score": round(float(best_score), 5),
        "separation": round(float(margin), 5),
        "confidence": None,
        "method": "Krumhansl-Kessler chroma profile",
        "chroma": [round(float(v), 4) for v in chroma.mean(axis=1)],
        "estimated": True,
    }
