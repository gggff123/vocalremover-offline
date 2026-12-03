"""Background job runner with progress, cancellation and safe error reports."""
from __future__ import annotations

import shutil
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

import config
from backend import db


class JobCancelled(Exception):
    pass


class JobContext:
    def __init__(self, job_id: str, kind: str):
        self.job_id = job_id
        self.kind = kind
        self._last_write = 0.0
        self._last_progress = -1.0
        self._last_stage = ""
        self._lock = threading.Lock()
        self.work_dir = config.WORK_DIR / job_id
        self.work_dir.mkdir(parents=True, exist_ok=True)

    def check_cancelled(self) -> None:
        job = db.get_job(self.job_id)
        if not job:
            raise JobCancelled("Job no longer exists.")
        if int(job.get("cancel_requested") or 0) == 1:
            raise JobCancelled("Cancelled by user.")

    def update(self, progress: float, stage: str | None = None,
               message: str | None = None, force: bool = False) -> None:
        progress = max(0.0, min(99.9, float(progress)))
        with self._lock:
            now = time.monotonic()
            stage_changed = stage is not None and stage != self._last_stage
            if (not force and not stage_changed
                    and now - self._last_write < 0.25
                    and abs(progress - self._last_progress) < 0.5):
                return
            fields: dict[str, Any] = {"progress": round(progress, 2)}
            if stage is not None:
                fields["stage"] = stage
                self._last_stage = stage
            if message is not None:
                fields["message"] = message
            db.update_job(self.job_id, **fields)
            self._last_write = now
            self._last_progress = progress
        self.check_cancelled()

    def cleanup(self) -> None:
        try:
            if self.work_dir.exists():
                shutil.rmtree(self.work_dir, ignore_errors=True)
        except OSError:
            pass


TaskFn = Callable[[JobContext], dict[str, Any]]

_executor: ThreadPoolExecutor | None = None
_executor_lock = threading.Lock()


def _get_executor() -> ThreadPoolExecutor:
    global _executor
    with _executor_lock:
        if _executor is None:
            # One heavy job at a time keeps CPU and RAM predictable on low-end
            # machines and prevents two separation models being resident.
            _executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="vr-job")
        return _executor


def submit(kind: str, input_file_id: str | None, params: dict[str, Any],
           task: TaskFn) -> dict[str, Any]:
    job_id = "job_" + uuid.uuid4().hex
    db.add_job(job_id, kind, input_file_id, params)
    future = _get_executor().submit(_run_job, job_id, kind, task)
    future.add_done_callback(lambda f: f.exception())
    return db.get_job(job_id) or {}


def _run_job(job_id: str, kind: str, task: TaskFn) -> None:
    ctx = JobContext(job_id, kind)
    started = db.utc_now()
    db.update_job(job_id, status="running", started_at=started, progress=0.5,
                  stage="Starting", message=None)
    try:
        ctx.check_cancelled()
        result = task(ctx)
        db.update_job(
            job_id, status="succeeded", progress=100, stage="Finished",
            result=result or {}, finished_at=db.utc_now(), message=None,
        )
    except JobCancelled as exc:
        db.update_job(
            job_id, status="cancelled", progress=0, stage="Cancelled",
            error=str(exc) or "Cancelled by user.", finished_at=db.utc_now(),
        )
    except Exception as exc:  # noqa: BLE001 - the worker must never die
        code = getattr(exc, "code", None)
        message = getattr(exc, "message", None) or str(exc) or exc.__class__.__name__
        detail = traceback.format_exc()
        try:
            log_path = config.LOG_DIR / "jobs.log"
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8") as handle:
                handle.write(f"\n[{db.utc_now()}] {kind} {job_id} failed\n{detail}\n")
        except OSError:
            pass
        db.update_job(
            job_id, status="failed", progress=0, stage="Failed", error=message,
            result={"error_code": code or "processing_failed",
                    "trace": detail[-4000:]},
            finished_at=db.utc_now(),
        )
    finally:
        ctx.cleanup()


def request_cancel(job_id: str) -> dict[str, Any] | None:
    job = db.get_job(job_id)
    if not job:
        return None
    if job["status"] in {"queued", "running"}:
        db.update_job(job_id, cancel_requested=1, message="Cancelling…")
        job = db.get_job(job_id)
    return job


def shutdown(wait: bool = False) -> None:
    global _executor
    with _executor_lock:
        if _executor is not None:
            _executor.shutdown(wait=wait, cancel_futures=True)
            _executor = None
