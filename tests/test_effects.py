"""Unit tests for DSP building blocks."""
from __future__ import annotations

import numpy as np
import pytest

from backend import audio_effects, pitch, tempo
from backend.audio_loader import AudioError


def tone(seconds: float = 2.0, sample_rate: int = 22050) -> np.ndarray:
    t = np.arange(int(seconds * sample_rate), dtype=np.float32) / sample_rate
    return np.stack([
        0.2 * np.sin(2 * np.pi * 220 * t),
        0.2 * np.sin(2 * np.pi * 330 * t),
    ]).astype(np.float32)


def test_reverse_normalize_and_channels():
    audio = tone(0.5)
    reversed_audio = audio_effects.reverse(audio)
    assert np.allclose(reversed_audio[0], audio[0][::-1])
    normalized = audio_effects.normalize(audio, target_db=-3.0)
    assert 0.6 < float(np.max(np.abs(normalized))) <= 0.9991
    mono = audio_effects.mono_stereo(audio, "mono")
    assert mono.shape == (1, audio.shape[1])
    stereo = audio_effects.mono_stereo(mono, "stereo")
    assert stereo.shape == (2, audio.shape[1])


def test_effect_chain_applies_in_order():
    audio = tone(0.5)
    output, details = audio_effects.apply_chain(audio, 22050, [
        {"type": "equalizer", "params": {"low_db": 2, "high_db": 3}},
        {"type": "gain", "params": {"db": -4}},
    ])
    assert output.shape == audio.shape
    assert [item["effect"] for item in details] == ["equalizer", "gain"]
    assert float(np.max(np.abs(output))) <= 0.9991


def test_silence_removal_shortens_audio():
    sample_rate = 22050
    voiced = tone(0.4)[0]
    silence = np.zeros(int(0.8 * sample_rate), dtype=np.float32)
    audio = np.stack([np.concatenate([silence, voiced, silence])] * 2)
    output, removed = audio_effects.remove_silence(
        audio, sample_rate, threshold_db=-40, min_silence=0.1, keep_silence=0.01,
    )
    assert output.shape[1] < audio.shape[1]
    assert removed > 1.0
    assert np.max(np.abs(output)) > 0.01


def test_bad_effect_is_rejected():
    with pytest.raises(AudioError):
        audio_effects.apply_effect(tone(0.2), 22050, "does_not_exist")


def test_pitch_and_tempo_change_lengths():
    audio = tone(2.0)
    shifted = pitch.shift_pitch(audio, 22050, 2.0)
    assert shifted.shape[1] == audio.shape[1]
    faster = tempo.change_speed(audio, 22050, 1.25, preserve_pitch=True)
    assert 1.4 < faster.shape[1] / 22050 < 1.8
    resampled = tempo.change_speed(audio, 22050, 1.5, preserve_pitch=False)
    assert 1.2 < resampled.shape[1] / 22050 < 1.5
