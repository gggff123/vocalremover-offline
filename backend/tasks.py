"""Job tasks that turn HTTP requests into real local audio processing."""
from __future__ import annotations

import time
import uuid
from pathlib import Path
from typing import Any, Iterable

import numpy as np

import config
from backend import (
    audio_effects, audio_export, db, joiner, key_detector, bpm_detector, mixer,
    model_manager, recorder, separation, tempo, pitch,
)
from backend.audio_loader import (
    AudioError, decode_audio, duration_seconds, peaks_from_audio, probe_audio,
    to_mono, to_stereo,
)
from backend.cutter import cut_audio
from backend.errors import AppError, NotFoundError, ValidationError


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def require_file(file_id: str) -> dict[str, Any]:
    if not file_id or not isinstance(file_id, str):
        raise ValidationError("A file id is required.", "missing_file")
    entry = db.get_file(file_id)
    if not entry:
        raise NotFoundError("The selected audio file was not found. Upload it again.")
    path = Path(entry["path"])
    if not path.is_file():
        raise NotFoundError("The audio file is missing from disk. Upload it again.")
    return entry


def _max_duration() -> int:
    return int(config.load_settings().get("max_duration_min", 30))


def decode_entry(entry: dict[str, Any], ctx: Any | None = None,
                 mono: bool = False, sample_rate: int = 44100) -> tuple[np.ndarray, int]:
    duration = entry.get("duration")
    if not duration:
        try:
            duration = probe_audio(Path(entry["path"])).get("duration")
        except AudioError:
            duration = None
    if duration and float(duration) > _max_duration() * 60 + 1:
        raise AppError(
            f"This track is {float(duration)/60:.1f} minutes long, but the current "
            f"limit is {_max_duration()} minutes. Raise it in Settings if needed.",
            "too_long",
        )
    if ctx:
        ctx.update(3, "Decoding", "Decoding audio to 44.1 kHz float PCM")
    audio, sr = decode_audio(Path(entry["path"]), sample_rate=sample_rate, mono=mono)
    if audio.size == 0:
        raise AppError("The audio file is empty.", "empty_audio")
    return audio, sr


def source_label(entry: dict[str, Any]) -> str:
    return audio_export.sanitize_filename(Path(entry["original_name"]).stem, "track")


def _requested_formats(value: Any) -> list[str]:
    allowed = ["wav", "mp3", "flac"]
    if value is None:
        return ["wav", "mp3"]
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list) or not value:
        raise ValidationError("Choose at least one export format.", "bad_format")
    result: list[str] = []
    for item in value:
        fmt = str(item).lower().lstrip(".")
        if fmt not in allowed:
            raise ValidationError(f"Unsupported export format: {fmt}", "bad_format")
        if fmt not in result:
            result.append(fmt)
    if "wav" not in result:
        result.insert(0, "wav")
    return result


def export_audio_variants(
    audio: np.ndarray,
    sample_rate: int,
    label: str,
    stem: str,
    formats: Iterable[str],
    job_id: str | None,
    meta: dict[str, Any] | None = None,
    peaks: list[float] | None = None,
) -> list[dict[str, Any]]:
    settings = config.load_settings()
    audio = np.ascontiguousarray(audio, dtype=np.float32)
    if audio.ndim == 1:
        audio = to_stereo(audio)
    elif audio.shape[0] > 2:
        audio = to_stereo(audio)
    if peaks is None:
        peaks = peaks_from_audio(audio)
    public: list[dict[str, Any]] = []
    for fmt in formats:
        safe_stem = audio_export.sanitize_filename(stem, "audio")
        path = audio_export.unique_path(config.OUTPUT_DIR, safe_stem, fmt)
        audio_export.encode_audio(path, audio, sample_rate, fmt,
                                  settings.get("mp3_bitrate", "320k"))
        entry = db.add_file(
            file_id=uuid.uuid4().hex, path=path,
            original_name=f"{label}.{fmt}", ext=fmt,
            mime=config.AUDIO_MIME_TYPES.get("." + fmt),
            size=path.stat().st_size,
            duration=duration_seconds(audio, sample_rate),
            sample_rate=sample_rate, channels=audio.shape[0],
            kind="output", peaks=peaks,
            meta={"role": stem, "format": fmt, **(meta or {})},
            job_id=job_id,
        )
        public.append(audio_export.public_file(entry))
    return public


def _history(kind: str, label: str, input_file_id: str | None,
             files: list[dict[str, Any]], detail: str = "") -> None:
    db.add_history(kind, label, input_file_id,
                   [f["id"] for f in files if f.get("id")], "completed", detail)


def _zip_from_files(label: str, files: list[dict[str, Any]],
                    job_id: str | None) -> dict[str, Any] | None:
    wav_entries: list[tuple[str, Path]] = []
    for file in files:
        if file.get("ext") != "wav":
            continue
        entry = db.get_file(file["id"])
        if entry:
            stem = (entry.get("meta") or {}).get("role") or Path(file["name"]).stem
            wav_entries.append((f"{label} - {stem}", Path(entry["path"])))
    if not wav_entries:
        return None
    zip_entry = audio_export.create_zip(wav_entries, label, job_id)
    return zip_entry


# ---------------------------------------------------------------------------
# Vocal remover + stems
# ---------------------------------------------------------------------------

def vocal_remove_task(file_id: str, model_id: str | None, formats: Any):
    formats_list = _requested_formats(formats)

    def task(ctx: Any) -> dict[str, Any]:
        started = time.monotonic()
        entry = require_file(file_id)
        label = source_label(entry)
        ctx.update(1, "Preparing", "Reading the original file")
        audio, sample_rate = decode_entry(entry, ctx)
        try:
            stems, sources, used_model, stereo = separation.separate(
                audio, sample_rate, model_id, ctx, start_progress=6, end_progress=87
            )
            if "vocals" not in sources:
                raise AppError("The selected model does not expose a vocals stem.",
                               "model_incompatible")
            vocals = stems[sources.index("vocals")]
            instrumental = stereo - vocals
            peak = max(float(np.max(np.abs(vocals))), float(np.max(np.abs(instrumental))))
            if peak > 0.999:
                scale = 0.999 / peak
                vocals = vocals * scale
                instrumental = instrumental * scale
            ctx.update(89, "Exporting", "Writing vocals and instrumental")
            meta = {
                "model": used_model,
                "source_file_id": file_id,
                "role": "vocals",
            }
            vocal_files = export_audio_variants(
                vocals, sample_rate, f"{label} - Vocals", "vocals", formats_list,
                ctx.job_id, {**meta, "role": "vocals"},
                peaks_from_audio(vocals),
            )
            ctx.update(93, "Exporting", "Writing the instrumental")
            inst_files = export_audio_variants(
                instrumental, sample_rate, f"{label} - Instrumental", "instrumental",
                formats_list, ctx.job_id, {**meta, "role": "instrumental"},
                peaks_from_audio(instrumental),
            )
            ctx.update(96, "Packaging", "Creating the ZIP archive")
            all_files = vocal_files + inst_files
            archive = _zip_from_files(label, all_files, ctx.job_id)
            if archive:
                all_files.append(archive)
            elapsed = round(time.monotonic() - started, 1)
            _history("vocal_remove", f"{label} — vocal removal", file_id, all_files,
                     f"Model: {used_model}; {elapsed}s")
            ctx.update(99, "Finished", "Vocals and instrumental are ready")
            return {
                "files": all_files,
                "roles": {"vocals": vocal_files, "instrumental": inst_files},
                "zip": archive,
                "model": used_model,
                "duration": duration_seconds(stereo, sample_rate),
                "elapsed_seconds": elapsed,
            }
        finally:
            model_manager.unload_model()

    return task


def stem_split_task(file_id: str, model_id: str | None, formats: Any):
    formats_list = _requested_formats(formats)

    def task(ctx: Any) -> dict[str, Any]:
        started = time.monotonic()
        entry = require_file(file_id)
        label = source_label(entry)
        audio, sample_rate = decode_entry(entry, ctx)
        try:
            stems, sources, used_model, stereo = separation.separate(
                audio, sample_rate, model_id, ctx, start_progress=6, end_progress=85
            )
            public_all: list[dict[str, Any]] = []
            roles: dict[str, list[dict[str, Any]]] = {}
            for index, name in enumerate(sources):
                pct = 86 + (10 * index / max(1, len(sources)))
                ctx.update(pct, "Exporting", f"Exporting {name}")
                files = export_audio_variants(
                    stems[index], sample_rate, f"{label} - {name.title()}", name,
                    formats_list, ctx.job_id,
                    {"model": used_model, "source_file_id": file_id, "role": name},
                    peaks_from_audio(stems[index]),
                )
                roles[name] = files
                public_all.extend(files)
            ctx.update(96, "Packaging", "Creating the stems ZIP archive")
            archive = _zip_from_files(label, public_all, ctx.job_id)
            if archive:
                public_all.append(archive)
            elapsed = round(time.monotonic() - started, 1)
            _history("stem_split", f"{label} — stems", file_id, public_all,
                     f"Model: {used_model}; stems: {', '.join(sources)}")
            return {
                "files": public_all,
                "roles": roles,
                "stems": sources,
                "zip": archive,
                "model": used_model,
                "duration": duration_seconds(stereo, sample_rate),
                "elapsed_seconds": elapsed,
            }
        finally:
            model_manager.unload_model()

    return task


# ---------------------------------------------------------------------------
# Pitch / speed / effects / conversion
# ---------------------------------------------------------------------------

def pitch_task(file_id: str, semitones: Any, formats: Any):
    formats_list = _requested_formats(formats)
    try:
        semitones = float(semitones)
    except (TypeError, ValueError) as exc:
        raise ValidationError("Semitones must be a number.", "bad_pitch") from exc
    if semitones < -12 or semitones > 12:
        raise ValidationError("Pitch shift must be between -12 and +12 semitones.",
                              "bad_pitch")

    def task(ctx: Any) -> dict[str, Any]:
        entry = require_file(file_id)
        label = source_label(entry)
        audio, sample_rate = decode_entry(entry, ctx)
        ctx.update(10, "Processing", f"Pitch shifting {semitones:+.2f} semitones")
        output = pitch.shift_pitch(audio, sample_rate, semitones)
        ctx.update(85, "Exporting", "Exporting shifted audio")
        files = export_audio_variants(
            output, sample_rate, f"{label} - Pitch {semitones:+g}st", "pitch",
            formats_list, ctx.job_id,
            {"semitones": semitones, "source_file_id": file_id},
        )
        _history("pitch", f"{label} — pitch {semitones:+g} semitones", file_id, files)
        return {
            "files": files,
            "semitones": semitones,
            "duration": duration_seconds(output, sample_rate),
            "sample_rate": sample_rate,
        }

    return task


def speed_task(file_id: str, rate: Any, preserve_pitch: bool, formats: Any):
    formats_list = _requested_formats(formats)
    try:
        rate = float(rate)
    except (TypeError, ValueError) as exc:
        raise ValidationError("Speed must be a number.", "bad_speed") from exc
    if rate < 0.5 or rate > 2.0:
        raise ValidationError("Speed must be between 0.5x and 2.0x.", "bad_speed")

    def task(ctx: Any) -> dict[str, Any]:
        entry = require_file(file_id)
        label = source_label(entry)
        audio, sample_rate = decode_entry(entry, ctx)
        mode = "time stretch (pitch preserved)" if preserve_pitch else "resample (pitch follows speed)"
        ctx.update(10, "Processing", f"Speed {rate:g}x — {mode}")
        output = tempo.change_speed(audio, sample_rate, rate, bool(preserve_pitch))
        ctx.update(85, "Exporting", "Exporting speed-changed audio")
        files = export_audio_variants(
            output, sample_rate, f"{label} - Speed {rate:g}x", "speed",
            formats_list, ctx.job_id,
            {"rate": rate, "preserve_pitch": bool(preserve_pitch),
             "source_file_id": file_id},
        )
        _history("speed", f"{label} — speed {rate:g}x", file_id, files)
        return {
            "files": files,
            "rate": rate,
            "preserve_pitch": bool(preserve_pitch),
            "duration": duration_seconds(output, sample_rate),
        }

    return task


def effect_task(file_id: str, effect: str | None, params: dict | None,
                effects: list | None, formats: Any):
    formats_list = _requested_formats(formats)
    chain = effects
    if chain is None:
        if not effect:
            raise ValidationError("Choose an effect.", "missing_effect")
        chain = [{"type": effect, "params": params or {}}]

    def task(ctx: Any) -> dict[str, Any]:
        entry = require_file(file_id)
        label = source_label(entry)
        audio, sample_rate = decode_entry(entry, ctx)
        ctx.update(10, "Processing", "Applying audio effects")
        output, details = audio_effects.apply_chain(audio, sample_rate, chain)
        ctx.update(85, "Exporting", "Exporting processed audio")
        names = ", ".join(str(item.get("type")) for item in chain)
        files = export_audio_variants(
            output, sample_rate, f"{label} - {names}", "effects", formats_list,
            ctx.job_id, {"effects": chain, "source_file_id": file_id},
        )
        _history("effects", f"{label} — {names}", file_id, files)
        return {
            "files": files,
            "details": details,
            "duration": duration_seconds(output, sample_rate),
        }

    return task


def convert_task(file_id: str, fmt: str):
    fmt = (fmt or "wav").lower().lstrip(".")
    if fmt not in {"wav", "mp3", "flac"}:
        raise ValidationError("Format must be WAV, MP3 or FLAC.", "bad_format")

    def task(ctx: Any) -> dict[str, Any]:
        entry = require_file(file_id)
        label = source_label(entry)
        audio, sample_rate = decode_entry(entry, ctx)
        ctx.update(70, "Exporting", f"Encoding {fmt.upper()}")
        files = export_audio_variants(
            audio, sample_rate, f"{label} - Converted", "converted", [fmt],
            ctx.job_id, {"source_file_id": file_id},
        )
        _history("convert", f"{label} — {fmt.upper()}", file_id, files)
        return {"files": files, "format": fmt,
                "duration": duration_seconds(audio, sample_rate)}

    return task


# ---------------------------------------------------------------------------
# Analysis, cutter, joiner
# ---------------------------------------------------------------------------

def analyze_task(file_id: str):
    def task(ctx: Any) -> dict[str, Any]:
        entry = require_file(file_id)
        ctx.update(4, "Decoding", "Decoding audio for analysis")
        audio, sample_rate = decode_entry(entry, ctx, mono=True, sample_rate=22050)
        duration = duration_seconds(audio, sample_rate)
        ctx.update(20, "Analyzing", "Estimating musical key")
        try:
            key = key_detector.detect_key(audio, sample_rate)
        except AudioError as exc:
            key = {"error": exc.message, "code": exc.code}
        ctx.update(55, "Analyzing", "Tracking tempo and beats")
        try:
            rhythm = bpm_detector.detect_bpm(audio, sample_rate)
        except AudioError as exc:
            rhythm = {"error": exc.message, "code": exc.code}
        if key.get("error") and rhythm.get("error"):
            raise AppError(
                "Analysis failed: " + key["error"], "analysis_failed",
            )
        ctx.update(95, "Finishing", "Preparing analysis results")
        result = {
            "file_id": file_id,
            "duration": duration,
            "analysis_sample_rate": sample_rate,
            "original_sample_rate": entry.get("sample_rate"),
            "channels": entry.get("channels"),
            "key": key,
            "rhythm": rhythm,
            "bpm": rhythm.get("bpm"),
            "beat_count": rhythm.get("beat_count", 0),
            "estimated": True,
            "notice": "Key and BPM are algorithmic estimates and can be wrong, "
                      "especially for non-western music, rubato passages and sparse mixes.",
        }
        _history("analyze",
                 f"{source_label(entry)} — key & BPM", file_id, [],
                 f"{key.get('label', 'n/a')}, {rhythm.get('bpm', 'n/a')} BPM")
        return result

    return task


def cut_task(file_id: str, start: Any, end: Any, fade_ms: Any, formats: Any):
    formats_list = _requested_formats(formats)

    def task(ctx: Any) -> dict[str, Any]:
        entry = require_file(file_id)
        label = source_label(entry)
        audio, sample_rate = decode_entry(entry, ctx)
        ctx.update(40, "Cutting", "Cutting the selected range")
        result = cut_audio(audio, sample_rate, start, end, fade_ms)
        ctx.update(80, "Exporting", "Exporting the cut audio")
        name = f"{label} - Cut {result['start']:.2f}-{result['end']:.2f}"
        files = export_audio_variants(
            result["audio"], sample_rate, name, "cut", formats_list, ctx.job_id,
            {"start": result["start"], "end": result["end"],
             "source_file_id": file_id},
        )
        _history("cut", f"{label} — cut", file_id, files,
                 f"{result['start']:.2f}s – {result['end']:.2f}s")
        return {**result, "files": files, "audio": None}

    return task


def join_task(file_ids: list[str], gaps: list[float] | None,
              crossfade: float, formats: Any):
    formats_list = _requested_formats(formats)
    if not isinstance(file_ids, list) or len(file_ids) < 2:
        raise ValidationError("Select at least two files to join.", "bad_join")
    if len(file_ids) > int(config.load_settings().get("max_join_files", 30)):
        raise ValidationError("Too many files selected for one join.", "bad_join")

    def task(ctx: Any) -> dict[str, Any]:
        entries = [require_file(fid) for fid in file_ids]
        segments: list[np.ndarray] = []
        for index, entry in enumerate(entries):
            pct = 4 + 70 * (index / max(1, len(entries)))
            ctx.update(pct, "Decoding", f"Decoding file {index + 1} of {len(entries)}")
            audio, sample_rate = decode_entry(entry)
            if sample_rate != 44100:
                import librosa
                audio = librosa.resample(audio, orig_sr=sample_rate, target_sr=44100)
            segments.append(to_stereo(audio))
        ctx.update(78, "Joining", "Joining files")
        output = joiner.join_audio(segments, 44100, gaps, crossfade)
        ctx.update(85, "Exporting", "Exporting the joined file")
        label = " + ".join(source_label(e) for e in entries)[:70]
        files = export_audio_variants(
            output, 44100, f"{label} - Joined", "joined", formats_list, ctx.job_id,
            {"source_file_ids": file_ids, "crossfade": crossfade},
        )
        _history("join", f"Joined {len(entries)} files", None, files)
        return {
            "files": files,
            "duration": duration_seconds(output, 44100),
            "source_count": len(entries),
            "total_input_duration": sum(float(e.get("duration") or 0) for e in entries),
        }

    return task


# ---------------------------------------------------------------------------
# Karaoke + studio mix
# ---------------------------------------------------------------------------

def karaoke_task(instrumental_id: str, vocal_id: str, voice_gain_db: Any,
                 instrumental_gain_db: Any, offset_ms: Any, formats: Any):
    formats_list = _requested_formats(formats)
    try:
        voice_gain_db = float(voice_gain_db)
        instrumental_gain_db = float(instrumental_gain_db)
        offset_ms = float(offset_ms)
    except (TypeError, ValueError) as exc:
        raise ValidationError("Mix levels and offset must be numbers.", "bad_mix") from exc

    def task(ctx: Any) -> dict[str, Any]:
        inst = require_file(instrumental_id)
        voc = require_file(vocal_id)
        label = source_label(inst)
        ctx.update(10, "Mixing", "Mixing the vocal with the instrumental")
        output = recorder.mix_voice_with_backing(
            Path(inst["path"]), Path(voc["path"]),
            instrumental_gain_db, voice_gain_db, offset_ms,
        )
        ctx.update(80, "Exporting", "Exporting the karaoke mix")
        mixed_files = export_audio_variants(
            output, 44100, f"{label} - Karaoke Mix", "karaoke_mix", formats_list,
            ctx.job_id, {"instrumental_file_id": instrumental_id,
                         "vocal_file_id": vocal_id,
                         "voice_gain_db": voice_gain_db,
                         "instrumental_gain_db": instrumental_gain_db,
                         "offset_ms": offset_ms},
        )
        vocal_files = export_audio_variants(
            _decode_for_export(voc), 44100, f"{label} - Karaoke Vocal", "karaoke_vocal",
            formats_list, ctx.job_id, {"source_file_id": vocal_id},
        )
        files = mixed_files + vocal_files
        _history("karaoke", f"{label} — karaoke mix", instrumental_id, files)
        return {
            "files": files,
            "roles": {"mixed": mixed_files, "vocals": vocal_files},
            "duration": duration_seconds(output, 44100),
        }

    return task


def _decode_for_export(entry: dict[str, Any]) -> np.ndarray:
    audio, sample_rate = decode_audio(Path(entry["path"]), 44100, mono=False)
    if sample_rate != 44100:
        import librosa
        audio = librosa.resample(audio, orig_sr=sample_rate, target_sr=44100)
    return to_stereo(audio)


def studio_mix_task(tracks: list[dict], duration: Any, formats: Any):
    formats_list = _requested_formats(formats)
    if not isinstance(tracks, list) or not tracks:
        raise ValidationError("The studio project has no tracks.", "empty_mix")
    if len(tracks) > 24:
        raise ValidationError("A project can contain at most 24 tracks.", "too_many_tracks")

    resolved: list[dict[str, Any]] = []
    clip_count = 0
    for track in tracks:
        if not isinstance(track, dict):
            raise ValidationError("Invalid track data.", "bad_mix")
        clips = []
        for clip in track.get("clips") or []:
            if not isinstance(clip, dict):
                raise ValidationError("Invalid clip data.", "bad_mix")
            entry = require_file(str(clip.get("file_id", "")))
            clip_count += 1
            if clip_count > 300:
                raise ValidationError("A project can contain at most 300 clips.",
                                      "too_many_clips")
            clips.append({
                "path": Path(entry["path"]),
                "start": clip.get("start", 0),
                "offset": clip.get("offset", 0),
                "duration": clip.get("duration", entry.get("duration") or 0),
                "gain": clip.get("gain", 1.0),
                "fade_in": clip.get("fade_in", 0),
                "fade_out": clip.get("fade_out", 0),
            })
        resolved.append({
            "gain": track.get("gain", 1.0),
            "mute": bool(track.get("mute")),
            "solo": bool(track.get("solo")),
            "clips": clips,
        })

    def task(ctx: Any) -> dict[str, Any]:
        ctx.update(10, "Mixing", f"Rendering {len(resolved)} tracks offline")
        output = mixer.mix_tracks(
            resolved, 44100,
            float(duration) if duration not in (None, "") else None,
        )
        ctx.update(82, "Exporting", "Encoding the mix")
        files = export_audio_variants(
            output, 44100, "Studio Mix", "studio_mix", formats_list,
            ctx.job_id, {"track_count": len(resolved), "clip_count": clip_count},
        )
        _history("studio", "Studio mix", None, files,
                 f"{len(resolved)} tracks, {clip_count} clips")
        return {
            "files": files,
            "duration": duration_seconds(output, 44100),
            "track_count": len(resolved),
            "clip_count": clip_count,
        }

    return task
