"""Maintenance tests: stale cleanup must never touch active jobs."""
from __future__ import annotations

import os
import time
import uuid

import config
from backend import db


def test_cleanup_skips_active_job_directory():
    active_id = "job_" + uuid.uuid4().hex
    done_id = "job_" + uuid.uuid4().hex
    active_dir = config.WORK_DIR / active_id
    done_dir = config.WORK_DIR / done_id
    active_dir.mkdir(parents=True, exist_ok=True)
    done_dir.mkdir(parents=True, exist_ok=True)
    active_file = active_dir / "active.tmp"
    done_file = done_dir / "done.tmp"
    active_file.write_bytes(b"active")
    done_file.write_bytes(b"done")

    db.add_job(active_id, "studio_mix", None, {})
    db.update_job(active_id, status="running")
    db.add_job(done_id, "studio_mix", None, {})
    db.update_job(done_id, status="succeeded")

    old = time.time() - 7200
    os.utime(active_file, (old, old))
    os.utime(done_file, (old, old))

    removed = db.cleanup_work_files(max_age_hours=1)
    assert active_file.exists()
    assert not done_file.exists()
    assert removed >= 1

    # Leave the database tidy for later tests.
    db.update_job(active_id, status="cancelled")
