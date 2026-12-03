"""VocalRemover Offline — local Flask application."""
from __future__ import annotations

import atexit
import logging
import os
import platform
import re
import shutil
import sys
import time
import uuid
import webbrowser
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from flask import Flask, jsonify, request, send_file, send_from_directory
from werkzeug.exceptions import HTTPException

import config
from backend import audio_export, db, job_manager, model_manager, recorder, tasks
from backend.audio_loader import (
    AudioError, check_duration, decode_audio, peaks_from_audio, probe_audio,
    waveform_for_file,
)
from backend.errors import AppError, ConflictError, NotFoundError, PayloadTooLarge, ValidationError

START_TIME = time.time()
FILE_ID_RE = re.compile(r"^[a-f0-9]{32}$")
JOB_ID_RE = re.compile(r"^job_[a-f0-9]{32}$")
MODEL_ID_RE = re.compile(r"^[a-zA-Z0-9_\-]{2,60}$")

FRONTEND_DIR = config.FRONTEND_DIR
ALLOWED_HOSTS = {"127.0.0.1", "localhost", "::1"}

app = Flask(
    __name__,
    static_folder=str(FRONTEND_DIR),
    static_url_path="",
)
app.config.update(
    MAX_CONTENT_LENGTH=4096 * 1024 * 1024,
    JSON_SORT_KEYS=False,
    SEND_FILE_MAX_AGE_DEFAULT=0,
)
logger = logging.getLogger("vocalremover")


# ---------------------------------------------------------------------------
# Startup
# ---------------------------------------------------------------------------

def startup() -> None:
    config.ensure_dirs()
    db.init_db()
    stale = db.fail_stale_jobs()
    if stale:
        logger.warning("Marked %s interrupted job(s) as failed.", stale)
    model_manager.ensure_prepared()
    model_manager.set_model_threads()
    settings = config.load_settings()
    if settings.get("auto_cleanup"):
        removed = db.cleanup_work_files(int(settings.get("keep_temp_hours", 24)))
        if removed:
            logger.info("Removed %s stale temporary file(s).", removed)


# ---------------------------------------------------------------------------
# Request guards and error handling
# ---------------------------------------------------------------------------

@app.before_request
def local_only():
    host = (request.host or "").split(":")[0].strip("[]").lower()
    if host and host not in ALLOWED_HOSTS:
        return _error("This application only accepts local connections.", "forbidden", 403)
    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        origin = request.headers.get("Origin")
        if origin:
            parsed = urlparse(origin)
            origin_host = (parsed.hostname or "").lower()
            if origin_host not in ALLOWED_HOSTS:
                return _error("Cross-origin requests are not allowed.", "forbidden", 403)


@app.after_request
def security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; "
        "font-src 'self' data:; worker-src 'self' blob:; object-src 'none'; "
        "base-uri 'none'; frame-ancestors 'none'",
    )
    if request.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


def _error(message: str, code: str = "error", status: int = 400):
    return jsonify({"error": {"code": code, "message": message}}), status


@app.errorhandler(AppError)
def handle_app_error(error: AppError):
    return _error(error.message, error.code, error.status_code)


@app.errorhandler(AudioError)
def handle_audio_error(error: AudioError):
    return _error(error.message, error.code, 400)


@app.errorhandler(NotFoundError)
def handle_not_found(error: NotFoundError):
    return _error(error.message, "not_found", 404)


@app.errorhandler(413)
def handle_too_large(error):
    limit = config.load_settings().get("max_upload_mb", 500)
    return _error(
        f"The upload is larger than the {limit} MB limit. You can raise the limit in Settings.",
        "file_too_large", 413,
    )


@app.errorhandler(HTTPException)
def handle_http_error(error: HTTPException):
    if request.path.startswith("/api/"):
        return _error(error.description or "Request failed.", "http_error", error.code or 500)
    return error


@app.errorhandler(Exception)
def handle_unexpected(error):
    logger.exception("Unhandled request error")
    if request.path.startswith("/api/"):
        return _error(
            "An unexpected server error occurred. Check logs/app.log for details.",
            "server_error", 500,
        )
    return "Internal Server Error", 500


# ---------------------------------------------------------------------------
# Serialisation helpers
# ---------------------------------------------------------------------------

def job_public(job: dict | None) -> dict:
    if not job:
        return {}
    result = job.get("result") or {}
    if isinstance(result, dict):
        result = {k: v for k, v in result.items() if k != "trace"}
    return {
        "id": job["id"],
        "kind": job["kind"],
        "status": job["status"],
        "progress": round(float(job.get("progress") or 0), 1),
        "stage": job.get("stage") or "",
        "message": job.get("message") or "",
        "error": job.get("error"),
        "created_at": job.get("created_at"),
        "started_at": job.get("started_at"),
        "finished_at": job.get("finished_at"),
        "result": result,
        "input_file_id": job.get("input_file_id"),
        "params": job.get("params") or {},
        "cancel_requested": bool(job.get("cancel_requested")),
    }


def _valid_file_id(file_id: str) -> str:
    if not isinstance(file_id, str) or not FILE_ID_RE.match(file_id):
        raise NotFoundError("Invalid file id.")
    return file_id


def _entry_or_404(file_id: str) -> dict:
    _valid_file_id(file_id)
    entry = db.get_file(file_id)
    if not entry:
        raise NotFoundError("File not found.")
    path = Path(entry["path"])
    if not path.is_file():
        raise NotFoundError("The file is no longer available on disk.")
    allowed = (config.UPLOAD_DIR, config.OUTPUT_DIR, config.WORK_DIR)
    try:
        resolved = path.resolve()
        if not any(_is_within(resolved, root) for root in allowed):
            raise NotFoundError("File not found.")
    except OSError as exc:
        raise NotFoundError("File not found.") from exc
    return entry


def _is_within(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except (ValueError, OSError):
        return False


def _json_body() -> dict:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ValidationError("A JSON object is required.", "invalid_json")
    return data


def _job_response(job: dict | None, status: int = 202):
    return jsonify({"job": job_public(job)}), status


def _start(kind: str, input_file_id: str | None, params: dict, task):
    job = job_manager.submit(kind, input_file_id, params, task)
    return _job_response(job)


# ---------------------------------------------------------------------------
# Health / settings
# ---------------------------------------------------------------------------

@app.get("/api/health")
def api_health():
    ffmpeg = config.ffmpeg_path()
    ffprobe = config.ffprobe_path()
    settings = config.load_settings()
    try:
        models = model_manager.list_models()
    except Exception:  # noqa: BLE001 - health must still answer
        models = {"installed_count": 0, "default_model": "", "models": []}
    try:
        disk = shutil.disk_usage(config.BASE_DIR)
        disk_info = {
            "free_gb": round(disk.free / (1024 ** 3), 1),
            "total_gb": round(disk.total / (1024 ** 3), 1),
        }
    except OSError:
        disk_info = {}
    torch_version = None
    try:
        import torch
        torch_version = torch.__version__
    except Exception:  # noqa: BLE001
        pass
    jobs = db.list_jobs(6)
    active = [j for j in jobs if j["status"] in {"queued", "running"}]
    return jsonify({
        "status": "ok",
        "app": config.APP_NAME,
        "version": config.VERSION,
        "uptime_seconds": round(time.time() - START_TIME, 1),
        "python": platform.python_version(),
        "platform": platform.system(),
        "cpu_count": os.cpu_count(),
        "threads": config.effective_threads(),
        "ffmpeg": {
            "available": bool(ffmpeg),
            "version": config.binary_version(ffmpeg),
            "path": "bin/ffmpeg.exe" if ffmpeg and _is_within(ffmpeg, config.BIN_DIR) else (ffmpeg.name if ffmpeg else None),
        },
        "ffprobe": {
            "available": bool(ffprobe),
            "version": config.binary_version(ffprobe),
        },
        "torch": {"available": bool(torch_version), "version": torch_version,
                  "device": "cpu", "threads": config.effective_threads()},
        "models": {
            "installed_count": models.get("installed_count", 0),
            "default_model": models.get("default_model", ""),
            "ready": bool(models.get("default_model")),
        },
        "ai_ready": bool(models.get("default_model")),
        "store": disk_info,
        "active_jobs": len(active),
        "settings": {
            "max_upload_mb": settings["max_upload_mb"],
            "max_duration_min": settings["max_duration_min"],
        },
        "offline": True,
    })


@app.get("/api/settings")
def get_settings():
    settings = config.load_settings()
    return jsonify({
        "settings": settings,
        "system": {
            "python": platform.python_version(),
            "cpu_count": os.cpu_count(),
            "effective_threads": config.effective_threads(),
            "ffmpeg": bool(config.ffmpeg_path()),
            "ffprobe": bool(config.ffprobe_path()),
            "models_directory": "models/demucs",
            "output_directory": "output",
            "upload_directory": "temp/uploads",
        },
    })


@app.post("/api/settings")
def update_settings():
    data = _json_body()
    allowed = set(config.DEFAULT_SETTINGS)
    changes = {k: v for k, v in data.items() if k in allowed}
    if not changes:
        raise ValidationError("No valid settings were supplied.", "invalid_settings")
    if "default_model" in changes and changes["default_model"]:
        model_manager.set_default(str(changes["default_model"]))
        changes.pop("default_model", None)
    saved = config.save_settings(changes)
    model_manager.set_model_threads()
    return jsonify({"settings": saved, "message": "Settings saved."})


# ---------------------------------------------------------------------------
# Uploads and library
# ---------------------------------------------------------------------------

def _save_upload(file_storage, directory: Path) -> tuple[Path, str, str, int]:
    original_name = Path(file_storage.filename or "audio").name
    if not original_name or len(original_name) > 240:
        raise ValidationError("The file name is invalid.", "bad_filename")
    ext = Path(original_name).suffix.lower()
    if ext not in config.ALLOWED_INPUT_EXTENSIONS:
        raise ValidationError(
            f"Unsupported file type {ext or '(none)'}. Supported: "
            + ", ".join(sorted(e.lstrip('.') for e in config.ALLOWED_INPUT_EXTENSIONS)),
            "unsupported_format",
        )
    max_bytes = int(config.load_settings().get("max_upload_mb", 500)) * 1024 * 1024
    if request.content_length and request.content_length > max_bytes + 1024 * 1024:
        raise PayloadTooLarge(
            f"The upload exceeds the {max_bytes // (1024*1024)} MB limit. "
            "Raise the limit in Settings or use a smaller file.",
            "file_too_large",
        )
    directory.mkdir(parents=True, exist_ok=True)
    destination = directory / f"{uuid.uuid4().hex}{ext}"
    file_storage.save(destination)
    size = destination.stat().st_size
    if size == 0:
        destination.unlink(missing_ok=True)
        raise ValidationError("The uploaded file is empty.", "empty_upload")
    if size > max_bytes:
        destination.unlink(missing_ok=True)
        raise PayloadTooLarge(
            f"The upload exceeds the {max_bytes // (1024*1024)} MB limit.",
            "file_too_large",
        )
    return destination, original_name, ext, size


@app.post("/api/upload")
def upload_audio():
    file = request.files.get("file") or request.files.get("audio")
    if not file:
        raise ValidationError("No file was uploaded.", "missing_file")
    destination, original_name, ext, size = _save_upload(file, config.UPLOAD_DIR)
    try:
        info = probe_audio(destination)
        try:
            peaks = waveform_for_file(destination, 1800)
            if not info.get("duration") and peaks:
                # The waveform fallback decodes at 8 kHz; derive a duration.
                audio, sr = decode_audio(destination, 8000, mono=True)
                info["duration"] = round(audio.shape[1] / sr, 3)
        except AudioError:
            peaks = []
        file_id = uuid.uuid4().hex
        entry = db.add_file(
            file_id=file_id,
            path=destination,
            original_name=original_name,
            ext=ext.lstrip("."),
            mime=config.AUDIO_MIME_TYPES.get(ext),
            size=size,
            duration=info.get("duration"),
            sample_rate=info.get("sample_rate"),
            channels=info.get("channels"),
            kind="upload",
            peaks=peaks,
            meta={"format": info.get("format"), "codec": info.get("codec"),
                  "bit_rate": info.get("bit_rate")},
        )
        public = audio_export.public_file(entry)
        public["preview"] = _preview_for(entry)
        return jsonify({"file": public}), 201
    except Exception:
        destination.unlink(missing_ok=True)
        raise


def _preview_for(entry: dict) -> dict:
    ext = "." + (entry.get("ext") or "")
    if ext not in {".wma", ".aiff", ".aif"}:
        return audio_export.public_file(entry)
    existing = db.find_preview(entry["id"])
    if existing:
        return audio_export.public_file(existing)
    try:
        preview_id = uuid.uuid4().hex
        preview_path = config.WORK_DIR / f"preview_{preview_id}.mp3"
        audio, sr = decode_audio(Path(entry["path"]), 44100, mono=False)
        audio_export.encode_audio(preview_path, audio, sr, "mp3",
                                  config.load_settings()["mp3_bitrate"])
        preview_entry = db.add_file(
            file_id=preview_id, path=preview_path,
            original_name=Path(entry["original_name"]).stem + " (preview).mp3",
            ext="mp3", mime="audio/mpeg", size=preview_path.stat().st_size,
            duration=entry.get("duration"), sample_rate=44100, channels=2,
            kind="preview", peaks=entry.get("peaks"),
            meta={"parent_file_id": entry["id"]},
        )
        return audio_export.public_file(preview_entry)
    except Exception:  # noqa: BLE001 - preview is optional
        return audio_export.public_file(entry)


@app.get("/api/file/<file_id>")
def file_info(file_id: str):
    entry = _entry_or_404(file_id)
    public = audio_export.public_file(entry)
    public["preview"] = _preview_for(entry)
    return jsonify({"file": public})


@app.delete("/api/file/<file_id>")
def delete_file(file_id: str):
    entry = _entry_or_404(file_id)
    if entry.get("kind") == "output":
        raise ConflictError("Generated outputs are kept in the output folder. "
                            "Delete them from disk if needed.", "protected_file")
    db.delete_file(file_id)
    return jsonify({"deleted": file_id})


@app.get("/api/recent")
def recent_files():
    try:
        limit = max(1, min(100, int(request.args.get("limit", 20))))
    except ValueError:
        limit = 20
    entries = [
        audio_export.public_file(entry)
        for entry in db.list_files(limit=limit * 2)
        if entry.get("kind") not in {"preview", "archive"}
    ][:limit]
    return jsonify({"files": entries})


@app.get("/api/history")
def history():
    try:
        limit = max(1, min(100, int(request.args.get("limit", 30))))
    except ValueError:
        limit = 30
    rows = db.list_history(limit)
    for row in rows:
        row["files"] = [
            audio_export.public_file(db.get_file(fid))
            for fid in (row.get("output_file_ids") or [])
            if db.get_file(fid)
        ]
    return jsonify({"history": rows})


@app.get("/api/jobs")
def list_jobs():
    try:
        limit = max(1, min(100, int(request.args.get("limit", 20))))
    except ValueError:
        limit = 20
    return jsonify({"jobs": [job_public(j) for j in db.list_jobs(limit)]})


# ---------------------------------------------------------------------------
# Media / download (restricted)
# ---------------------------------------------------------------------------

def _send_media(file_id: str, attachment: bool):
    entry = _entry_or_404(file_id)
    path = Path(entry["path"])
    return send_file(
        path,
        mimetype=entry.get("mime") or "application/octet-stream",
        as_attachment=attachment,
        download_name=entry.get("original_name") or path.name,
        conditional=True,
        max_age=0,
    )


@app.get("/api/media/<file_id>")
def media(file_id: str):
    return _send_media(file_id, False)


@app.get("/api/download/<file_id>")
def download(file_id: str):
    return _send_media(file_id, True)


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------

def _check_model_job(model_id: str, kinds: set[str]):
    for job in db.list_jobs(30):
        if (job["kind"] in kinds and job["status"] in {"queued", "running"}
                and (job.get("params") or {}).get("model_id") == model_id):
            raise ConflictError(
                "A model operation for this model is already running.",
                "model_busy",
            )


@app.get("/api/models")
def get_models():
    return jsonify(model_manager.list_models())


@app.get("/api/models/registry")
def model_registry():
    return jsonify({"models": [
        {k: v for k, v in info.items() if k in {
            "name", "title", "description", "stems", "size_mb", "speed",
            "quality", "recommended", "engine", "requirements", "weight_license",
        }} for info in model_manager.REGISTRY.values()
    ]})


@app.post("/api/models/install")
def install_model():
    data = _json_body()
    model_id = str(data.get("model_id") or "").strip()
    if not MODEL_ID_RE.match(model_id) or model_id not in model_manager.REGISTRY:
        raise ValidationError("Choose a valid model to install.", "unknown_model")
    _check_model_job(model_id, {"model_install", "model_import"})
    status = model_manager.model_status(model_id)
    if status["installed"] and not data.get("reinstall"):
        raise ConflictError("This model is already installed and verified.",
                            "already_installed")
    job = job_manager.submit(
        "model_install", None, {"model_id": model_id},
        lambda ctx: model_manager.install_model(model_id, ctx),
    )
    return _job_response(job)


@app.post("/api/models/import")
def import_model():
    model_id = str(request.form.get("model_id") or "").strip()
    if not MODEL_ID_RE.match(model_id) or model_id not in model_manager.REGISTRY:
        raise ValidationError("Choose which model you are importing.", "unknown_model")
    files = request.files.getlist("files") or request.files.getlist("file")
    if not files:
        raise ValidationError("Select the model checkpoint files to import.",
                              "missing_file")
    _check_model_job(model_id, {"model_install", "model_import"})
    staging = config.WORK_DIR / ("import_" + uuid.uuid4().hex)
    staging.mkdir(parents=True, exist_ok=True)
    saved: list[tuple[str, Path]] = []
    try:
        for index, upload in enumerate(files):
            name = Path(upload.filename or f"file{index}").name
            ext = Path(name).suffix.lower()
            if ext not in {".th", ".zip"}:
                raise ValidationError(
                    "Model imports accept Demucs .th checkpoints or a .zip of them.",
                    "bad_import",
                )
            destination = staging / f"{index}_{config.APP_ID}_{uuid.uuid4().hex}{ext}"
            upload.save(destination)
            if destination.stat().st_size == 0:
                raise ValidationError("One of the model files is empty.", "bad_import")
            saved.append((name, destination))
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise

    def task(ctx):
        try:
            ctx.update(2, "Importing", "Reading model files")
            return model_manager.import_model(model_id, saved, ctx)
        finally:
            shutil.rmtree(staging, ignore_errors=True)

    job = job_manager.submit("model_import", None, {"model_id": model_id}, task)
    return _job_response(job)


@app.delete("/api/models/<model_id>")
def remove_model(model_id: str):
    if not MODEL_ID_RE.match(model_id):
        raise NotFoundError("Unknown model.")
    _check_model_job(model_id, {"model_install", "model_import", "model_verify"})
    return jsonify(model_manager.delete_model(model_id))


@app.post("/api/models/<model_id>/verify")
def verify_model(model_id: str):
    if model_id not in model_manager.REGISTRY:
        raise NotFoundError("Unknown model.")
    _check_model_job(model_id, {"model_install", "model_import", "model_verify"})
    job = job_manager.submit(
        "model_verify", None, {"model_id": model_id},
        lambda ctx: model_manager.verify_model(model_id, ctx),
    )
    return _job_response(job)


@app.post("/api/models/default")
def choose_default_model():
    data = _json_body()
    model_id = str(data.get("model_id") or "").strip()
    return jsonify({"model": model_manager.set_default(model_id),
                    "message": "Default model updated."})


# ---------------------------------------------------------------------------
# Processing endpoints
# ---------------------------------------------------------------------------

def _require_file_id(data: dict) -> str:
    file_id = str(data.get("file_id") or "").strip()
    if not FILE_ID_RE.match(file_id):
        raise ValidationError("Choose an audio file first.", "missing_file")
    tasks.require_file(file_id)
    return file_id


@app.post("/api/vocal/remove")
def vocal_remove():
    data = _json_body()
    file_id = _require_file_id(data)
    model_id = data.get("model") or None
    model_manager.resolve_model(str(model_id) if model_id else None)
    job = job_manager.submit(
        "vocal_remove", file_id,
        {"model": model_id, "formats": data.get("formats")},
        tasks.vocal_remove_task(file_id, model_id, data.get("formats", ["wav", "mp3"])),
    )
    return _job_response(job)


@app.post("/api/stems/split")
def stem_split():
    data = _json_body()
    file_id = _require_file_id(data)
    model_id = data.get("model") or None
    model_manager.resolve_model(str(model_id) if model_id else None)
    job = job_manager.submit(
        "stem_split", file_id,
        {"model": model_id, "formats": data.get("formats")},
        tasks.stem_split_task(file_id, model_id, data.get("formats", ["wav", "mp3"])),
    )
    return _job_response(job)


@app.post("/api/audio/pitch")
def audio_pitch():
    data = _json_body()
    file_id = _require_file_id(data)
    job = job_manager.submit(
        "pitch", file_id,
        {"semitones": data.get("semitones"), "formats": data.get("formats")},
        tasks.pitch_task(file_id, data.get("semitones"), data.get("formats")),
    )
    return _job_response(job)


@app.post("/api/audio/speed")
def audio_speed():
    data = _json_body()
    file_id = _require_file_id(data)
    job = job_manager.submit(
        "speed", file_id,
        {"rate": data.get("rate"), "preserve_pitch": data.get("preserve_pitch", True),
         "formats": data.get("formats")},
        tasks.speed_task(file_id, data.get("rate"),
                         data.get("preserve_pitch", True), data.get("formats")),
    )
    return _job_response(job)


@app.post("/api/audio/analyze")
def audio_analyze():
    data = _json_body()
    file_id = _require_file_id(data)
    job = job_manager.submit("analyze", file_id, {},
                             tasks.analyze_task(file_id))
    return _job_response(job)


@app.post("/api/audio/cut")
def audio_cut():
    data = _json_body()
    file_id = _require_file_id(data)
    job = job_manager.submit(
        "cut", file_id,
        {"start": data.get("start"), "end": data.get("end")},
        tasks.cut_task(file_id, data.get("start"), data.get("end"),
                       data.get("fade_ms", 5), data.get("formats")),
    )
    return _job_response(job)


@app.post("/api/audio/join")
def audio_join():
    data = _json_body()
    file_ids = data.get("file_ids")
    if not isinstance(file_ids, list):
        raise ValidationError("Select at least two files.", "bad_join")
    for file_id in file_ids:
        if not isinstance(file_id, str) or not FILE_ID_RE.match(file_id):
            raise ValidationError("One of the selected files is invalid.", "bad_join")
        tasks.require_file(file_id)
    job = job_manager.submit(
        "join", None,
        {"file_ids": file_ids, "crossfade": data.get("crossfade", 0)},
        tasks.join_task(file_ids, data.get("gaps"), data.get("crossfade", 0),
                        data.get("formats")),
    )
    return _job_response(job)


@app.post("/api/audio/effect")
def audio_effect():
    data = _json_body()
    file_id = _require_file_id(data)
    job = job_manager.submit(
        "effect", file_id,
        {"effect": data.get("effect"), "effects": data.get("effects")},
        tasks.effect_task(file_id, data.get("effect"), data.get("params"),
                          data.get("effects"), data.get("formats")),
    )
    return _job_response(job)


@app.post("/api/audio/convert")
def audio_convert():
    data = _json_body()
    file_id = _require_file_id(data)
    job = job_manager.submit(
        "convert", file_id, {"format": data.get("format")},
        tasks.convert_task(file_id, str(data.get("format") or "wav")),
    )
    return _job_response(job)


@app.post("/api/karaoke/mix")
def karaoke_mix():
    data = _json_body()
    instrumental_id = str(data.get("instrumental_file_id") or "").strip()
    vocal_id = str(data.get("vocal_file_id") or "").strip()
    if not FILE_ID_RE.match(instrumental_id) or not FILE_ID_RE.match(vocal_id):
        raise ValidationError("Choose an instrumental and a vocal recording.",
                              "missing_file")
    tasks.require_file(instrumental_id)
    tasks.require_file(vocal_id)
    job = job_manager.submit(
        "karaoke", instrumental_id,
        {"vocal_file_id": vocal_id, "offset_ms": data.get("offset_ms", 0)},
        tasks.karaoke_task(
            instrumental_id, vocal_id, data.get("voice_gain_db", 0),
            data.get("instrumental_gain_db", 0), data.get("offset_ms", 0),
            data.get("formats"),
        ),
    )
    return _job_response(job)


@app.post("/api/studio/mix")
def studio_mix():
    data = _json_body()
    job = job_manager.submit(
        "studio_mix", None,
        {"tracks": len(data.get("tracks") or [])},
        tasks.studio_mix_task(data.get("tracks"), data.get("duration"),
                              data.get("formats")),
    )
    return _job_response(job)


@app.post("/api/recording/convert")
def recording_convert():
    file = request.files.get("file") or request.files.get("audio")
    if not file:
        raise ValidationError("No recording was uploaded.", "missing_file")
    staging = config.WORK_DIR / ("rec_" + uuid.uuid4().hex)
    staging.mkdir(parents=True, exist_ok=True)
    destination, original_name, ext, size = _save_upload(file, staging)
    try:
        info = probe_audio(destination)
        max_seconds = int(config.load_settings().get("max_duration_min", 30)) * 60
        if info.get("duration") and info["duration"] > max_seconds:
            raise ValidationError(
                "The recording is longer than the current duration limit.",
                "too_long",
            )
        fmt = str(request.form.get("format") or "wav").lower().lstrip(".")
        if fmt not in {"wav", "mp3", "flac"}:
            raise ValidationError("Recordings can be saved as WAV, MP3 or FLAC.",
                                  "bad_format")
        output = recorder.convert_recording(destination, fmt)
        file_id = uuid.uuid4().hex
        info2 = probe_audio(output)
        entry = db.add_file(
            file_id=file_id, path=output,
            original_name=f"{Path(original_name).stem}.{fmt}",
            ext=fmt, mime=config.AUDIO_MIME_TYPES.get("." + fmt),
            size=output.stat().st_size, duration=info2.get("duration"),
            sample_rate=info2.get("sample_rate"), channels=info2.get("channels"),
            kind="upload", peaks=waveform_for_file(output, 1600),
            meta={"recording": True},
        )
        public = audio_export.public_file(entry)
        public["preview"] = audio_export.public_file(entry)
        return jsonify({"file": public}), 201
    finally:
        shutil.rmtree(staging, ignore_errors=True)


@app.post("/api/upload/recording")
def upload_recording_raw():
    """Accept a browser MediaRecorder file and return it as a normal upload.

    This keeps the original WebM/OGG for playback while allowing the recorder
    page to immediately convert to WAV when the user asks.
    """
    return upload_audio()


# ---------------------------------------------------------------------------
# Jobs
# ---------------------------------------------------------------------------

@app.get("/api/jobs/<job_id>")
def get_job(job_id: str):
    if not JOB_ID_RE.match(job_id):
        raise NotFoundError("Job not found.")
    job = db.get_job(job_id)
    if not job:
        raise NotFoundError("Job not found.")
    return jsonify({"job": job_public(job)})


@app.post("/api/jobs/<job_id>/cancel")
def cancel_job(job_id: str):
    if not JOB_ID_RE.match(job_id):
        raise NotFoundError("Job not found.")
    job = job_manager.request_cancel(job_id)
    if not job:
        raise NotFoundError("Job not found.")
    return jsonify({"job": job_public(job)})


# ---------------------------------------------------------------------------
# Maintenance
# ---------------------------------------------------------------------------

@app.post("/api/system/cleanup")
def cleanup():
    removed = db.cleanup_work_files(0)
    return jsonify({"removed_files": removed,
                    "message": f"Removed {removed} temporary file(s)."})


@app.post("/api/system/clear-history")
def clear_history():
    db.clear_history()
    return jsonify({"message": "History cleared."})


# ---------------------------------------------------------------------------
# Frontend
# ---------------------------------------------------------------------------

@app.get("/")
def index():
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.get("/<path:path>")
def frontend_files(path: str):
    if path.startswith("api/"):
        raise NotFoundError("API endpoint not found.")
    candidate = FRONTEND_DIR / path
    if not _is_within(candidate, FRONTEND_DIR):
        raise NotFoundError("File not found.")
    if candidate.is_file():
        return send_from_directory(FRONTEND_DIR, path)
    if Path(path).suffix:
        raise NotFoundError("File not found.")
    return send_from_directory(FRONTEND_DIR, "index.html")


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def _open_browser_later(url: str, delay: float = 1.4) -> None:
    def opener():
        time.sleep(delay)
        try:
            webbrowser.open(url)
        except Exception:  # noqa: BLE001
            pass
    import threading
    threading.Thread(target=opener, daemon=True).start()


def main() -> None:
    startup()
    port = int(os.environ.get("VOCALREMOVER_PORT", "5000"))
    host = "127.0.0.1"
    url = f"http://{host}:{port}"
    print()
    print("=" * 62)
    print(f"  {config.APP_NAME} {config.VERSION}")
    print(f"  Local address: {url}")
    print("  All processing stays on this computer.")
    print("  Press Ctrl+C to stop.")
    print("=" * 62)
    print()
    if os.environ.get("VOCALREMOVER_NO_BROWSER") != "1":
        _open_browser_later(url)
    atexit.register(job_manager.shutdown, False)
    try:
        from waitress import serve
        serve(app, host=host, port=port, threads=8, channel_timeout=1800)
    except ImportError:
        app.run(host=host, port=port, threaded=True, debug=False)


startup()

if __name__ == "__main__":
    main()
