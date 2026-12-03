"""Central configuration for VocalRemover Offline.

All paths are derived from the project directory so the application can be
moved to another folder without editing configuration files.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

APP_NAME = "VocalRemover Offline"
APP_ID = "vocalremover-offline"
VERSION = "1.0.0"

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR / "frontend"
DATA_DIR = BASE_DIR / "data"
TEMP_DIR = BASE_DIR / "temp"
UPLOAD_DIR = TEMP_DIR / "uploads"
WORK_DIR = TEMP_DIR / "work"
OUTPUT_DIR = BASE_DIR / "output"
MODEL_DIR = BASE_DIR / "models"
BIN_DIR = BASE_DIR / "bin"
LOG_DIR = BASE_DIR / "logs"
DB_PATH = DATA_DIR / "library.db"
SETTINGS_PATH = DATA_DIR / "settings.json"

ALLOWED_INPUT_EXTENSIONS = {
    ".mp3", ".wav", ".flac", ".ogg", ".oga", ".opus", ".m4a", ".aac",
    ".wma", ".aiff", ".aif", ".webm", ".mp4",
}
AUDIO_MIME_TYPES = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".opus": "audio/opus",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".wma": "audio/x-ms-wma",
    ".aiff": "audio/aiff",
    ".aif": "audio/aiff",
    ".webm": "audio/webm",
    ".mp4": "audio/mp4",
}

DEFAULT_SETTINGS: dict[str, Any] = {
    "default_model": "htdemucs",
    "threads": 0,                 # 0 = automatic (leave one core for the UI)
    "segment": 7,                 # seconds per inference chunk
    "overlap": 0.25,
    "shifts": 0,                  # 0 is fastest; higher is slightly better
    "device": "cpu",
    "max_upload_mb": 500,
    "max_duration_min": 30,
    "max_join_files": 30,
    "mp3_bitrate": "320k",
    "default_export_format": "wav",
    "keep_temp_hours": 24,
    "auto_cleanup": True,
    "show_estimates_warning": True,
    "studio_grid": 0.5,
}

_settings_lock = threading.RLock()
_cached_settings: dict[str, Any] | None = None

REQUIRED_DIRS = [
    DATA_DIR, TEMP_DIR, UPLOAD_DIR, WORK_DIR, OUTPUT_DIR, MODEL_DIR,
    BIN_DIR, LOG_DIR,
]


def ensure_dirs() -> None:
    for directory in REQUIRED_DIRS:
        directory.mkdir(parents=True, exist_ok=True)


def _validated_settings(raw: dict[str, Any]) -> dict[str, Any]:
    merged = dict(DEFAULT_SETTINGS)
    for key, value in raw.items():
        if key not in DEFAULT_SETTINGS:
            continue
        default = DEFAULT_SETTINGS[key]
        try:
            if isinstance(default, bool):
                merged[key] = bool(value)
            elif isinstance(default, int) and not isinstance(default, bool):
                merged[key] = int(value)
            elif isinstance(default, float):
                merged[key] = float(value)
            else:
                merged[key] = value
        except (TypeError, ValueError):
            merged[key] = default

    merged["threads"] = max(0, min(64, int(merged["threads"])))
    merged["segment"] = max(3, min(30, int(merged["segment"])))
    merged["overlap"] = max(0.0, min(0.9, float(merged["overlap"])))
    merged["shifts"] = max(0, min(10, int(merged["shifts"])))
    merged["max_upload_mb"] = max(10, min(4096, int(merged["max_upload_mb"])))
    merged["max_duration_min"] = max(1, min(600, int(merged["max_duration_min"])))
    merged["max_join_files"] = max(2, min(100, int(merged["max_join_files"])))
    merged["keep_temp_hours"] = max(1, min(720, int(merged["keep_temp_hours"])))
    if merged["mp3_bitrate"] not in {"128k", "192k", "256k", "320k"}:
        merged["mp3_bitrate"] = "320k"
    if merged["default_export_format"] not in {"wav", "mp3", "flac"}:
        merged["default_export_format"] = "wav"
    if merged["device"] not in {"cpu"}:
        merged["device"] = "cpu"
    return merged


def load_settings() -> dict[str, Any]:
    global _cached_settings
    with _settings_lock:
        if _cached_settings is not None:
            return dict(_cached_settings)
        ensure_dirs()
        raw: dict[str, Any] = {}
        if SETTINGS_PATH.exists():
            try:
                raw = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                raw = {}
        _cached_settings = _validated_settings(raw)
        return dict(_cached_settings)


def save_settings(changes: dict[str, Any]) -> dict[str, Any]:
    global _cached_settings
    with _settings_lock:
        current = load_settings()
        current.update(changes)
        validated = _validated_settings(current)
        ensure_dirs()
        tmp = SETTINGS_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(validated, indent=2), encoding="utf-8")
        tmp.replace(SETTINGS_PATH)
        _cached_settings = validated
        return dict(validated)


def effective_threads() -> int:
    configured = int(load_settings().get("threads", 0))
    if configured > 0:
        return configured
    return max(1, (os.cpu_count() or 2) - 1)


def find_binary(name: str) -> Path | None:
    """Locate ffmpeg/ffprobe: project bin first, then PATH."""
    exe = name + (".exe" if sys.platform == "win32" else "")
    candidates = [BIN_DIR / exe, BIN_DIR / name]
    env_key = f"VOCALREMOVER_{name.upper()}"
    if os.environ.get(env_key):
        candidates.insert(0, Path(os.environ[env_key]).expanduser())
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    found = shutil.which(name)
    return Path(found) if found else None


def ffmpeg_path() -> Path | None:
    return find_binary("ffmpeg")


def ffprobe_path() -> Path | None:
    return find_binary("ffprobe")


def subprocess_flags() -> int:
    if sys.platform == "win32":
        return getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return 0


def binary_version(path: Path | None) -> str | None:
    if not path:
        return None
    try:
        proc = subprocess.run(
            [str(path), "-version"], capture_output=True, text=True,
            timeout=10, creationflags=subprocess_flags(),
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout.splitlines()[0].strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return None
