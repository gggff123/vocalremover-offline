"""Audio encoding, output registration and archive creation."""
from __future__ import annotations

import io
import re
import shutil
import subprocess
import uuid
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

import numpy as np
import soundfile as sf

import config
from backend import db
from backend.audio_loader import AudioError, peaks_from_audio


def _ffmpeg() -> Path:
    path = config.ffmpeg_path()
    if not path:
        raise AudioError(
            "FFmpeg was not found, so this format cannot be exported. "
            "Run install.bat or add ffmpeg.exe to the bin folder.",
            "ffmpeg_missing",
        )
    return path


def sanitize_filename(name: str, fallback: str = "audio") -> str:
    stem = Path(name).stem if name else fallback
    stem = re.sub(r"[^\w\s.\-()]+", "_", stem, flags=re.UNICODE)
    stem = re.sub(r"\s+", " ", stem).strip(" ._")
    return (stem or fallback)[:70]


def unique_path(directory: Path, stem: str, extension: str) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    token = uuid.uuid4().hex[:8]
    safe = sanitize_filename(stem)
    return directory / f"{safe}_{stamp}_{token}.{extension.lstrip('.')}"


def peak_limit(audio: np.ndarray, ceiling: float = 0.999) -> np.ndarray:
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > ceiling:
        audio = audio * (ceiling / peak)
    return np.ascontiguousarray(audio, dtype=np.float32)


def write_wav(path: Path, audio: np.ndarray, sample_rate: int,
              subtype: str = "PCM_24") -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = np.ascontiguousarray(audio.T if audio.ndim > 1 else audio, dtype=np.float32)
    if data.ndim == 1:
        data = data[:, None]
    if data.shape[0] == 0:
        raise AudioError("There is no audio to export.", "empty_audio")
    tmp = path.with_suffix(path.suffix + ".tmp.wav")
    try:
        sf.write(str(tmp), data, int(sample_rate), subtype=subtype, format="WAV")
        tmp.replace(path)
    except (sf.LibsndfileError, RuntimeError, ValueError) as exc:
        tmp.unlink(missing_ok=True)
        raise AudioError(f"Could not write the audio file: {exc}", "export_failed") from exc


def write_flac(path: Path, audio: np.ndarray, sample_rate: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = np.ascontiguousarray(audio.T if audio.ndim > 1 else audio, dtype=np.float32)
    if data.ndim == 1:
        data = data[:, None]
    try:
        sf.write(str(path), data, int(sample_rate), subtype="PCM_24", format="FLAC")
    except (sf.LibsndfileError, RuntimeError, ValueError) as exc:
        raise AudioError(f"Could not write the FLAC file: {exc}", "export_failed") from exc


def encode_audio(path: Path, audio: np.ndarray, sample_rate: int, fmt: str,
                 bitrate: str = "320k") -> Path:
    fmt = fmt.lower().lstrip(".")
    path = Path(path)
    if fmt == "wav":
        write_wav(path, audio, sample_rate)
    elif fmt == "flac":
        write_flac(path, audio, sample_rate)
    elif fmt == "mp3":
        _write_mp3(path, audio, sample_rate, bitrate)
    elif fmt == "ogg":
        _write_ogg(path, audio, sample_rate)
    else:
        raise AudioError(f"Unsupported export format: {fmt}", "bad_format")
    return path


def _encoded_temp_wav(audio: np.ndarray, sample_rate: int) -> Path:
    temp = unique_path(config.WORK_DIR, "encode", "wav")
    write_wav(temp, audio, sample_rate, subtype="PCM_24")
    return temp


def _write_mp3(path: Path, audio: np.ndarray, sample_rate: int, bitrate: str) -> None:
    ffmpeg = _ffmpeg()
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = _encoded_temp_wav(audio, sample_rate)
    try:
        cmd = [
            str(ffmpeg), "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(temp), "-vn", "-codec:a", "libmp3lame",
            "-b:a", bitrate, "-ar", str(int(sample_rate)), str(path),
        ]
        proc = subprocess.run(
            cmd, capture_output=True, timeout=600,
            creationflags=config.subprocess_flags(),
        )
        if proc.returncode != 0 or not path.exists() or path.stat().st_size == 0:
            raise AudioError(
                "MP3 encoding failed. " + proc.stderr.decode("utf-8", "replace")[-300:],
                "encode_failed",
            )
    finally:
        temp.unlink(missing_ok=True)


def _write_ogg(path: Path, audio: np.ndarray, sample_rate: int) -> None:
    ffmpeg = _ffmpeg()
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = _encoded_temp_wav(audio, sample_rate)
    try:
        cmd = [
            str(ffmpeg), "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(temp), "-vn", "-codec:a", "libvorbis", "-qscale:a", "6",
            str(path),
        ]
        proc = subprocess.run(
            cmd, capture_output=True, timeout=600,
            creationflags=config.subprocess_flags(),
        )
        if proc.returncode != 0 or not path.exists() or path.stat().st_size == 0:
            raise AudioError("OGG encoding failed.", "encode_failed")
    finally:
        temp.unlink(missing_ok=True)


def register_output(
    path: Path,
    label: str,
    original_name: str | None = None,
    job_id: str | None = None,
    meta: dict[str, Any] | None = None,
    peaks: list[float] | None = None,
) -> dict[str, Any]:
    """Store a generated file in the library with the given friendly label."""
    path = Path(path)
    if not path.is_file() or path.stat().st_size == 0:
        raise AudioError("The generated audio file is missing or empty.", "export_failed")
    file_id = uuid.uuid4().hex
    info = _safe_info(path)
    ext = path.suffix.lower().lstrip(".")
    display = original_name or f"{sanitize_filename(label)}.{ext}"
    if peaks is None:
        try:
            from backend.audio_loader import waveform_for_file
            peaks = waveform_for_file(path, 1600)
        except Exception:  # noqa: BLE001 - peaks are decorative
            peaks = []
    entry = db.add_file(
        file_id=file_id, path=path, original_name=display, ext=ext,
        mime=config.AUDIO_MIME_TYPES.get("." + ext),
        size=path.stat().st_size, duration=info.get("duration"),
        sample_rate=info.get("sample_rate"), channels=info.get("channels"),
        kind="output", peaks=peaks, meta={"label": label, **(meta or {})},
        job_id=job_id,
    )
    return public_file(entry)


def _safe_info(path: Path) -> dict[str, Any]:
    try:
        info = sf.info(str(path))
        return {
            "duration": round(float(info.duration), 3),
            "sample_rate": int(info.samplerate),
            "channels": int(info.channels),
        }
    except (sf.LibsndfileError, RuntimeError, ValueError):
        return {}


def file_url(entry: dict[str, Any], download: bool = False) -> str:
    url = f"/api/download/{entry['id']}" if download else f"/api/media/{entry['id']}"
    return url


def public_file(entry: dict[str, Any] | None) -> dict[str, Any]:
    if not entry:
        return {}
    result = {
        "id": entry["id"],
        "name": entry["original_name"],
        "ext": entry["ext"],
        "mime": entry.get("mime") or "application/octet-stream",
        "size": entry.get("size"),
        "duration": entry.get("duration"),
        "sample_rate": entry.get("sample_rate"),
        "channels": entry.get("channels"),
        "kind": entry.get("kind"),
        "peaks": entry.get("peaks") or [],
        "created_at": entry.get("created_at"),
        "meta": entry.get("meta") or {},
        "job_id": entry.get("job_id"),
        "media_url": file_url(entry),
        "download_url": file_url(entry, download=True),
    }
    return result


def create_zip(entries: Iterable[tuple[str, Path]], label: str,
               job_id: str | None = None) -> dict[str, Any]:
    final = unique_path(config.OUTPUT_DIR, label, "zip")
    tmp = final.with_suffix(".zip.part")
    used: set[str] = set()
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for arcname, path in entries:
            path = Path(path)
            if not path.is_file():
                continue
            name = sanitize_filename(arcname)
            base_name = name
            counter = 2
            while name in used:
                name = f"{base_name}_{counter}"
                counter += 1
            used.add(name)
            archive.write(path, arcname=f"{name}{path.suffix.lower()}")
    tmp.replace(final)
    entry = db.add_file(
        file_id=uuid.uuid4().hex, path=final, original_name=f"{sanitize_filename(label)}.zip",
        ext="zip", mime="application/zip", size=final.stat().st_size,
        kind="archive", peaks=[], meta={"label": label}, job_id=job_id,
    )
    return public_file(entry)


def convert_file(source: Path, fmt: str, bitrate: str = "320k") -> Path:
    """Decode any supported file and encode it to another format."""
    from backend.audio_loader import decode_audio
    audio, sr = decode_audio(source, 44100, mono=False)
    out = unique_path(config.WORK_DIR, source.stem + "_converted", fmt)
    return encode_audio(out, audio, sr, fmt, bitrate)


def copy_to_output(path: Path, label: str) -> Path:
    dst = unique_path(config.OUTPUT_DIR, label, path.suffix.lstrip("."))
    shutil.copy2(path, dst)
    return dst
