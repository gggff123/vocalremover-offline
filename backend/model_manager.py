"""Local Demucs model registry, download, verification and loading.

Models are stored under models/demucs/ as the original .th checkpoints plus
the official bag YAML manifests. Demucs' own LocalRepo performs the checksum
check encoded in each filename (for example 955717e8-8726e21a.th).

No model is reported as installed until its files have been checksum-verified
and the checkpoint has been successfully reconstructed by PyTorch.
"""
from __future__ import annotations

import gc
import hashlib
import json
import shutil
import threading
import time
import zipfile
from pathlib import Path
from typing import Any, Callable

import config
from backend.errors import AppError, ConflictError, NotFoundError, ValidationError

MODEL_STORE = config.MODEL_DIR / "demucs"
STATE_PATH = config.MODEL_DIR / "installed.json"
STAGING_DIR = config.MODEL_DIR / ".staging"
DOWNLOAD_ROOT = "https://dl.fbaipublicfiles.com/demucs/"

_WEIGHTS_NOTICE = (
    "Demucs code is MIT licensed. The license of the pretrained weights is not "
    "clearly defined by the upstream project because of MUSDB/Meta training-data "
    "restrictions. Treat them as research-use unless you have verified otherwise."
)

REGISTRY: dict[str, dict[str, Any]] = {
    "htdemucs": {
        "name": "htdemucs",
        "title": "Hybrid Transformer Demucs",
        "description": "Balanced 4-stem model. The best default for most music on CPU.",
        "stems": ["drums", "bass", "other", "vocals"],
        "size_mb": 80.2,
        "speed": "Moderate",
        "quality": "High",
        "recommended": True,
        "engine": "Demucs HTDemucs",
        "requirements": "CPU friendly; about 1.5-3x track duration on a modern i3.",
        "weight_license": _WEIGHTS_NOTICE,
    },
    "htdemucs_ft": {
        "name": "htdemucs_ft",
        "title": "HT Demucs Fine-Tuned",
        "description": "Four fine-tuned models averaged together. Highest Demucs quality, roughly four times slower.",
        "stems": ["drums", "bass", "other", "vocals"],
        "size_mb": 321.0,
        "speed": "Slow",
        "quality": "Best",
        "recommended": False,
        "engine": "Demucs HTDemucs (ensemble)",
        "requirements": "Needs roughly 4x the htdemucs processing time and more RAM.",
        "weight_license": _WEIGHTS_NOTICE,
    },
    "htdemucs_6s": {
        "name": "htdemucs_6s",
        "title": "HT Demucs 6-Source",
        "description": "Adds guitar and piano stems. Vocals, drums, bass and other are also included. Piano is experimental.",
        "stems": ["drums", "bass", "other", "vocals", "guitar", "piano"],
        "size_mb": 52.4,
        "speed": "Moderate",
        "quality": "Good",
        "recommended": False,
        "engine": "Demucs HTDemucs 6-source",
        "requirements": "Guitar is usable; piano can contain bleed and artifacts.",
        "weight_license": _WEIGHTS_NOTICE,
    },
    "hdemucs_mmi": {
        "name": "hdemucs_mmi",
        "title": "Hybrid Demucs v3 (MMI)",
        "description": "The previous-generation hybrid model. Useful when its character suits the track better.",
        "stems": ["drums", "bass", "other", "vocals"],
        "size_mb": 159.7,
        "speed": "Moderate",
        "quality": "Good",
        "recommended": False,
        "engine": "Hybrid Demucs v3",
        "requirements": "Uses a 44-second segment and more memory than htdemucs.",
        "weight_license": _WEIGHTS_NOTICE,
    },
    "mdx_extra": {
        "name": "mdx_extra",
        "title": "MDX-Net Extra",
        "description": "MDX-Net-compatible spectrogram ensemble trained with extra data. Large download.",
        "stems": ["drums", "bass", "other", "vocals"],
        "size_mb": 638.6,
        "speed": "Slow",
        "quality": "High",
        "recommended": False,
        "engine": "MDX-Net (Demucs implementation)",
        "requirements": "About 640 MB of disk and high RAM use. CPU inference is slow.",
        "weight_license": _WEIGHTS_NOTICE,
    },
}

_cache_lock = threading.RLock()
_state_lock = threading.RLock()
_inference_lock = threading.RLock()
_loaded_model: Any = None
_loaded_model_id: str | None = None


# ---------------------------------------------------------------------------
# Manifest helpers
# ---------------------------------------------------------------------------

def _demucs_remote() -> Path:
    try:
        import demucs
        return Path(demucs.__file__).resolve().parent / "remote"
    except Exception as exc:  # noqa: BLE001
        raise AppError(
            "The Demucs package is missing. Run install.bat or `uv sync` first.",
            "demucs_missing", 500,
        ) from exc


def _parse_files_manifest() -> dict[str, str]:
    manifest = _demucs_remote() / "files.txt"
    if not manifest.is_file():
        raise AppError("The Demucs model manifest is missing.", "manifest_missing", 500)
    root = ""
    urls: dict[str, str] = {}
    for line in manifest.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("root:"):
            root = line.split(":", 1)[1].strip()
            continue
        signature = line.split("-", 1)[0]
        urls[signature] = DOWNLOAD_ROOT + root + line
    return urls


def _bag_data(model_id: str) -> dict[str, Any]:
    yaml_path = _demucs_remote() / f"{model_id}.yaml"
    if not yaml_path.is_file():
        raise NotFoundError(f"Unknown model: {model_id}")
    import yaml
    data = yaml.safe_load(yaml_path.read_text(encoding="utf-8")) or {}
    if not data.get("models"):
        raise AppError(f"The manifest for {model_id} is invalid.", "manifest_invalid", 500)
    return data


def _required_files(model_id: str) -> list[dict[str, Any]]:
    urls = _parse_files_manifest()
    bag = _bag_data(model_id)
    required: list[dict[str, Any]] = []
    for signature in bag["models"]:
        url = urls.get(signature)
        if not url:
            raise AppError(
                f"The model signature {signature} is not in the Demucs manifest.",
                "manifest_invalid", 500,
            )
        filename = url.rsplit("/", 1)[-1]
        expected = filename.rsplit("-", 1)[-1].replace(".th", "")
        required.append({
            "signature": signature,
            "filename": filename,
            "url": url,
            "expected_sha_prefix": expected,
            "path": MODEL_STORE / filename,
        })
    return required


def _read_state() -> dict[str, Any]:
    with _state_lock:
        if not STATE_PATH.is_file():
            return {"models": {}}
        try:
            data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("models"), dict):
                return data
        except (OSError, json.JSONDecodeError):
            pass
    return {"models": {}}


def _write_state(state: dict[str, Any]) -> None:
    with _state_lock:
        config.ensure_dirs()
        tmp = STATE_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
        tmp.replace(STATE_PATH)


def _stat_key(path: Path) -> list[int] | None:
    try:
        stat = path.stat()
        return [int(stat.st_size), int(stat.st_mtime_ns)]
    except OSError:
        return None


def _sha256(path: Path, limit: int | None = None) -> str:
    digest = hashlib.sha256()
    read = 0
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
            read += len(chunk)
            if limit and read >= limit:
                break
    return digest.hexdigest()


# ---------------------------------------------------------------------------
# Public status
# ---------------------------------------------------------------------------

def ensure_prepared() -> None:
    MODEL_STORE.mkdir(parents=True, exist_ok=True)
    STAGING_DIR.mkdir(parents=True, exist_ok=True)


def model_status(model_id: str) -> dict[str, Any]:
    if model_id not in REGISTRY:
        raise NotFoundError(f"Unknown model: {model_id}")
    info = REGISTRY[model_id]
    try:
        required = _required_files(model_id)
        yaml_path = MODEL_STORE / f"{model_id}.yaml"
        files_ok = yaml_path.is_file() and all(f["path"].is_file() for f in required)
    except AppError:
        required = []
        files_ok = False
        yaml_path = MODEL_STORE / f"{model_id}.yaml"
    state = _read_state()
    record = (state.get("models") or {}).get(model_id) or {}
    installed_bytes = 0
    signatures: list[dict[str, Any]] = []
    for item in required:
        exists = item["path"].is_file()
        size = item["path"].stat().st_size if exists else 0
        installed_bytes += size
        signatures.append({
            "signature": item["signature"],
            "filename": item["filename"],
            "expected_sha_prefix": item["expected_sha_prefix"],
            "present": exists,
            "size": size,
        })
    verified = bool(record.get("verified")) and files_ok
    if verified:
        recorded_files = record.get("files") or {}
        for item in required:
            expected_stat = recorded_files.get(item["filename"])
            if expected_stat != _stat_key(item["path"]):
                verified = False
                break
        if not yaml_path.is_file():
            verified = False
    installed = verified
    default_model = (config.load_settings().get("default_model") or "")
    return {
        "id": model_id,
        "name": info["name"],
        "title": info["title"],
        "description": info["description"],
        "engine": info["engine"],
        "stems": info["stems"],
        "size_mb": info["size_mb"],
        "speed": info["speed"],
        "quality": info["quality"],
        "recommended": info["recommended"],
        "requirements": info["requirements"],
        "weight_license": info["weight_license"],
        "files_present": files_ok,
        "installed": installed,
        "verified": verified,
        "verified_at": record.get("verified_at"),
        "installed_at": record.get("installed_at"),
        "downloaded_bytes": installed_bytes,
        "downloaded_mb": round(installed_bytes / (1024 * 1024), 1),
        "signatures": signatures,
        "is_default": model_id == default_model,
        "directory": "models/demucs",
    }


def list_models() -> dict[str, Any]:
    config.ensure_dirs()
    models = [model_status(model_id) for model_id in REGISTRY]
    installed = [m for m in models if m["installed"]]
    default = (config.load_settings().get("default_model") or "")
    if default not in {m["id"] for m in installed}:
        default = installed[0]["id"] if installed else ""
        if default:
            config.save_settings({"default_model": default})
    for model in models:
        model["is_default"] = model["id"] == default
    return {
        "models": models,
        "default_model": default,
        "installed_count": len(installed),
        "model_directory": "models/demucs",
        "notice": _WEIGHTS_NOTICE,
    }


def resolve_model(model_id: str | None = None) -> str:
    chosen = (model_id or config.load_settings().get("default_model") or "").strip()
    if not chosen:
        raise ConflictError(
            "No AI model is installed yet. Open Model Manager and install one first.",
            "model_required",
        )
    if chosen not in REGISTRY:
        raise ValidationError(f"Unknown model: {chosen}", "unknown_model")
    status = model_status(chosen)
    if not status["installed"]:
        if status["files_present"]:
            raise ConflictError(
                f"{status['title']} needs verification. Open Model Manager and verify it.",
                "model_unverified",
            )
        raise ConflictError(
            f"{status['title']} is not installed. Open Model Manager to download it.",
            "model_missing",
        )
    return chosen


def set_default(model_id: str) -> dict[str, Any]:
    status = model_status(model_id)
    if not status["installed"]:
        raise ConflictError("Install and verify the model before making it the default.",
                            "model_missing")
    config.save_settings({"default_model": model_id})
    return model_status(model_id)


# ---------------------------------------------------------------------------
# Download / install
# ---------------------------------------------------------------------------

def _download_file(url: str, destination: Path, expected_prefix: str,
                   progress: Callable[[int, int], None], cancel_check: Callable[[], None],
                   timeout: tuple[int, int] = (20, 90)) -> dict[str, Any]:
    import requests

    ensure_prepared()
    part = destination.with_suffix(destination.suffix + ".part")
    part.unlink(missing_ok=True)
    digest = hashlib.sha256()
    downloaded = 0
    total = 0
    last_report = 0.0
    try:
        with requests.get(url, stream=True, timeout=timeout,
                          headers={"User-Agent": "VocalRemoverOffline/1.0"}) as response:
            response.raise_for_status()
            total = int(response.headers.get("Content-Length") or 0)
            with part.open("wb") as handle:
                for chunk in response.iter_content(chunk_size=1024 * 256):
                    cancel_check()
                    if not chunk:
                        continue
                    handle.write(chunk)
                    digest.update(chunk)
                    downloaded += len(chunk)
                    now = time.monotonic()
                    if now - last_report > 0.2:
                        progress(downloaded, total)
                        last_report = now
        progress(downloaded, total or downloaded)
        actual = digest.hexdigest()
        if expected_prefix and not actual.startswith(expected_prefix):
            part.unlink(missing_ok=True)
            raise AppError(
                "The downloaded model failed checksum verification. The file was "
                "discarded. Try again or import the model manually.",
                "checksum_failed", 500,
            )
        part.replace(destination)
        return {
            "sha256": actual,
            "size": downloaded,
            "expected_prefix": expected_prefix,
        }
    except AppError:
        raise
    except Exception as exc:  # requests errors and filesystem errors
        part.unlink(missing_ok=True)
        raise AppError(
            f"Model download failed: {exc}. Check your internet connection and try again.",
            "download_failed", 502,
        ) from exc


def install_model(model_id: str, ctx: Any) -> dict[str, Any]:
    if model_id not in REGISTRY:
        raise ValidationError(f"Unknown model: {model_id}", "unknown_model")
    info = REGISTRY[model_id]
    ensure_prepared()
    required = _required_files(model_id)
    ctx.update(1, "Preparing", f"Preparing {info['title']}")
    total_expected = 0
    missing: list[dict[str, Any]] = []
    for item in required:
        if item["path"].is_file() and item["expected_sha_prefix"]:
            # A full hash is required: the checksum belongs to the whole file.
            digest = _sha256(item["path"])
            if not digest.startswith(item["expected_sha_prefix"]):
                item["path"].unlink(missing_ok=True)
        if not item["path"].is_file():
            missing.append(item)
    total_expected = int(info["size_mb"] * 1024 * 1024)

    # Ask the server for real sizes when possible (this is an explicit download).
    if missing:
        try:
            import requests
            for item in missing:
                head = requests.head(item["url"], timeout=20, allow_redirects=True)
                length = int(head.headers.get("Content-Length") or 0)
                if length > 0:
                    item["bytes"] = length
        except Exception:  # noqa: BLE001 - fall back to the registry estimate
            pass
        known_total = sum(int(item.get("bytes") or 0) for item in missing)
        if known_total > 0:
            total_expected = known_total

    completed = 0
    records: dict[str, dict[str, Any]] = {}
    for index, item in enumerate(missing, start=1):
        base = completed
        label = f"Downloading {info['title']} ({index}/{len(missing)})"

        def report(done: int, total: int, base: int = base, label: str = label,
                   index: int = index) -> None:
            if total_expected > 0:
                pct = 4 + 84 * min(1.0, (base + done) / total_expected)
            else:
                pct = 4 + 84 * (index - 1 + (done / total if total else 0.5)) / max(1, len(missing))
            ctx.update(pct, "Downloading", f"{label} — {done / (1024*1024):.1f} MB")

        record = _download_file(
            item["url"], item["path"], item["expected_sha_prefix"],
            report, ctx.check_cancelled,
        )
        completed += record["size"]
        records[item["filename"]] = record
        # Keep the progress bar monotonic even if Content-Length was missing.
        ctx.update(4 + 84 * (completed / total_expected if total_expected else index / len(missing)),
                   "Downloading", f"Downloaded {item['filename']}")

    # Copy the official bag manifest next to the checkpoints.
    yaml_source = _demucs_remote() / f"{model_id}.yaml"
    yaml_dest = MODEL_STORE / f"{model_id}.yaml"
    shutil.copy2(yaml_source, yaml_dest)

    for item in required:
        if item["filename"] not in records:
            records[item["filename"]] = {
                "sha256": _sha256(item["path"]),
                "size": item["path"].stat().st_size,
                "expected_prefix": item["expected_sha_prefix"],
            }

    ctx.update(90, "Verifying", "Checksums passed — verifying the model loads")
    sources = _verify_and_load(model_id)
    ctx.update(98, "Finalizing", "Saving model status")

    state = _read_state()
    state.setdefault("models", {})[model_id] = {
        "verified": True,
        "verified_at": db_timestamp(),
        "installed_at": db_timestamp(),
        "sources": sources,
        "files": {
            filename: _stat_key(MODEL_STORE / filename)
            for filename in records
        },
        "sha256": {
            filename: records[filename]["sha256"] for filename in records
        },
        "size": sum(record["size"] for record in records.values()),
    }
    _write_state(state)

    current_default = config.load_settings().get("default_model") or ""
    current_status = None
    if current_default:
        try:
            current_status = model_status(current_default)
        except NotFoundError:
            current_status = None
    if not current_default or not current_status or not current_status.get("installed"):
        config.save_settings({"default_model": model_id})
    gc.collect()
    return {
        "model": model_status(model_id),
        "message": f"{info['title']} installed and verified.",
    }


def db_timestamp() -> str:
    from backend.db import utc_now
    return utc_now()


# ---------------------------------------------------------------------------
# Verify / load
# ---------------------------------------------------------------------------

def _verify_and_load(model_id: str) -> list[str]:
    ensure_prepared()
    required = _required_files(model_id)
    yaml_path = MODEL_STORE / f"{model_id}.yaml"
    if not yaml_path.is_file():
        raise AppError("The model manifest is missing.", "model_incomplete", 500)
    for item in required:
        if not item["path"].is_file():
            raise AppError(
                f"Model file {item['filename']} is missing.", "model_incomplete", 500,
            )
        if item["expected_sha_prefix"]:
            digest = _sha256(item["path"])
            if not digest.startswith(item["expected_sha_prefix"]):
                raise AppError(
                    f"Checksum verification failed for {item['filename']}.",
                    "checksum_failed", 500,
                )
    try:
        from demucs.repo import AnyModelRepo, BagOnlyRepo, LocalRepo
        repo = LocalRepo(MODEL_STORE)
        bag_repo = BagOnlyRepo(MODEL_STORE, repo)
        any_repo = AnyModelRepo(repo, bag_repo)
        model = any_repo.get_model(model_id)
        model.eval()
        sources = list(getattr(model, "sources", []))
        if not sources:
            raise AppError("The model loaded but exposes no audio sources.",
                           "model_invalid", 500)
        del model
        gc.collect()
        return sources
    except AppError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise AppError(
            f"PyTorch could not load this model: {exc}", "model_load_failed", 500,
        ) from exc


def verify_model(model_id: str, ctx: Any | None = None) -> dict[str, Any]:
    status = model_status(model_id)
    if not status["files_present"]:
        raise ConflictError("The model files are not present. Download or import them first.",
                            "model_incomplete")
    if ctx:
        ctx.update(10, "Hashing", "Checking SHA-256 checksums")
    sources = _verify_and_load(model_id)
    required = _required_files(model_id)
    records = {
        item["filename"]: {
            "sha256": _sha256(item["path"]),
            "size": item["path"].stat().st_size,
            "expected_prefix": item["expected_sha_prefix"],
        }
        for item in required
    }
    state = _read_state()
    old = (state.get("models") or {}).get(model_id) or {}
    state.setdefault("models", {})[model_id] = {
        "verified": True,
        "verified_at": db_timestamp(),
        "installed_at": old.get("installed_at") or db_timestamp(),
        "sources": sources,
        "files": {name: _stat_key(MODEL_STORE / name) for name in records},
        "sha256": {name: records[name]["sha256"] for name in records},
        "size": sum(record["size"] for record in records.values()),
    }
    _write_state(state)
    return {"model": model_status(model_id), "message": "Model verified successfully."}


def delete_model(model_id: str) -> dict[str, Any]:
    if model_id not in REGISTRY:
        raise NotFoundError(f"Unknown model: {model_id}")
    state = _read_state()
    if model_id not in (state.get("models") or {}):
        raise ConflictError("This model is not installed by the app.", "not_installed")
    del state["models"][model_id]
    _write_state(state)

    # Only delete checkpoints not referenced by another installed bag manifest.
    keep_signatures: set[str] = set()
    for other_id in state.get("models", {}):
        try:
            keep_signatures.update(f["signature"] for f in _required_files(other_id))
        except AppError:
            continue
    try:
        required = _required_files(model_id)
    except AppError:
        required = []
    for item in required:
        if item["signature"] not in keep_signatures:
            item["path"].unlink(missing_ok=True)
    (MODEL_STORE / f"{model_id}.yaml").unlink(missing_ok=True)

    default = config.load_settings().get("default_model") or ""
    remaining = [
        m["id"] for m in (model_status(mid) for mid in REGISTRY) if m["installed"]
    ]
    if default == model_id or default not in remaining:
        config.save_settings({"default_model": remaining[0] if remaining else ""})
    return {"deleted": model_id, "default_model": config.load_settings().get("default_model")}


# ---------------------------------------------------------------------------
# Import
# ---------------------------------------------------------------------------

def import_model(model_id: str, uploads: list[tuple[str, Path]],
                 ctx: Any | None = None) -> dict[str, Any]:
    """Import official Demucs checkpoint files for a registry model.

    Files must be named like the upstream checkpoints (signature-checksum.th),
    or a ZIP containing those files. The matching official YAML is installed
    from the bundled Demucs package, then everything is verified.
    """
    if model_id not in REGISTRY:
        raise ValidationError("Choose which model you are importing.", "unknown_model")
    ensure_prepared()
    required = _required_files(model_id)
    by_signature = {item["signature"]: item for item in required}
    found: dict[str, Path] = {}

    for original_name, stored_path in uploads:
        name = Path(original_name).name.lower()
        path = Path(stored_path)
        if name.endswith(".zip"):
            try:
                with zipfile.ZipFile(path) as archive:
                    for member in archive.infolist():
                        if member.is_dir():
                            continue
                        member_name = Path(member.filename).name
                        if not member_name.lower().endswith(".th"):
                            continue
                        signature = member_name.split("-", 1)[0].split(".")[0]
                        if signature not in by_signature:
                            continue
                        target = STAGING_DIR / f"{signature}-{uuid_hex()}.th"
                        with archive.open(member) as source, target.open("wb") as dest:
                            shutil.copyfileobj(source, dest)
                        found[signature] = target
            except zipfile.BadZipFile as exc:
                raise ValidationError("The ZIP archive is invalid.", "bad_import") from exc
            continue
        if name.endswith(".th"):
            signature = Path(name).stem.split("-", 1)[0]
            if signature in by_signature:
                found[signature] = path

    if not found:
        raise ValidationError(
            "No matching .th model checkpoints were found. Select the official "
            "Demucs checkpoint files for this model, or a ZIP of them.",
            "bad_import",
        )
    missing = [item["filename"] for item in required if item["signature"] not in found]
    if missing:
        raise ValidationError(
            "Some required checkpoint files are missing: " + ", ".join(missing),
            "import_incomplete",
        )

    if ctx:
        ctx.update(20, "Importing", "Copying checkpoints into the local model store")
    for signature, source in found.items():
        item = by_signature[signature]
        if source.resolve() != item["path"].resolve():
            shutil.copy2(source, item["path"])
    shutil.copy2(_demucs_remote() / f"{model_id}.yaml", MODEL_STORE / f"{model_id}.yaml")

    if ctx:
        ctx.update(60, "Verifying", "Verifying imported checksums and model structure")
    sources = _verify_and_load(model_id)
    records = {
        item["filename"]: {
            "sha256": _sha256(item["path"]),
            "size": item["path"].stat().st_size,
            "expected_prefix": item["expected_sha_prefix"],
        }
        for item in required
    }
    state = _read_state()
    now = db_timestamp()
    state.setdefault("models", {})[model_id] = {
        "verified": True,
        "verified_at": now,
        "installed_at": now,
        "imported": True,
        "sources": sources,
        "files": {name: _stat_key(MODEL_STORE / name) for name in records},
        "sha256": {name: records[name]["sha256"] for name in records},
        "size": sum(record["size"] for record in records.values()),
    }
    _write_state(state)
    if not config.load_settings().get("default_model"):
        config.save_settings({"default_model": model_id})
    return {"model": model_status(model_id), "message": f"{REGISTRY[model_id]['title']} imported and verified."}


def uuid_hex() -> str:
    import uuid
    return uuid.uuid4().hex


def cleanup_staging() -> None:
    if STAGING_DIR.exists():
        shutil.rmtree(STAGING_DIR, ignore_errors=True)
    STAGING_DIR.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# Loading for inference
# ---------------------------------------------------------------------------

def load_for_inference(model_id: str | None = None) -> tuple[Any, list[str], str]:
    """Load a verified model. Caller must call unload_model() when finished."""
    global _loaded_model, _loaded_model_id
    model_id = resolve_model(model_id)
    with _inference_lock:
        if _loaded_model is not None and _loaded_model_id == model_id:
            return _loaded_model, list(getattr(_loaded_model, "sources", [])), model_id
        unload_model()
        ensure_prepared()
        required = _required_files(model_id)
        for item in required:
            if not item["path"].is_file():
                raise AppError("A required model file is missing.", "model_incomplete", 500)
        try:
            from demucs.repo import AnyModelRepo, BagOnlyRepo, LocalRepo
            repo = LocalRepo(MODEL_STORE)
            bag_repo = BagOnlyRepo(MODEL_STORE, repo)
            any_repo = AnyModelRepo(repo, bag_repo)
            model = any_repo.get_model(model_id)
            model.eval()
        except Exception as exc:  # noqa: BLE001
            raise AppError(
                f"The model could not be loaded: {exc}", "model_load_failed", 500,
            ) from exc
        set_model_threads()
        _loaded_model = model
        _loaded_model_id = model_id
        return model, list(getattr(model, "sources", [])), model_id


def unload_model() -> None:
    global _loaded_model, _loaded_model_id
    with _inference_lock:
        if _loaded_model is not None:
            _loaded_model = None
            _loaded_model_id = None
            gc.collect()
            try:
                import torch
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:  # noqa: BLE001
                pass


def set_model_threads() -> None:
    import torch
    torch.set_num_threads(config.effective_threads())
    try:
        torch.set_num_interop_threads(max(1, min(4, config.effective_threads())))
    except RuntimeError:
        # Can only be set once per process; ignore if Torch already initialized.
        pass


def model_segment(model_id: str, configured: int) -> int:
    """MDX bags require a larger segment; HTDemucs supports up to ~7.8s."""
    if model_id.startswith("mdx"):
        return max(10, int(configured))
    return max(3, min(8, int(configured)))


def installed_models() -> list[dict[str, Any]]:
    return [m for m in list_models()["models"] if m["installed"]]
