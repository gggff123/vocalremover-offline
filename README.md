# VocalRemover Offline

A free, private, CPU-powered audio studio for Windows. Vocal removal, stem
splitting, pitch and speed changes, key/BPM analysis, cutting, joining,
recording, karaoke mixing, a multitrack editor, effects and local AI model
management all run on your own computer.

There is no account, cloud upload, telemetry, advertising or subscription. The
server binds to `127.0.0.1` only. Source files are preserved; every process
creates new output files.

## Highlights

- **Real AI separation**: Demucs / HTDemucs-family models run locally on CPU.
- **No fake buttons**: every enabled action calls a real local API or Web Audio
  operation. Unavailable functionality reports an error rather than pretending.
- **14 pages**: Home, Vocal Remover, Stem Splitter, Pitch Changer, Speed Changer,
  Key & BPM Finder, Audio Cutter, Audio Joiner, Voice Recorder, Karaoke Recorder,
  Audio Studio, Audio Effects, Model Manager and Settings.
- **Explicit model downloads**: models are never fetched silently. Downloads and
  imports are verified with SHA-256 and a PyTorch reconstruction check before a
  model is marked installed.
- **Offline after setup**: the frontend libraries are vendored. After the Python
  packages, FFmpeg and any chosen AI model are installed, no internet connection
  is required.
- **Long jobs stay responsive**: CPU jobs run in a background worker with real
  progress, cancellation and model memory release.
- **Local library**: uploads, generated files, history and settings are stored in
  the project folder. Generated outputs are also kept in `output/`.

## Requirements

- Windows 10 or 11, 64-bit
- Python 3.11 or 3.12, 64-bit
- [uv](https://docs.astral.sh/uv/) for environment and package management
- Several GB of free disk space if you install AI models
- A CPU with AVX support is recommended; separation is CPU-intensive

The Python dependencies are pinned in `pyproject.toml` and `uv.lock`. PyTorch is
resolved from the CPU wheel index.

## Install on Windows

1. Install 64-bit Python 3.11 or 3.12 and enable "Add python.exe to PATH".
2. Double-click `install.bat`.

`install.bat`:

- finds Python 3.11/3.12
- installs `uv` for the current user if it is missing
- runs `uv sync --frozen`
- downloads FFmpeg/FFprobe into the gitignored `bin/` folder if they are missing
- verifies the Python packages

It does **not** download an AI model. Model downloads are always an explicit
action in the app.

## Run

Double-click `run.bat`, or run:

```powershell
.\.venv\Scripts\python.exe app.py
```

The app opens at <http://127.0.0.1:5000>. Keep the console window open while you
work. Press `Ctrl+C` to stop it.

To use a different port:

```powershell
$env:VOCALREMOVER_PORT = "5001"
.\.venv\Scripts\python.exe app.py
```

## First AI model

1. Open the app and go to **Model Manager**.
2. Download `htdemucs` (the recommended default) or import a local Demucs
   checkpoint and matching YAML file.
3. Wait for checksum verification and the PyTorch reconstruction test.
4. Vocal Remover and Stem Splitter can now use the model offline.

The model files live in `models/demucs/`. The installed-state record is
`models/installed.json`. Both are gitignored because of their size.

## Tools

| Page | What it does |
| --- | --- |
| Vocal Remover | Separates vocals and instrumental with a local AI model. |
| Stem Splitter | Produces drums, bass, vocals, other (and 6-stem variants where supported), with a ZIP. |
| Pitch Changer | Phase-vocoder pitch shift without changing duration. |
| Speed Changer | Time stretch with pitch preserved, or tape-style resampling. |
| Key & BPM Finder | Librosa key/tempo/beat estimation plus a manual tap-tempo helper. |
| Audio Cutter | WaveSurfer selection with time fields, fades and export. |
| Audio Joiner | Order files, add gaps or crossfades, export one file. |
| Voice Recorder | Browser MediaRecorder capture and local conversion to WAV/MP3/FLAC. |
| Karaoke Recorder | Plays a backing track, records a vocal take and mixes the two locally. |
| Audio Studio | Clip timeline with move, trim, split, duplicate, fades, gain, mute/solo and offline mix export. |
| Audio Effects | Real DSP chain: EQ, normalize, gain, fades, reverse, mono/stereo, silence removal and more. |
| Model Manager | Install, import, verify, choose default and delete local models. |
| Settings | Threads, segment/overlap, upload/duration limits, export defaults, cleanup and UI grid. |
| Home | Recent files, health status and links into the toolkit. |

## API

The frontend talks only to the local Flask API. The main endpoints are:

```text
GET    /api/health
GET    /api/models
POST   /api/models/install
POST   /api/models/import
DELETE /api/models/<model_id>
POST   /api/models/<model_id>/verify
POST   /api/models/default
POST   /api/vocal/remove
POST   /api/stems/split
POST   /api/audio/pitch
POST   /api/audio/speed
POST   /api/audio/analyze
POST   /api/audio/cut
POST   /api/audio/join
POST   /api/audio/effect
POST   /api/audio/convert
POST   /api/karaoke/mix
POST   /api/studio/mix
GET    /api/jobs/<job_id>
POST   /api/jobs/<job_id>/cancel
GET    /api/download/<file_id>
```

Processing endpoints return HTTP `202` with a background job. Poll
`/api/jobs/<job_id>` until `status` is `succeeded`, `failed` or `cancelled`.
Results contain public file descriptors with `media_url` and `download_url`.

Uploads are limited by extension, configured size and duration. The server
rejects non-local Host headers and cross-origin writes, sets a restrictive
Content-Security-Policy, and never treats uploaded files as executables.

## Project layout

```text
app.py                  Flask routes, security guards, Waitress entrypoint
config.py               paths, settings, FFmpeg lookup, CPU defaults
backend/
  audio_loader.py       FFmpeg/SoundFile decoding, probing, peaks
  separation.py         local Demucs inference
  model_manager.py      registry, download/import, verification, memory release
  job_manager.py        background worker, progress, cancellation
  tasks.py              job task definitions and result shapes
  audio_effects.py      DSP effects
  pitch.py, tempo.py    pitch and speed algorithms
  key_detector.py       Krumhansl-Kessler key estimation
  bpm_detector.py       Librosa tempo/beat tracking
  cutter.py, joiner.py  edit operations
  mixer.py              multitrack clip renderer
  recorder.py           recording conversion and karaoke mixing
  db.py                 SQLite file/job/history store
  audio_export.py       WAV/FLAC/MP3/OGG writers and public file records
frontend/
  index.html            app shell
  css/                  layout, components, responsive rules
  js/                   router, API client, player, waveform, page modules
  vendor/               vendored WaveSurfer and Lucide (no CDNs)
models/                 local model files (gitignored)
data/                   SQLite library and settings (gitignored)
output/                 exported audio (gitignored)
temp/                   uploads and short-lived job work (gitignored)
logs/                   local logs (gitignored)
tests/                  pytest suite with synthetic audio
install.bat             first-time setup
run.bat                 start at 127.0.0.1:5000
update.bat              refresh the uv environment
scripts/                setup helpers
```

## Tests

```powershell
uv run pytest
```

The suite creates synthetic stereo WAV files, uploads them through the real
Flask API, runs processing jobs and reopens the generated outputs with
SoundFile. It covers uploads, security guards, pitch, speed, effects, analysis,
cutting, joining, multitrack mixing, karaoke mixing, cleanup safety and DSP unit
behavior. Real-model vocal and stem tests run automatically when a verified
Demucs model is already installed; otherwise they are skipped. The tests never
download a model.

## CPU and performance notes

- Separation is the slow part. A short clip can take seconds; a full song can
  take several minutes on a laptop CPU. The UI shows progress and supports
  cancellation.
- Threads can be set in Settings. `0` means automatic (one core is left for the
  UI).
- Higher shifts and overlap improve quality slowly but use more CPU.
- Only one heavy job runs at a time so memory and fan noise stay predictable.
- Models are unloaded after each separation job to return memory.

## Offline and privacy

- No cloud calls, authentication, analytics, ads or telemetry.
- No CDNs: WaveSurfer and Lucide are vendored in `frontend/vendor/`.
- Waitress binds to `127.0.0.1`.
- Uploaded source files are never modified.
- Deleting an uploaded file removes only that upload; generated outputs are
  protected in `output/` and can be deleted from disk by the user.
- FFmpeg and model downloads happen only during explicit setup/model-install
  actions.

## Licensing and model weights

The application source is MIT licensed. See [LICENSE](LICENSE) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

**Important model-weight notice:** Demucs source code is MIT licensed, but the
upstream pretrained weight files have unclear licensing because of training-data
restrictions. They should be treated as research-use unless you have verified
the license for your jurisdiction and use case. This project does not grant a
license to third-party model weights. The Model Manager displays this notice
before downloads and imports.

## Limitations

- CPU-only by design; GPU acceleration is not implemented.
- Key and BPM values are estimates, not ground truth.
- Some source formats depend on FFmpeg being installed.
- Browser recording requires microphone permission and a working audio input.
- Very long files are intentionally limited by Settings to keep the local app
  responsive.

## License

MIT. See [LICENSE](LICENSE).
