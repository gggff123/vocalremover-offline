"""Karaoke / voice recorder helpers: conversion and synchronized mixing."""
from __future__ import annotations

from pathlib import Path

import numpy as np

import config
from backend.audio_export import encode_audio, unique_path
from backend.audio_loader import AudioError, decode_audio, to_stereo


def mix_voice_with_backing(
    instrumental: Path,
    vocal: Path,
    instrumental_gain_db: float = 0.0,
    vocal_gain_db: float = 0.0,
    vocal_offset_ms: float = 0.0,
) -> np.ndarray:
    """Mix a recorded vocal over an instrumental at 44.1 kHz stereo."""
    sample_rate = 44100
    inst, _ = decode_audio(instrumental, sample_rate, mono=False)
    voice, _ = decode_audio(vocal, sample_rate, mono=False)
    inst = to_stereo(inst)
    voice = to_stereo(voice)

    inst_gain = float(10.0 ** (float(instrumental_gain_db) / 20.0))
    voice_gain = float(10.0 ** (float(vocal_gain_db) / 20.0))
    offset = int(round(float(vocal_offset_ms) * sample_rate / 1000.0))
    voice_length = voice.shape[1]
    if offset >= 0:
        total = max(inst.shape[1], offset + voice_length)
    else:
        total = max(inst.shape[1], voice_length + offset)
    output = np.zeros((2, total), dtype=np.float32)
    output[:, : inst.shape[1]] += inst * inst_gain
    for channel in range(2):
        source = voice[channel]
        if offset >= 0:
            dest_start = offset
            src_start = 0
        else:
            dest_start = 0
            src_start = -offset
        count = min(source.size - src_start, total - dest_start)
        if count > 0:
            output[channel, dest_start:dest_start + count] += (
                source[src_start:src_start + count] * voice_gain
            )
    peak = float(np.max(np.abs(output)))
    if peak > 0.999:
        output *= 0.999 / peak
    return np.ascontiguousarray(output, dtype=np.float32)


def convert_recording(source: Path, fmt: str = "wav",
                      bitrate: str | None = None) -> Path:
    audio, sample_rate = decode_audio(source, 44100, mono=False)
    fmt = (fmt or "wav").lower().lstrip(".")
    if fmt not in {"wav", "mp3", "flac"}:
        raise AudioError("Recordings can be exported as WAV, MP3 or FLAC.",
                         "bad_format")
    output = unique_path(config.WORK_DIR, source.stem + "_recording", fmt)
    return encode_audio(output, audio, sample_rate, fmt,
                        bitrate or config.load_settings()["mp3_bitrate"])
