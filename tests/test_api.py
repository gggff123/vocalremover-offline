"""End-to-end API tests using a synthetic stereo WAV file."""
from __future__ import annotations

import io

import numpy as np
import soundfile as sf

from conftest import make_wav, read_media, submit_and_wait, upload


def test_health_and_security(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.get_json()
    assert data["offline"] is True
    assert data["app"] == "VocalRemover Offline"
    assert data["torch"]["device"] == "cpu"
    assert 1 <= data["threads"] <= 64
    assert response.headers["Content-Security-Policy"].startswith("default-src 'self'")
    assert response.headers["X-Frame-Options"] == "DENY"

    response = client.get("/api/health", headers={"Host": "evil.example"})
    assert response.status_code == 403
    assert response.get_json()["error"]["code"] == "forbidden"

    response = client.post("/api/audio/analyse-test", headers={"Origin": "https://evil.example"})
    assert response.status_code == 403


def test_upload_rejects_unsupported_and_missing(client):
    response = client.post(
        "/api/upload",
        data={"file": (io.BytesIO(b"not audio"), "notes.txt")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "unsupported_format"

    response = client.post("/api/upload", data={}, content_type="multipart/form-data")
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "missing_file"


def test_upload_public_shape_and_media(client, sample_wav):
    file = upload(client, sample_wav)
    assert file["name"] == "synthetic.wav"
    assert file["ext"] == "wav"
    assert file["channels"] == 2
    assert abs(file["duration"] - 4.0) < 0.05
    assert len(file["peaks"]) > 100
    assert file["media_url"].startswith("/api/media/")
    assert file["download_url"].startswith("/api/download/")
    assert file["preview"]["id"] == file["id"]

    media = client.get(file["media_url"])
    assert media.status_code == 200
    assert media.mimetype == "audio/wav"
    audio, sample_rate = sf.read(io.BytesIO(media.data), always_2d=True)
    assert audio.shape == (176400, 2)
    assert sample_rate == 44100

    download = client.get(file["download_url"])
    assert download.status_code == 200
    assert "attachment" in download.headers["Content-Disposition"]

    info = client.get(f"/api/file/{file['id']}")
    assert info.status_code == 200
    assert info.get_json()["file"]["id"] == file["id"]


def test_pitch_speed_and_reopen(client, uploaded):
    pitch = submit_and_wait(client, "/api/audio/pitch", {
        "file_id": uploaded["id"], "semitones": 2, "formats": ["wav"],
    })
    assert abs(pitch["duration"] - 4.0) < 0.1
    audio, sample_rate = read_media(client, pitch["files"][0]["id"])
    assert sample_rate == 44100
    assert audio.shape[1] > 0

    speed = submit_and_wait(client, "/api/audio/speed", {
        "file_id": uploaded["id"], "rate": 1.25,
        "preserve_pitch": True, "formats": ["wav"],
    })
    assert 2.9 < speed["duration"] < 3.4
    audio, _ = read_media(client, speed["files"][0]["id"])
    assert audio.shape[0] > 0

    # The original upload must never be changed by an export.
    source_media = client.get(uploaded["media_url"])
    source_audio, _ = sf.read(io.BytesIO(source_media.data), always_2d=True)
    assert abs(len(source_audio) - 176400) < 2


def test_effect_chain_and_analysis(client, uploaded):
    effect = submit_and_wait(client, "/api/audio/effect", {
        "file_id": uploaded["id"],
        "effects": [
            {"type": "equalizer", "params": {"low_db": 3, "mid_db": -1, "high_db": 2}},
            {"type": "normalize", "params": {"target_db": -3, "mode": "peak"}},
        ],
        "formats": ["wav"],
    })
    assert len(effect["details"]) == 2
    audio, sample_rate = read_media(client, effect["files"][0]["id"])
    assert sample_rate == 44100
    assert float(np.max(np.abs(audio))) <= 0.9991

    analysis = submit_and_wait(client, "/api/audio/analyze", {
        "file_id": uploaded["id"],
    })
    assert analysis["duration"] > 3.5
    assert analysis["key"]["label"]
    assert 30 < analysis["bpm"] < 300
    assert len(analysis["rhythm"]["beats"]) > 0


def test_cut_join_and_studio_mix(client, sample_wav):
    first = upload(client, sample_wav, "first.wav")
    second = upload(client, make_wav(seconds=2.0, frequency=330.0, pulse_hz=3.0), "second.wav")

    cut = submit_and_wait(client, "/api/audio/cut", {
        "file_id": first["id"], "start": 1.0, "end": 3.0,
        "fade_ms": 10, "formats": ["wav"],
    })
    assert 1.9 < cut["duration"] < 2.1
    cut_audio, _ = read_media(client, cut["files"][0]["id"])
    assert abs(len(cut_audio) - 88200) < 400

    join = submit_and_wait(client, "/api/audio/join", {
        "file_ids": [first["id"], second["id"]],
        "gaps": [0.25], "crossfade": 0,
        "formats": ["wav"],
    })
    assert 6.1 < join["duration"] < 6.4

    mix = submit_and_wait(client, "/api/studio/mix", {
        "tracks": [
            {
                "gain": 1.0, "mute": False, "solo": False,
                "clips": [
                    {"file_id": first["id"], "start": 0.5, "offset": 0.0,
                     "duration": 2.0, "gain": 1.0, "fade_in": 0.2,
                     "fade_out": 0.2},
                ],
            },
        ],
        "duration": 3.0, "formats": ["wav"],
    })
    assert mix["track_count"] == 1
    assert mix["clip_count"] == 1
    assert abs(mix["duration"] - 3.0) < 0.02
    mixed_audio, _ = read_media(client, mix["files"][0]["id"])
    assert abs(len(mixed_audio) - 132300) < 500


def test_karaoke_mix(client, uploaded):
    result = submit_and_wait(client, "/api/karaoke/mix", {
        "instrumental_file_id": uploaded["id"],
        "vocal_file_id": uploaded["id"],
        "voice_gain_db": -3,
        "instrumental_gain_db": -3,
        "offset_ms": 0,
        "formats": ["wav"],
    })
    assert set(result["roles"]) == {"mixed", "vocals"}
    assert len(result["files"]) == 2
    audio, sample_rate = read_media(client, result["roles"]["mixed"][0]["id"])
    assert sample_rate == 44100
    assert audio.shape[1] > 0


def test_bad_processing_requests(client, uploaded):
    response = client.post("/api/audio/pitch", json={"file_id": uploaded["id"], "semitones": 99})
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "bad_pitch"

    response = client.post("/api/audio/join", json={"file_ids": ["not-a-file"]})
    assert response.status_code == 400

    response = client.get("/api/file/../../etc/passwd")
    assert response.status_code == 404

    response = client.post("/api/audio/effect", json={
        "file_id": uploaded["id"], "effects": [],
    })
    # Empty chains are rejected by the background task with a visible error.
    assert response.status_code == 202
    from conftest import wait_job
    job = wait_job(client, response.get_json()["job"]["id"])
    assert job["status"] == "failed"
    assert "effect" in (job["error"] or "").lower()

def test_recording_conversion_and_raw_upload(client, sample_wav):
    response = client.post(
        "/api/recording/convert",
        data={
            "file": (io.BytesIO(sample_wav), "browser-take.wav"),
            "format": "wav",
        },
        content_type="multipart/form-data",
    )
    assert response.status_code == 201, response.get_json()
    recording = response.get_json()["file"]
    assert recording["name"] == "browser-take.wav"
    assert recording["ext"] == "wav"
    assert recording["duration"] > 3.5
    assert recording["meta"]["recording"] is True
    audio, sample_rate = read_media(client, recording["id"])
    assert sample_rate == 44100
    assert audio.shape[1] > 0

    raw = client.post(
        "/api/upload/recording",
        data={"file": (io.BytesIO(sample_wav), "raw-take.wav")},
        content_type="multipart/form-data",
    )
    assert raw.status_code == 201
    assert raw.get_json()["file"]["ext"] == "wav"

def test_models_registry_settings_and_unknown_model(client, uploaded):
    models = client.get("/api/models")
    assert models.status_code == 200
    payload = models.get_json()
    assert payload["installed_count"] >= 0
    assert payload["model_directory"] == "models/demucs"
    assert payload["notice"]
    assert any(item["id"] == "htdemucs" for item in payload["models"])

    settings = client.get("/api/settings")
    assert settings.status_code == 200
    assert settings.get_json()["settings"]["max_upload_mb"] >= 10

    unknown = client.post("/api/vocal/remove", json={
        "file_id": uploaded["id"], "model": "does_not_exist",
    })
    assert unknown.status_code == 400
    assert unknown.get_json()["error"]["code"] == "unknown_model"
