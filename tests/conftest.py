"""Shared test fixtures.

Every test writes to a disposable data/temp/output tree. The real model
directory is left untouched so optional AI integration tests can use whatever
the user has installed locally.
"""
from __future__ import annotations

import io
import shutil
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import config  # noqa: E402

TEST_TMP = Path(tempfile.mkdtemp(prefix="vocalremover-tests-"))
config.DATA_DIR = TEST_TMP / "data"
config.TEMP_DIR = TEST_TMP / "temp"
config.UPLOAD_DIR = config.TEMP_DIR / "uploads"
config.WORK_DIR = config.TEMP_DIR / "work"
config.OUTPUT_DIR = TEST_TMP / "output"
config.DB_PATH = config.DATA_DIR / "library.db"
config.SETTINGS_PATH = config.DATA_DIR / "settings.json"
config.LOG_DIR = TEST_TMP / "logs"
config.REQUIRED_DIRS = [
    config.DATA_DIR, config.TEMP_DIR, config.UPLOAD_DIR, config.WORK_DIR,
    config.OUTPUT_DIR, config.MODEL_DIR, config.BIN_DIR, config.LOG_DIR,
]
config._cached_settings = None
config.ensure_dirs()

from app import app as flask_app  # noqa: E402
from backend import db  # noqa: E402


@pytest.fixture(scope="session")
def app():
    flask_app.config.update(TESTING=True)
    yield flask_app
    shutil.rmtree(TEST_TMP, ignore_errors=True)


@pytest.fixture()
def client(app):
    return app.test_client()


def make_wav(seconds: float = 4.0, sample_rate: int = 44100,
             frequency: float = 220.0, pulse_hz: float = 2.0) -> bytes:
    t = np.arange(int(seconds * sample_rate), dtype=np.float64) / sample_rate
    left = 0.22 * np.sin(2 * np.pi * frequency * t)
    right = 0.22 * np.sin(2 * np.pi * frequency * 1.5 * t)
    pulse = (np.sin(2 * np.pi * pulse_hz * t) > 0.94).astype(np.float64)
    left += pulse * 0.18
    right += pulse * 0.14
    stereo = np.stack([left, right], axis=1).astype(np.float32)
    stream = io.BytesIO()
    sf.write(stream, stereo, sample_rate, format="WAV", subtype="PCM_16")
    return stream.getvalue()


@pytest.fixture()
def sample_wav() -> bytes:
    return make_wav()


def upload(client, data: bytes, name: str = "synthetic.wav") -> dict:
    response = client.post(
        "/api/upload",
        data={"file": (io.BytesIO(data), name)},
        content_type="multipart/form-data",
    )
    assert response.status_code == 201, response.get_json()
    return response.get_json()["file"]


def wait_job(client, job_id: str, timeout: float = 60.0) -> dict:
    deadline = time.monotonic() + timeout
    job = {}
    while time.monotonic() < deadline:
        response = client.get(f"/api/jobs/{job_id}")
        assert response.status_code == 200, response.get_json()
        job = response.get_json()["job"]
        if job["status"] in {"succeeded", "failed", "cancelled"}:
            return job
        time.sleep(0.08)
    raise AssertionError(f"Job {job_id} did not finish: {job}")


def submit_and_wait(client, path: str, payload: dict, timeout: float = 60.0) -> dict:
    response = client.post(path, json=payload)
    assert response.status_code == 202, response.get_json()
    job = wait_job(client, response.get_json()["job"]["id"], timeout=timeout)
    assert job["status"] == "succeeded", job
    return job["result"]


def read_media(client, file_id: str) -> tuple[np.ndarray, int]:
    response = client.get(f"/api/media/{file_id}")
    assert response.status_code == 200
    audio, sample_rate = sf.read(io.BytesIO(response.data), always_2d=True)
    return audio, int(sample_rate)


@pytest.fixture()
def uploaded(client, sample_wav):
    return upload(client, sample_wav)


__all__ = [
    "ROOT", "TEST_TMP", "client", "app", "make_wav", "upload", "wait_job",
    "submit_and_wait", "read_media", "uploaded",
]
