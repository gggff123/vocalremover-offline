"""BPM and beat position estimation using Librosa."""
from __future__ import annotations

import numpy as np

from backend.audio_loader import AudioError, to_mono


def detect_bpm(audio: np.ndarray, sample_rate: int) -> dict:
    mono = to_mono(audio)
    if mono.size < sample_rate * 1.0:
        raise AudioError("Audio must be at least 1 second long for tempo detection.",
                         "too_short")
    import librosa

    analysis_sr = 22050
    if sample_rate != analysis_sr:
        mono = librosa.resample(mono, orig_sr=sample_rate, target_sr=analysis_sr,
                                res_type="soxr_hq")
    mono = np.asarray(mono, dtype=np.float32)
    try:
        tempo, beat_frames = librosa.beat.beat_track(
            y=mono, sr=analysis_sr, hop_length=512, trim=False, units="frames"
        )
        beat_times = librosa.frames_to_time(
            np.asarray(beat_frames), sr=analysis_sr, hop_length=512
        )
    except Exception as exc:  # noqa: BLE001
        raise AudioError(f"Tempo detection failed: {exc}", "analysis_failed") from exc

    tempo_value = float(np.asarray(tempo).reshape(-1)[0]) if np.size(tempo) else 0.0
    if not np.isfinite(tempo_value) or tempo_value <= 0:
        raise AudioError(
            "No reliable tempo was found. The track may have no clear beat.",
            "no_tempo",
        )
    duration = mono.size / analysis_sr
    beats = [round(float(t), 3) for t in beat_times if 0 <= float(t) <= duration]
    # A click track can generate thousands of beats; keep the payload bounded.
    if len(beats) > 4000:
        step = max(1, len(beats) // 4000)
        beats = beats[::step]

    half = tempo_value / 2.0
    double = tempo_value * 2.0
    candidates = sorted({
        round(tempo_value, 2),
        round(half, 2) if 40 <= half <= 240 else round(tempo_value, 2),
        round(double, 2) if 40 <= double <= 240 else round(tempo_value, 2),
    })
    return {
        "bpm": round(tempo_value, 2),
        "bpm_display": round(tempo_value, 1),
        "beats": beats,
        "beat_count": len(beats),
        "duration": round(duration, 3),
        "candidates": candidates,
        "method": "Librosa beat tracker",
        "estimated": True,
        "confidence": None,
    }
