"""Optional real-model integration tests.

These run only when a verified Demucs checkpoint is already installed locally.
They never download a model or use the network.
"""
from __future__ import annotations

import numpy as np
import pytest

from backend import model_manager
from conftest import make_wav, read_media, submit_and_wait, upload

INSTALLED = model_manager.installed_models()
pytestmark = pytest.mark.skipif(
    not INSTALLED,
    reason="no verified local Demucs model is installed",
)


def _first_model() -> str:
    return str(INSTALLED[0]["id"])


def test_vocal_removal_with_real_model(client):
    file = upload(client, make_wav(seconds=1.2), "model-vocal.wav")
    result = submit_and_wait(client, "/api/vocal/remove", {
        "file_id": file["id"],
        "model": _first_model(),
        "formats": ["wav"],
    }, timeout=300)
    assert result["model"] == _first_model()
    assert set(result["roles"]) == {"vocals", "instrumental"}
    vocals, sample_rate = read_media(client, result["roles"]["vocals"][0]["id"])
    instrumental, _ = read_media(client, result["roles"]["instrumental"][0]["id"])
    assert sample_rate == 44100
    assert vocals.shape[1] > 0
    assert vocals.shape == instrumental.shape
    assert np.max(np.abs(vocals)) > 0


def test_stem_split_with_real_model(client):
    file = upload(client, make_wav(seconds=1.2, frequency=261.0), "model-stems.wav")
    result = submit_and_wait(client, "/api/stems/split", {
        "file_id": file["id"],
        "model": _first_model(),
        "formats": ["wav"],
    }, timeout=300)
    assert result["model"] == _first_model()
    assert len(result["stems"]) >= 2
    assert set(result["roles"]) == set(result["stems"])
    for role in result["stems"]:
        audio, sample_rate = read_media(client, result["roles"][role][0]["id"])
        assert sample_rate == 44100
        assert audio.shape[1] > 0
