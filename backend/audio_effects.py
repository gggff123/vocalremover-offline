"""Real DSP effects used by the Effects page and other tools."""
from __future__ import annotations

import math

import numpy as np
from scipy import signal as sps

from backend.audio_loader import AudioError


def _number(value, name: str, default: float, low: float, high: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise AudioError(f"{name} must be a number.", "bad_effect") from exc
    if not math.isfinite(number):
        raise AudioError(f"{name} is invalid.", "bad_effect")
    return max(low, min(high, number))


def db_to_gain(db: float) -> float:
    return float(10.0 ** (db / 20.0))


def gain(audio: np.ndarray, db: float) -> np.ndarray:
    db = _number(db, "Volume", 0.0, -60.0, 30.0)
    return np.ascontiguousarray(audio * db_to_gain(db), dtype=np.float32)


def normalize(audio: np.ndarray, target_db: float = -1.0,
              mode: str = "peak") -> np.ndarray:
    target_db = _number(target_db, "Target level", -1.0, -40.0, 0.0)
    source = audio if audio.ndim == 2 else audio[None, :]
    if source.size == 0:
        raise AudioError("There is no audio to normalize.", "empty_audio")
    if mode == "rms":
        rms = float(np.sqrt(np.mean(np.square(source.astype(np.float64), dtype=np.float64))))
        if rms <= 1e-9:
            raise AudioError("The audio is silent and cannot be normalized.",
                             "silent_audio")
        current_db = 20.0 * math.log10(rms)
        factor = db_to_gain(target_db - current_db)
    else:
        peak = float(np.max(np.abs(source)))
        if peak <= 1e-9:
            raise AudioError("The audio is silent and cannot be normalized.",
                             "silent_audio")
        factor = db_to_gain(target_db) / peak
    output = source * factor
    peak = float(np.max(np.abs(output)))
    if peak > 0.999:
        output *= 0.999 / peak
    return np.ascontiguousarray(output, dtype=np.float32)


def fade(audio: np.ndarray, sample_rate: int, seconds: float,
         direction: str = "in") -> np.ndarray:
    seconds = _number(seconds, "Fade length", 1.0, 0.0, 3600.0)
    output = np.array(audio, dtype=np.float32, copy=True)
    frames = min(int(round(seconds * sample_rate)), output.shape[-1])
    if frames <= 0:
        return output
    t = np.linspace(0.0, np.pi / 2.0, frames, dtype=np.float32)
    curve = np.sin(t) ** 2
    if direction == "in":
        output[..., :frames] *= curve
    elif direction == "out":
        output[..., -frames:] *= curve[::-1]
    else:
        raise AudioError("Fade direction must be in or out.", "bad_effect")
    return output


def reverse(audio: np.ndarray) -> np.ndarray:
    return np.ascontiguousarray(np.flip(audio, axis=-1), dtype=np.float32)


def _band(audio: np.ndarray, sample_rate: int, cutoff: float,
          kind: str, order: int = 4) -> np.ndarray:
    nyquist = sample_rate / 2.0
    cutoff = max(20.0, min(nyquist * 0.95, cutoff))
    sos = sps.butter(order, cutoff / nyquist, btype=kind, output="sos")
    try:
        return sps.sosfiltfilt(sos, audio, axis=-1).astype(np.float32)
    except ValueError:
        return sps.sosfilt(sos, audio, axis=-1).astype(np.float32)


def equalizer(audio: np.ndarray, sample_rate: int, low_db: float = 0.0,
              mid_db: float = 0.0, high_db: float = 0.0,
              low_freq: float = 200.0, high_freq: float = 4000.0) -> np.ndarray:
    low_db = _number(low_db, "Low gain", 0.0, -24.0, 24.0)
    mid_db = _number(mid_db, "Mid gain", 0.0, -24.0, 24.0)
    high_db = _number(high_db, "High gain", 0.0, -24.0, 24.0)
    low_freq = _number(low_freq, "Low crossover", 200.0, 40.0, 2000.0)
    high_freq = _number(high_freq, "High crossover", 4000.0, 800.0, 16000.0)
    if high_freq <= low_freq * 1.5:
        raise AudioError("The high crossover must be above the low crossover.",
                         "bad_effect")
    if abs(low_db) < 0.01 and abs(mid_db) < 0.01 and abs(high_db) < 0.01:
        return np.ascontiguousarray(audio, dtype=np.float32)
    source = audio if audio.ndim == 2 else audio[None, :]
    low = _band(source, sample_rate, low_freq, "lowpass")
    high = _band(source, sample_rate, high_freq, "highpass")
    mid = source - low - high
    output = low * db_to_gain(low_db) + mid * db_to_gain(mid_db) + high * db_to_gain(high_db)
    peak = float(np.max(np.abs(output)))
    if peak > 0.999:
        output *= 0.999 / peak
    return np.ascontiguousarray(output, dtype=np.float32)


def bass_boost(audio: np.ndarray, sample_rate: int, amount_db: float = 6.0) -> np.ndarray:
    amount_db = _number(amount_db, "Bass boost", 6.0, 0.0, 18.0)
    return equalizer(audio, sample_rate, low_db=amount_db)


def mono_stereo(audio: np.ndarray, mode: str = "mono") -> np.ndarray:
    source = audio if audio.ndim == 2 else audio[None, :]
    if mode == "mono":
        mono = source.mean(axis=0)
        return np.ascontiguousarray(mono[None, :], dtype=np.float32)
    if mode == "stereo":
        if source.shape[0] >= 2:
            output = np.vstack([source[0], source[1]])
        else:
            output = np.vstack([source[0], source[0]])
        return np.ascontiguousarray(output, dtype=np.float32)
    raise AudioError("Channel mode must be mono or stereo.", "bad_effect")


def remove_silence(audio: np.ndarray, sample_rate: int,
                   threshold_db: float = -45.0, min_silence: float = 0.35,
                   keep_silence: float = 0.08) -> tuple[np.ndarray, float]:
    """Collapse long silent regions and trim silent edges."""
    threshold_db = _number(threshold_db, "Silence threshold", -45.0, -80.0, -10.0)
    min_silence = _number(min_silence, "Minimum silence", 0.35, 0.05, 10.0)
    keep_silence = _number(keep_silence, "Keep silence", 0.08, 0.0, 2.0)
    source = audio if audio.ndim == 2 else audio[None, :]
    if source.size == 0:
        raise AudioError("There is no audio to process.", "empty_audio")

    hop = max(1, int(sample_rate * 0.01))
    frame = hop * 4
    mono = source.mean(axis=0)
    count = max(1, 1 + (mono.size - frame) // hop)
    rms = np.array([
        float(np.sqrt(np.mean(mono[i * hop:i * hop + frame] ** 2) + 1e-12))
        for i in range(count)
    ])
    threshold = db_to_gain(threshold_db)
    voiced = rms >= threshold
    if not voiced.any():
        raise AudioError("The whole file is below the silence threshold.",
                         "silent_audio")
    min_frames = max(1, int(round(min_silence / 0.01)))
    keep_frames = max(0, int(round((keep_silence / 2.0) / 0.01)))

    regions: list[tuple[int, int]] = []
    index = 0
    while index < count:
        if not voiced[index]:
            index += 1
            continue
        start = index
        while index < count and voiced[index]:
            index += 1
        end = index
        start = max(0, start - keep_frames)
        end = min(count, end + keep_frames)
        if regions and start - regions[-1][1] < min_frames:
            regions[-1] = (regions[-1][0], end)
        else:
            regions.append((start, end))

    # Remove leading/trailing silence fully.
    regions[0] = (max(0, regions[0][0]), regions[0][1])
    regions[-1] = (regions[-1][0], min(count, regions[-1][1]))

    chunks: list[np.ndarray] = []
    for start_frame, end_frame in regions:
        start_sample = start_frame * hop
        end_sample = min(source.shape[1], end_frame * hop + frame)
        if end_sample - start_sample <= 0:
            continue
        chunk = source[:, start_sample:end_sample]
        fade_frames = min(int(sample_rate * 0.005), chunk.shape[1] // 2)
        if fade_frames > 0:
            curve = np.linspace(0.0, 1.0, fade_frames, dtype=np.float32)
            chunk = chunk.copy()
            chunk[:, :fade_frames] *= curve
            chunk[:, -fade_frames:] *= curve[::-1]
        chunks.append(chunk)
    if not chunks:
        raise AudioError("No audible audio remained after silence removal.",
                         "silent_audio")
    output = np.concatenate(chunks, axis=1)
    removed = max(0.0, source.shape[1] / sample_rate - output.shape[1] / sample_rate)
    return np.ascontiguousarray(output, dtype=np.float32), round(removed, 3)


EFFECT_NAMES = {
    "gain", "normalize", "fade_in", "fade_out", "reverse", "equalizer",
    "bass_boost", "mono", "stereo", "remove_silence",
}


def apply_effect(audio: np.ndarray, sample_rate: int, effect: str,
                 params: dict | None = None) -> tuple[np.ndarray, dict]:
    """Apply one named effect. Returns (audio, extra metadata)."""
    params = params or {}
    effect = (effect or "").strip().lower()
    meta: dict = {"effect": effect}

    if effect == "gain":
        return gain(audio, params.get("db", 0.0)), meta
    if effect == "normalize":
        return normalize(audio, params.get("target_db", -1.0),
                         params.get("mode", "peak")), meta
    if effect == "fade_in":
        return fade(audio, sample_rate, params.get("seconds", 1.0), "in"), meta
    if effect == "fade_out":
        return fade(audio, sample_rate, params.get("seconds", 1.0), "out"), meta
    if effect == "reverse":
        return reverse(audio), meta
    if effect == "equalizer":
        return equalizer(
            audio, sample_rate, params.get("low_db", 0.0),
            params.get("mid_db", 0.0), params.get("high_db", 0.0),
            params.get("low_freq", 200.0), params.get("high_freq", 4000.0),
        ), meta
    if effect == "bass_boost":
        return bass_boost(audio, sample_rate, params.get("amount_db", 6.0)), meta
    if effect == "mono":
        return mono_stereo(audio, "mono"), meta
    if effect == "stereo":
        return mono_stereo(audio, "stereo"), meta
    if effect == "remove_silence":
        output, removed = remove_silence(
            audio, sample_rate, params.get("threshold_db", -45.0),
            params.get("min_silence", 0.35), params.get("keep_silence", 0.08),
        )
        meta["removed_seconds"] = removed
        return output, meta
    raise AudioError(f"Unknown effect: {effect or '(none)'}", "bad_effect")


def apply_chain(audio: np.ndarray, sample_rate: int,
                effects: list[dict]) -> tuple[np.ndarray, list[dict]]:
    if not isinstance(effects, list) or not effects:
        raise AudioError("Choose at least one effect.", "bad_effect")
    if len(effects) > 12:
        raise AudioError("Too many effects in one pass (maximum 12).", "bad_effect")
    output = np.ascontiguousarray(audio, dtype=np.float32)
    details: list[dict] = []
    for item in effects:
        if not isinstance(item, dict):
            raise AudioError("Invalid effect description.", "bad_effect")
        output, meta = apply_effect(
            output, sample_rate, str(item.get("type", "")),
            item.get("params") or {},
        )
        details.append(meta)
    peak = float(np.max(np.abs(output))) if output.size else 0.0
    if peak > 0.999:
        output *= 0.999 / peak
    return output, details
