"""CPU inference wrapper around Demucs / HTDemucs / MDX models."""
from __future__ import annotations

import types
from typing import Any

import numpy as np

import config
from backend import model_manager
from backend.audio_loader import to_stereo
from backend.errors import AppError


class _ProgressIterator:
    """Small stand-in for tqdm that forwards real chunk progress to a job."""

    def __init__(self, iterable, ctx: Any, start: float, end: float,
                 stage: str = "Separating"):
        self._iterable = list(iterable)
        self._ctx = ctx
        self._start = start
        self._end = end
        self._stage = stage

    def __iter__(self):
        total = max(1, len(self._iterable))
        for index, item in enumerate(self._iterable):
            self._ctx.check_cancelled()
            yield item
            pct = self._start + (self._end - self._start) * ((index + 1) / total)
            self._ctx.update(
                pct, self._stage,
                f"Separating chunk {index + 1} of {total} "
                f"({int(100 * (index + 1) / total)}%)",
            )


def _apply_model_with_progress(model, mix, model_id: str, ctx: Any,
                               start: float, end: float):
    import demucs.apply as demucs_apply
    import torch

    settings = config.load_settings()
    if model_id.startswith("htdemucs"):
        segment = max(3.0, min(8.0, float(settings["segment"])))
    else:
        segment = getattr(model, "segment", None) or max(10.0, float(settings["segment"]))

    old_tqdm = getattr(demucs_apply, "tqdm", None)
    demucs_apply.tqdm = types.SimpleNamespace(
        tqdm=lambda iterable, **kwargs: _ProgressIterator(
            iterable, ctx, start, end, "Separating"
        )
    )
    try:
        with torch.no_grad():
            output = demucs_apply.apply_model(
                model,
                mix,
                shifts=int(settings.get("shifts", 0)),
                split=True,
                overlap=float(settings.get("overlap", 0.25)),
                transition_power=1.0,
                progress=True,
                device="cpu",
                num_workers=0,
                segment=segment,
            )
    finally:
        if old_tqdm is not None:
            demucs_apply.tqdm = old_tqdm
    return output


def separate(
    audio: np.ndarray,
    sample_rate: int,
    model_id: str | None,
    ctx: Any,
    start_progress: float = 6.0,
    end_progress: float = 90.0,
) -> tuple[np.ndarray, list[str], str, np.ndarray]:
    """Run source separation on a (channels, samples) float32 array.

    Returns (stems array [sources, channels, samples], source names, model_id,
    original stereo mix). The caller owns memory cleanup.
    """
    import torch

    model_id = model_manager.resolve_model(model_id)
    ctx.update(start_progress, "Loading model", "Loading the selected AI model")
    model, sources, model_id = model_manager.load_for_inference(model_id)
    model_manager.set_model_threads()

    stereo = to_stereo(audio)
    if sample_rate != 44100:
        import librosa
        stereo = np.asarray(
            librosa.resample(stereo, orig_sr=sample_rate, target_sr=44100,
                             res_type="soxr_hq"),
            dtype=np.float32,
        )
        sample_rate = 44100
    if stereo.shape[1] < 1024:
        raise AppError("The audio is too short for AI separation.", "too_short")
    mix = torch.from_numpy(stereo).float().unsqueeze(0)

    # Match the official Demucs pipeline level normalization exactly.
    ref = mix.mean(dim=1, keepdim=True)  # mono reference
    ref_mean = ref.mean()
    ref_std = ref.std()
    if float(ref_std) < 1e-7:
        raise AppError(
            "The audio is silent, so there is nothing to separate.", "silent_audio"
        )
    normalized = (mix - ref_mean) / ref_std

    ctx.update(start_progress + 1, "Separating",
               "Running AI inference on CPU. This can take several minutes.")
    output = _apply_model_with_progress(
        model, normalized, model_id, ctx, start_progress + 1, end_progress
    )
    output = output[0] * ref_std + ref_mean
    stems = output.detach().cpu().numpy().astype(np.float32)

    # Demucs can produce occasional over-1.0 peaks. Scale every stem by the
    # same factor so the mix relationship is preserved.
    peak = float(np.max(np.abs(stems))) if stems.size else 0.0
    if peak > 0.999:
        stems *= 0.999 / peak

    ctx.update(end_progress, "Separating", "Separation complete")
    return stems, list(sources), model_id, stereo
