"""Multitrack offline mixing used by the Studio and Karaoke exporters."""
from __future__ import annotations

import numpy as np

from backend.audio_loader import AudioError, decode_audio, to_stereo


def _fade_envelope(frames: int, sample_rate: int, fade_in: float,
                   fade_out: float) -> np.ndarray:
    envelope = np.ones(frames, dtype=np.float32)
    fin = min(frames, max(0, int(round(fade_in * sample_rate))))
    fout = min(frames, max(0, int(round(fade_out * sample_rate))))
    if fin > 0:
        envelope[:fin] *= np.linspace(0.0, 1.0, fin, dtype=np.float32)
    if fout > 0:
        envelope[-fout:] *= np.linspace(1.0, 0.0, fout, dtype=np.float32)
    return envelope


def mix_tracks(tracks: list[dict], sample_rate: int = 44100,
               duration: float | None = None) -> np.ndarray:
    """Mix clip-based tracks.

    Each track: {"gain": 1.0, "mute": false, "solo": false,
                 "clips": [{"path": Path, "start": 0, "offset": 0,
                            "duration": 5, "gain": 1.0,
                            "fade_in": 0, "fade_out": 0}]}
    """
    if not isinstance(tracks, list) or not tracks:
        raise AudioError("The project has no tracks.", "empty_mix")
    if not any(track.get("clips") for track in tracks):
        raise AudioError("Add at least one clip before exporting.", "empty_mix")
    any_solo = any(bool(track.get("solo")) for track in tracks)

    longest = 0.0
    for track in tracks:
        for clip in track.get("clips") or []:
            try:
                end = float(clip.get("start", 0)) + float(clip.get("duration", 0))
            except (TypeError, ValueError):
                end = 0
            longest = max(longest, end)
    total = float(duration or longest)
    if total <= 0:
        raise AudioError("The timeline is empty.", "empty_mix")
    total_frames = int(round(total * sample_rate))
    if total_frames <= 0 or total_frames > sample_rate * 60 * 60 * 4:
        raise AudioError("The mix duration is invalid.", "empty_mix")
    output = np.zeros((2, total_frames), dtype=np.float32)
    used_clips = 0

    for track in tracks:
        if track.get("mute"):
            continue
        if any_solo and not track.get("solo"):
            continue
        try:
            track_gain = float(track.get("gain", 1.0))
        except (TypeError, ValueError):
            track_gain = 1.0
        track_gain = max(0.0, min(4.0, track_gain))
        for clip in track.get("clips") or []:
            source_path = clip.get("path")
            if not source_path:
                continue
            try:
                start = max(0.0, float(clip.get("start", 0.0)))
                offset = max(0.0, float(clip.get("offset", 0.0)))
                duration = float(clip.get("duration", 0.0))
                clip_gain = max(0.0, min(4.0, float(clip.get("gain", 1.0))))
                fade_in = max(0.0, float(clip.get("fade_in", 0.0)))
                fade_out = max(0.0, float(clip.get("fade_out", 0.0)))
            except (TypeError, ValueError):
                continue
            if duration <= 0:
                continue
            try:
                audio, _ = decode_audio(source_path, sample_rate, mono=False)
            except AudioError:
                raise
            audio = to_stereo(audio)
            start_frame = int(round(offset * sample_rate))
            end_frame = min(audio.shape[1], start_frame + int(round(duration * sample_rate)))
            if end_frame <= start_frame:
                continue
            chunk = audio[:, start_frame:end_frame].copy()
            envelope = _fade_envelope(
                chunk.shape[1], sample_rate, fade_in, fade_out
            )
            chunk *= envelope * (track_gain * clip_gain)
            dest = int(round(start * sample_rate))
            available = max(0, min(chunk.shape[1], output.shape[1] - dest))
            if available <= 0:
                continue
            output[:, dest:dest + available] += chunk[:, :available]
            used_clips += 1

    if used_clips == 0:
        raise AudioError("No audible clips were found to mix.", "empty_mix")
    peak = float(np.max(np.abs(output)))
    if peak > 0.999:
        output *= 0.999 / peak
    return np.ascontiguousarray(output, dtype=np.float32)
