"""Concatenate audio segments with gaps and equal-power crossfades."""
from __future__ import annotations

import numpy as np

from backend.audio_loader import AudioError, to_stereo


def join_audio(segments: list[np.ndarray], sample_rate: int,
               gaps: list[float] | None = None,
               crossfade: float = 0.0) -> np.ndarray:
    """Join stereo segments. ``gaps`` has one value between each pair."""
    if not segments:
        raise AudioError("Add at least one audio file to join.", "empty_join")
    prepared: list[np.ndarray] = []
    for segment in segments:
        if segment is None or segment.size == 0:
            raise AudioError("One of the files has no audio.", "empty_join")
        prepared.append(to_stereo(segment))
    if len(prepared) == 1:
        return np.ascontiguousarray(prepared[0], dtype=np.float32)

    try:
        crossfade = max(0.0, min(10.0, float(crossfade)))
    except (TypeError, ValueError):
        crossfade = 0.0
    gap_values = list(gaps or [])
    output = prepared[0].copy()

    for index in range(1, len(prepared)):
        segment = prepared[index]
        gap = 0.0
        if index - 1 < len(gap_values):
            try:
                gap = max(0.0, min(30.0, float(gap_values[index - 1])))
            except (TypeError, ValueError):
                gap = 0.0
        if crossfade > 0:
            frames = min(int(round(crossfade * sample_rate)), output.shape[1],
                         segment.shape[1])
            if frames > 0:
                t = np.linspace(0.0, np.pi / 2.0, frames, dtype=np.float32)
                fade_out = np.cos(t)
                fade_in = np.sin(t)
                blended = output[:, -frames:] * fade_out + segment[:, :frames] * fade_in
                output = np.concatenate(
                    [output[:, :-frames], blended, segment[:, frames:]], axis=1
                )
                continue
        gap_samples = int(round(gap * sample_rate))
        pieces = [output]
        if gap_samples > 0:
            pieces.append(np.zeros((2, gap_samples), dtype=np.float32))
        pieces.append(segment)
        output = np.concatenate(pieces, axis=1)

    peak = float(np.max(np.abs(output))) if output.size else 0.0
    if peak > 0.999:
        output *= 0.999 / peak
    return np.ascontiguousarray(output, dtype=np.float32)
