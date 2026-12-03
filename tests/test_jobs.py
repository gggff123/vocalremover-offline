"""Background-job cancellation behavior."""
from __future__ import annotations

import threading
import time

from backend import db, job_manager


def test_running_job_can_be_cancelled():
    started = threading.Event()

    def task(ctx):
        started.set()
        time.sleep(0.4)
        ctx.check_cancelled()
        return {"should_not": "finish"}

    job = job_manager.submit("test_cancel", None, {}, task)
    assert started.wait(3.0)
    job_manager.request_cancel(job["id"])

    deadline = time.monotonic() + 5.0
    current = db.get_job(job["id"])
    while time.monotonic() < deadline:
        current = db.get_job(job["id"])
        if current and current["status"] in {"cancelled", "failed", "succeeded"}:
            break
        time.sleep(0.05)

    assert current is not None
    assert current["status"] == "cancelled"
    assert current["cancel_requested"] == 1
    assert "cancelled" in (current["error"] or "").lower()
