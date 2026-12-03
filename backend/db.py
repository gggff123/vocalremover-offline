"""SQLite persistence for uploaded files, jobs, history and settings."""
from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    original_name TEXT NOT NULL,
    ext TEXT NOT NULL,
    mime TEXT,
    size INTEGER,
    duration REAL,
    sample_rate INTEGER,
    channels INTEGER,
    kind TEXT NOT NULL DEFAULT 'upload',
    peaks TEXT,
    meta TEXT,
    job_id TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_created ON files(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_files_job ON files(job_id);

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    progress REAL NOT NULL DEFAULT 0,
    stage TEXT,
    message TEXT,
    error TEXT,
    input_file_id TEXT,
    params TEXT,
    result TEXT,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);

CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    input_file_id TEXT,
    output_file_ids TEXT,
    status TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_created ON history(created_at DESC);
"""

_lock = threading.RLock()


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _connect() -> sqlite3.Connection:
    config.ensure_dirs()
    conn = sqlite3.connect(config.DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=30000")
    return conn


def init_db() -> None:
    with _lock, _connect() as conn:
        conn.executescript(SCHEMA)
        conn.commit()


def _row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    data = dict(row)
    for key in ("peaks", "meta", "params", "result", "output_file_ids"):
        if key in data and isinstance(data[key], str) and data[key]:
            try:
                data[key] = json.loads(data[key])
            except json.JSONDecodeError:
                pass
    return data


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------

def add_file(
    file_id: str,
    path: Path,
    original_name: str,
    ext: str,
    mime: str | None = None,
    size: int | None = None,
    duration: float | None = None,
    sample_rate: int | None = None,
    channels: int | None = None,
    kind: str = "upload",
    peaks: list[float] | None = None,
    meta: dict[str, Any] | None = None,
    job_id: str | None = None,
) -> dict[str, Any]:
    created = utc_now()
    with _lock, _connect() as conn:
        conn.execute(
            """INSERT INTO files (id, path, original_name, ext, mime, size, duration,
               sample_rate, channels, kind, peaks, meta, job_id, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                file_id, str(path), original_name, ext, mime, size, duration,
                sample_rate, channels, kind,
                json.dumps(peaks) if peaks is not None else None,
                json.dumps(meta) if meta is not None else None,
                job_id, created,
            ),
        )
        conn.commit()
    return get_file(file_id)  # type: ignore[return-value]


def get_file(file_id: str) -> dict[str, Any] | None:
    with _lock, _connect() as conn:
        row = conn.execute("SELECT * FROM files WHERE id = ?", (file_id,)).fetchone()
    return _row_to_dict(row)


def update_file(file_id: str, **fields: Any) -> None:
    allowed = {"path", "original_name", "ext", "mime", "size", "duration",
               "sample_rate", "channels", "kind", "peaks", "meta", "job_id"}
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return
    if "peaks" in updates and not isinstance(updates["peaks"], str):
        updates["peaks"] = json.dumps(updates["peaks"])
    if "meta" in updates and not isinstance(updates["meta"], str):
        updates["meta"] = json.dumps(updates["meta"])
    assignments = ", ".join(f"{key} = ?" for key in updates)
    with _lock, _connect() as conn:
        conn.execute(
            f"UPDATE files SET {assignments} WHERE id = ?",
            (*updates.values(), file_id),
        )
        conn.commit()


def find_preview(parent_file_id: str) -> dict[str, Any] | None:
    """Return an existing local preview entry for a source file, if any."""
    with _lock, _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM files WHERE kind = 'preview' ORDER BY created_at DESC LIMIT 500"
        ).fetchall()
    for row in rows:
        entry = _row_to_dict(row)
        if entry and (entry.get("meta") or {}).get("parent_file_id") == parent_file_id:
            path = Path(entry.get("path") or "")
            if path.is_file():
                return entry
    return None


def list_files(limit: int = 50, kind: str | None = None,
               job_id: str | None = None) -> list[dict[str, Any]]:
    clauses: list[str] = []
    values: list[Any] = []
    if kind:
        clauses.append("kind = ?")
        values.append(kind)
    if job_id:
        clauses.append("job_id = ?")
        values.append(job_id)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with _lock, _connect() as conn:
        rows = conn.execute(
            f"SELECT * FROM files {where} ORDER BY created_at DESC LIMIT ?",
            (*values, max(1, min(500, limit))),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]  # type: ignore[misc]


def delete_file(file_id: str, remove_disk: bool = True) -> None:
    entry = get_file(file_id)
    with _lock, _connect() as conn:
        conn.execute("DELETE FROM files WHERE id = ?", (file_id,))
        conn.commit()
    if remove_disk and entry:
        _safe_unlink(Path(entry["path"]))


def _safe_unlink(path: Path) -> None:
    try:
        resolved = path.resolve()
        if resolved.is_file() and (
            _is_within(resolved, config.UPLOAD_DIR)
            or _is_within(resolved, config.OUTPUT_DIR)
            or _is_within(resolved, config.WORK_DIR)
        ):
            resolved.unlink(missing_ok=True)
    except OSError:
        pass


def _is_within(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except (ValueError, OSError):
        return False


# ---------------------------------------------------------------------------
# Jobs
# ---------------------------------------------------------------------------

def add_job(job_id: str, kind: str, input_file_id: str | None,
            params: dict[str, Any] | None = None) -> dict[str, Any]:
    with _lock, _connect() as conn:
        conn.execute(
            """INSERT INTO jobs (id, kind, status, progress, stage, input_file_id,
               params, created_at) VALUES (?,?,?,?,?,?,?,?)""",
            (job_id, kind, "queued", 0, "Queued", input_file_id,
             json.dumps(params or {}), utc_now()),
        )
        conn.commit()
    return get_job(job_id)  # type: ignore[return-value]


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock, _connect() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
    return _row_to_dict(row)


def update_job(job_id: str, **fields: Any) -> None:
    allowed = {"status", "progress", "stage", "message", "error", "result",
               "cancel_requested", "started_at", "finished_at", "params"}
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return
    for key in ("result", "params"):
        if key in updates and not isinstance(updates[key], str):
            updates[key] = json.dumps(updates[key])
    assignments = ", ".join(f"{key} = ?" for key in updates)
    with _lock, _connect() as conn:
        conn.execute(
            f"UPDATE jobs SET {assignments} WHERE id = ?",
            (*updates.values(), job_id),
        )
        conn.commit()


def list_jobs(limit: int = 20) -> list[dict[str, Any]]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?",
            (max(1, min(200, limit)),),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]  # type: ignore[misc]


def fail_stale_jobs() -> int:
    """Mark jobs left running by an unclean shutdown as failed."""
    with _lock, _connect() as conn:
        cur = conn.execute(
            """UPDATE jobs SET status='failed', error=?, finished_at=?
               WHERE status IN ('queued','running')""",
            ("The application was restarted before this job finished.",
             utc_now()),
        )
        conn.commit()
        return cur.rowcount


# ---------------------------------------------------------------------------
# History
# ---------------------------------------------------------------------------

def add_history(kind: str, label: str, input_file_id: str | None,
                output_file_ids: list[str], status: str = "completed",
                detail: str | None = None) -> None:
    with _lock, _connect() as conn:
        conn.execute(
            """INSERT INTO history (kind, label, input_file_id, output_file_ids,
               status, detail, created_at) VALUES (?,?,?,?,?,?,?)""",
            (kind, label, input_file_id, json.dumps(output_file_ids), status,
             detail, utc_now()),
        )
        conn.commit()


def list_history(limit: int = 30) -> list[dict[str, Any]]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM history ORDER BY created_at DESC LIMIT ?",
            (max(1, min(200, limit)),),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]  # type: ignore[misc]


def clear_history() -> None:
    with _lock, _connect() as conn:
        conn.execute("DELETE FROM history")
        conn.commit()


# ---------------------------------------------------------------------------
# Maintenance
# ---------------------------------------------------------------------------

def active_job_ids() -> set[str]:
    with _lock, _connect() as conn:
        rows = conn.execute(
            "SELECT id FROM jobs WHERE status IN ('queued', 'running')"
        ).fetchall()
    return {str(row["id"]) for row in rows}


def cleanup_work_files(max_age_hours: int) -> int:
    """Delete abandoned work files, never active job folders or saved outputs."""
    import time

    cutoff = time.time() - max_age_hours * 3600
    removed = 0
    if not config.WORK_DIR.exists():
        return 0
    active = active_job_ids()
    for path in config.WORK_DIR.rglob("*"):
        try:
            if not path.is_file() or path.stat().st_mtime >= cutoff:
                continue
            try:
                relative = path.relative_to(config.WORK_DIR)
            except ValueError:
                continue
            if relative.parts and relative.parts[0] in active:
                continue
            path.unlink(missing_ok=True)
            removed += 1
        except OSError:
            continue
    return removed
