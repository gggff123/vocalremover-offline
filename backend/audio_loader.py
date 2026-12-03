"""Audio decoding, probing and waveform helpers.

FFmpeg is used for broad format support. SoundFile is used as a fallback for
WAV/FLAC/OGG so basic tools keep working even if FFmpeg is missing.
"""
from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

import config


class AudioError(Exception):
    """A user-facing audio problem with a stable machine-readable code."""

    def __init__(self, message: str, code: str = "audio_error"):
        super().__init__(message)
        self.code = code
        self.message = message


def _ffmpeg() -> Path:
    path = config.ffmpeg_path()
    if not path:
        raise AudioError(
            "FFmpeg was not found. Run install.bat or place ffmpeg.exe in the bin folder.",
            "ffmpeg_missing",
        )
    return path


def _run(cmd: list[str], timeout: int = 900) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            cmd, capture_output=True, timeout=timeout,
            creationflags=config.subprocess_flags(),
        )
    except subprocess.TimeoutExpired as exc:
        raise AudioError("Audio decoding timed out.", "decode_timeout") from exc
    except OSError as exc:
        raise AudioError(f"Could not start FFmpeg: {exc}", "ffmpeg_missing") from exc


def _ffmpeg_error(stderr: bytes) -> str:
    text = stderr.decode("utf-8", errors="replace").strip()
    tail = "\n".join(text.splitlines()[-4:])
    return tail or "Unknown decoder error"


def probe_audio(path: Path) -> dict[str, Any]:
    """Return duration/sample rate/channels/format information."""
    path = Path(path)
    if not path.is_file():
        raise AudioError("The audio file no longer exists.", "file_missing")

    ffprobe = config.ffprobe_path()
    if ffprobe:
        proc = _run([
            str(ffprobe), "-v", "error", "-print_format", "json",
            "-show_format", "-show_streams", str(path),
        ], timeout=90)
        if proc.returncode == 0 and proc.stdout:
            try:
                data = json.loads(proc.stdout.decode("utf-8", errors="replace"))
                audio_streams = [
                    s for s in data.get("streams", [])
                    if s.get("codec_type") == "audio"
                ]
                if not audio_streams:
                    raise AudioError("This file contains no audio stream.", "no_audio")
                stream = audio_streams[0]
                fmt = data.get("format", {})
                duration = _float_or_none(fmt.get("duration")) or _float_or_none(
                    stream.get("duration")
                )
                return {
                    "duration": round(duration, 3) if duration else None,
                    "sample_rate": _int_or_none(stream.get("sample_rate")),
                    "channels": _int_or_none(stream.get("channels")),
                    "codec": stream.get("codec_name"),
                    "format": (fmt.get("format_name") or path.suffix.lstrip(".")),
                    "bit_rate": _int_or_none(fmt.get("bit_rate")),
                    "size": path.stat().st_size,
                }
            except (ValueError, KeyError, json.JSONDecodeError):
                pass

    # SoundFile fallback for common uncompressed/lightly compressed formats.
    try:
        info = sf.info(str(path))
        return {
            "duration": round(float(info.duration), 3),
            "sample_rate": int(info.samplerate),
            "channels": int(info.channels),
            "codec": info.subtype,
            "format": info.format,
            "bit_rate": None,
            "size": path.stat().st_size,
        }
    except (sf.LibsndfileError, RuntimeError, ValueError):
        pass

    # Last resort: decode a short portion with FFmpeg to prove it is playable.
    ffmpeg = _ffmpeg()
    proc = _run([
        str(ffmpeg), "-nostdin", "-hide_banner", "-loglevel", "error",
        "-i", str(path), "-vn", "-map", "0:a:0", "-t", "1",
        "-f", "f32le", "-acodec", "pcm_f32le", "-ac", "1", "-ar", "8000",
        "pipe:1",
    ], timeout=120)
    if proc.returncode != 0 or not proc.stdout:
        raise AudioError(
            "This file could not be decoded. It may be corrupted or unsupported. "
            f"{_ffmpeg_error(proc.stderr)}",
            "decode_failed",
        )
    duration = None
    try:
        import mutagen  # optional, not required
    except ImportError:
        pass
    return {
        "duration": duration,
        "sample_rate": None,
        "channels": None,
        "codec": None,
        "format": path.suffix.lstrip(".") or "unknown",
        "bit_rate": None,
        "size": path.stat().st_size,
    }


def _float_or_none(value: Any) -> float | None:
    try:
        number = float(value)
        return number if math.isfinite(number) and number > 0 else None
    except (TypeError, ValueError):
        return None


def _int_or_none(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def decode_audio(
    path: Path,
    sample_rate: int = 44100,
    mono: bool = False,
    max_seconds: float | None = None,
    start: float = 0.0,
) -> tuple[np.ndarray, int]:
    """Decode audio into a float32 array shaped (channels, samples).

    FFmpeg is preferred because it normalizes sample formats and channel
    layouts. If FFmpeg is unavailable, SoundFile handles WAV/FLAC/OGG.
    """
    path = Path(path)
    if not path.is_file():
        raise AudioError("The audio file no longer exists.", "file_missing")

    channels = 1 if mono else 2
    ffmpeg = config.ffmpeg_path()
    if ffmpeg:
        cmd = [
            str(ffmpeg), "-nostdin", "-hide_banner", "-loglevel", "error",
            "-i", str(path), "-vn", "-map", "0:a:0",
        ]
        if start > 0:
            cmd += ["-ss", f"{start:.6f}"]
        if max_seconds is not None:
            cmd += ["-t", f"{max_seconds:.6f}"]
        cmd += [
            "-ac", str(channels), "-ar", str(int(sample_rate)),
            "-f", "f32le", "-acodec", "pcm_f32le", "pipe:1",
        ]
        proc = _run(cmd)
        if proc.returncode != 0:
            raise AudioError(
                "This audio file could not be decoded. It may be corrupted or "
                f"use an unsupported codec. {_ffmpeg_error(proc.stderr)}",
                "decode_failed",
            )
        raw = np.frombuffer(proc.stdout, dtype="<f4")
        if raw.size == 0:
            raise AudioError("The decoded audio is empty.", "empty_audio")
        frames = raw.size // channels
        raw = raw[: frames * channels].reshape(frames, channels).T
        audio = np.ascontiguousarray(raw, dtype=np.float32)
        if not np.all(np.isfinite(audio)):
            audio = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0)
        return audio, int(sample_rate)

    # SoundFile fallback
    try:
        data, file_sr = sf.read(str(path), dtype="float32", always_2d=True)
    except (sf.LibsndfileError, RuntimeError, ValueError) as exc:
        raise AudioError(
            "FFmpeg is required to decode this format. Run install.bat first.",
            "ffmpeg_missing",
        ) from exc
    audio = np.ascontiguousarray(data.T, dtype=np.float32)
    if start > 0:
        audio = audio[:, int(start * file_sr):]
    if max_seconds is not None:
        audio = audio[:, : int(max_seconds * file_sr)]
    if mono and audio.shape[0] > 1:
        audio = audio.mean(axis=0, keepdims=True)
    elif audio.shape[0] == 1 and channels == 2:
        audio = np.vstack([audio, audio])
    if file_sr != sample_rate and audio.shape[1] > 0:
        from scipy.signal import resample_poly
        gcd = math.gcd(int(file_sr), int(sample_rate))
        audio = resample_poly(
            audio, int(sample_rate) // gcd, int(file_sr) // gcd, axis=1
        ).astype(np.float32)
    if audio.shape[1] == 0:
        raise AudioError("The decoded audio is empty.", "empty_audio")
    return np.ascontiguousarray(audio, dtype=np.float32), int(sample_rate)


def decode_fast_mono(path: Path, sample_rate: int = 8000) -> np.ndarray:
    """Low-cost mono decode used for waveform peaks and silence analysis."""
    audio, _ = decode_audio(path, sample_rate=sample_rate, mono=True)
    return audio[0]


def peaks_from_audio(audio: np.ndarray, buckets: int = 1800) -> list[float]:
    if audio.ndim == 1:
        audio = audio[None, :]
    if audio.shape[1] == 0:
        return [0.0] * buckets
    if audio.shape[0] > 1:
        mono = np.max(np.abs(audio), axis=0)
    else:
        mono = np.abs(audio[0])
    buckets = max(64, min(6000, int(buckets)))
    edges = np.linspace(0, mono.size, buckets + 1).astype(np.int64)
    peaks: list[float] = []
    for i in range(buckets):
        chunk = mono[edges[i]:edges[i + 1]]
        peaks.append(round(float(chunk.max()) if chunk.size else 0.0, 5))
    maximum = max(peaks) if peaks else 0.0
    if maximum > 0:
        peaks = [round(min(1.0, p / maximum), 5) for p in peaks]
    return peaks


def waveform_for_file(path: Path, buckets: int = 1800) -> list[float]:
    try:
        mono = decode_fast_mono(path, 8000)
        return peaks_from_audio(mono, buckets)
    except AudioError:
        raise
    except Exception as exc:  # noqa: BLE001 - waveform is non-critical
        raise AudioError(f"Could not build a waveform: {exc}", "waveform_failed") from exc


def to_mono(audio: np.ndarray) -> np.ndarray:
    if audio.ndim == 1:
        return audio.astype(np.float32, copy=False)
    if audio.shape[0] == 1:
        return audio[0].astype(np.float32, copy=False)
    return audio.mean(axis=0).astype(np.float32)


def to_stereo(audio: np.ndarray) -> np.ndarray:
    if audio.ndim == 1:
        return np.vstack([audio, audio]).astype(np.float32)
    if audio.shape[0] == 1:
        return np.vstack([audio[0], audio[0]]).astype(np.float32)
    if audio.shape[0] == 2:
        return audio.astype(np.float32, copy=False)
    return np.vstack([audio.mean(axis=0), audio.mean(axis=0)]).astype(np.float32)


def duration_seconds(audio: np.ndarray, sample_rate: int) -> float:
    if audio.ndim == 1:
        samples = audio.shape[0]
    else:
        samples = audio.shape[1]
    return round(samples / float(sample_rate), 3) if sample_rate else 0.0


def check_duration(duration: float | None, max_minutes: int) -> None:
    if duration and duration > max_minutes * 60 + 1:
        raise AudioError(
            f"This file is {duration / 60:.1f} minutes long. The current limit is "
            f"{max_minutes} minutes. You can raise the limit in Settings.",
            "too_long",
        )


def safe_float(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
        return number if math.isfinite(number) else default
    except (TypeError, ValueError):
        return default
