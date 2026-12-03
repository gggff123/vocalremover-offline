import { api, runJob, ApiError, uploadRecording } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, notice, formatTime, setButtonBusy,
  bindRange, fileCard,
} from '../ui.js';
import {
  createUploadZone, sourceFileCard, JobPanel, createDownloadSection,
  createPlayerSection, createTrackRow,
} from '../components.js';
import { AudioEngine } from '../player.js';
import { resolveInitialFile } from '../state.js';

export const meta = {
  id: 'karaoke',
  title: 'Karaoke Recorder',
  eyebrow: 'Recording',
  icon: 'disc-3',
};

export async function render(root, ctx) {
  let instrumental = null;
  let vocal = null;
  let engine = null;
  let trackRows = [];
  let jobController = null;
  let currentJobId = null;
  let disposed = false;

  let stream = null;
  let recorder = null;
  let chunks = [];
  let mimeType = '';
  let recording = false;
  let recordStartedAt = 0;
  let recordTimer = null;
  let countdownTimer = null;
  let takeBlob = null;
  let takeUrl = null;
  let takeSeconds = 0;
  let analyser = null;
  let audioContext = null;
  let sourceNode = null;
  let rafId = null;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">Sing along</span><span class="badge">Synchronized capture</span></div>
        <h2>Karaoke Recorder</h2>
        <p>Load an instrumental, record your vocal take while it plays, then mix the two together locally with gain and offset controls.</p>
      </div>
      <div class="actions"><a class="btn btn-sm btn-outline" href="#/recorder">${icon('mic')} Voice recorder</a></div>
    </div>

    <div class="karaoke-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('headphones')} 1. Instrumental</div><div class="card-sub">Use a stem from the Vocal Remover, or any backing track.</div></div>
            <span class="badge">BACKING</span>
          </div>
          <div data-instrumental></div>
          <div class="row-wrap">
            <a class="btn btn-sm btn-ghost" href="#/vocal-remover">${icon('wand-sparkles')} Create an instrumental first</a>
            <span class="grow"></span>
            <span class="tiny muted">${icon('info')} Headphones reduce backing-track bleed into the microphone.</span>
          </div>
        </section>

        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('mic')} 2. Vocal take</div><div class="card-sub">Record a new take over the backing, or choose an existing recording.</div></div>
            <span class="badge" data-take-state>Ready</span>
          </div>

          <div class="record-stage" style="padding:22px 16px">
            <div class="record-timer" data-timer>0:00.0</div>
            <div class="record-status" data-record-status>Choose an instrumental to unlock recording.</div>
            <canvas data-levels width="620" height="54" style="width:100%;max-width:620px;height:54px"></canvas>
            <div class="row-wrap" style="justify-content:center">
              <button class="btn btn-primary" type="button" data-record disabled>${icon('circle')} Record take</button>
              <button class="btn btn-outline" type="button" data-stop disabled>${icon('square')} Stop</button>
              <label class="small muted row" style="gap:6px"><input type="checkbox" data-countdown checked> 3s countdown</label>
            </div>
          </div>

          <div class="row-wrap">
            <label class="small muted row" style="gap:6px"><input type="checkbox" data-playback checked> Play backing while recording</label>
            <span class="grow"></span>
            <button class="btn btn-sm btn-ghost" type="button" data-use-existing>${icon('folder-open')} Use an existing vocal file</button>
          </div>
          <div data-vocal-zone></div>
          <div class="hidden" data-vocal></div>
          <div class="hidden" data-upload-progress>
            <div class="progress" style="height:5px"><div class="progress-fill" data-upload-fill></div></div>
            <div class="tiny muted" data-upload-label style="margin-top:5px">Saving the take to the local library…</div>
          </div>
        </section>

        <div data-job></div>

        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('disc-3')} Karaoke mix</h3>
            <span class="badge green">Ready</span>
            <span class="muted" data-result-meta></span>
          </div>
          <div data-player></div>
          <div data-downloads></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:14px">${icon('sliders-horizontal')} Mix settings</div>
          <div class="control">
            <div class="control-label"><span>Vocal level</span><output data-voice-out>0 dB</output></div>
            <input type="range" min="-24" max="24" step="1" value="0" data-voice>
          </div>
          <div class="control">
            <div class="control-label"><span>Instrumental level</span><output data-inst-out>0 dB</output></div>
            <input type="range" min="-24" max="24" step="1" value="0" data-inst>
          </div>
          <div class="control">
            <div class="control-label"><span>Vocal offset</span><output data-offset-out>0 ms</output></div>
            <input type="range" min="-1000" max="1000" step="10" value="0" data-offset>
            <div class="hint-text">Positive values delay the vocal; negative values pull it earlier.</div>
          </div>
          <div class="control">
            <span class="control-label">Formats</span>
            <div class="chip-row" data-formats>
              <button class="chip active" type="button" data-format="wav">${icon('check')} WAV</button>
              <button class="chip active" type="button" data-format="mp3">${icon('check')} MP3</button>
              <button class="chip" type="button" data-format="flac">${icon('circle')} FLAC</button>
            </div>
          </div>
          <div class="divider"></div>
          <button class="btn btn-primary btn-lg btn-block primary-action" type="button" data-mix disabled>
            ${icon('disc-3')} <span>Mix karaoke track</span>
          </button>
          <div class="action-hint">Both inputs must be in the local library.</div>
        </section>
        <div class="notice warn">${icon('alert-circle')}<div><strong>Use headphones.</strong> Speakers will bleed the backing track into your vocal recording. The app cannot remove that.</div></div>
      </aside>
    </div>
  `;

  const instrumentalSlot = root.querySelector('[data-instrumental]');
  const vocalSlot = root.querySelector('[data-vocal]');
  const vocalZone = root.querySelector('[data-vocal-zone]');
  const timerEl = root.querySelector('[data-timer]');
  const recordStatus = root.querySelector('[data-record-status]');
  const takeState = root.querySelector('[data-take-state]');
  const recordButton = root.querySelector('[data-record]');
  const stopButton = root.querySelector('[data-stop]');
  const countdownInput = root.querySelector('[data-countdown]');
  const playbackInput = root.querySelector('[data-playback]');
  const useExistingButton = root.querySelector('[data-use-existing]');
  const uploadProgress = root.querySelector('[data-upload-progress]');
  const uploadFill = root.querySelector('[data-upload-fill]');
  const uploadLabel = root.querySelector('[data-upload-label]');
  const mixerButton = root.querySelector('[data-mix]');
  const jobSlot = root.querySelector('[data-job]');
  const results = root.querySelector('[data-results]');
  const playerSlot = root.querySelector('[data-player]');
  const downloadsSlot = root.querySelector('[data-downloads]');
  const resultMeta = root.querySelector('[data-result-meta]');
  const levelsCanvas = root.querySelector('[data-levels]');
  const levelsCtx = levelsCanvas.getContext('2d');
  const formats = new Set(['wav', 'mp3']);

  const jobPanel = new JobPanel({
    onCancel: async () => { if (currentJobId) { try { await api.cancelJob(currentJobId); } catch (error) { toast(error.message, 'error'); } } },
  });
  jobSlot.appendChild(jobPanel.element);

  bindRange(root.querySelector('[data-voice]'), root.querySelector('[data-voice-out]'), (v) => `${v > 0 ? '+' : ''}${v} dB`);
  bindRange(root.querySelector('[data-inst]'), root.querySelector('[data-inst-out]'), (v) => `${v > 0 ? '+' : ''}${v} dB`);
  bindRange(root.querySelector('[data-offset]'), root.querySelector('[data-offset-out]'), (v) => `${v > 0 ? '+' : ''}${v} ms`);

  root.querySelectorAll('[data-format]').forEach((button) => {
    button.addEventListener('click', () => {
      const format = button.dataset.format;
      if (formats.has(format) && formats.size > 1) formats.delete(format);
      else formats.add(format);
      if (format === 'wav') formats.add('wav');
      button.classList.toggle('active', formats.has(format));
      button.querySelector('i')?.setAttribute('data-lucide', formats.has(format) ? 'check' : 'circle');
      refreshIcons();
    });
  });

  function setInstrumental(file) {
    instrumental = file;
    instrumentalSlot.innerHTML = '';
    if (file) {
      instrumentalSlot.appendChild(makeBackingCard(file));
    } else {
      const zone = createUploadZone({
        label: 'Drop the instrumental or backing track',
        hint: 'or click to choose an audio file',
        compact: true,
        onFile: setInstrumental,
      });
      instrumentalSlot.appendChild(zone.element);
    }
    syncState();
  }

  function makeBackingCard(file) {
    const card = document.createElement('div');
    card.className = 'stack';
    card.style.gap = '9px';
    card.innerHTML = fileCard(file, {
      actions: `<button class="icon-btn" type="button" data-clear-backing aria-label="Change instrumental" title="Change instrumental">${icon('x')}</button>`,
    });
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = file.preview?.media_url || file.media_url;
    audio.style.width = '100%';
    audio.dataset.backingAudio = '';
    card.appendChild(audio);
    card.querySelector('[data-clear-backing]').addEventListener('click', () => setInstrumental(null));
    refreshIcons();
    return card;
  }

  function setVocal(file, { previewUrl = null } = {}) {
    vocal = file;
    vocalSlot.innerHTML = '';
    vocalSlot.classList.toggle('hidden', !file);
    if (file) {
      vocalSlot.innerHTML = fileCard(file, {
        actions: `<button class="icon-btn" type="button" data-clear-vocal aria-label="Remove vocal take">${icon('x')}</button>`,
      });
      vocalSlot.querySelector('[data-clear-vocal]').addEventListener('click', () => setVocal(null));
      if (previewUrl) {
        const takeAudio = document.createElement('audio');
        takeAudio.controls = true;
        takeAudio.src = previewUrl;
        takeAudio.style.width = '100%';
        vocalSlot.querySelector('.file-card')?.after(takeAudio);
      }
      takeState.textContent = 'Take ready';
      takeState.className = 'badge green';
    } else {
      takeState.textContent = 'No vocal';
      takeState.className = 'badge';
    }
    syncState();
  }

  function syncState() {
    const ready = Boolean(instrumental && vocal);
    recordButton.disabled = !instrumental || recording;
    mixerButton.disabled = !ready;
    if (!instrumental) recordStatus.textContent = 'Choose an instrumental to unlock recording.';
    else if (!recording) recordStatus.textContent = 'Instrumental ready. Record a take or choose an existing vocal.';
  }

  function getBackingAudio() {
    return instrumentalSlot.querySelector('[data-backing-audio]');
  }

  function drawLevels() {
    const width = levelsCanvas.width;
    const height = levelsCanvas.height;
    levelsCtx.clearRect(0, 0, width, height);
    levelsCtx.fillStyle = 'rgba(255,255,255,.07)';
    levelsCtx.fillRect(0, height / 2, width, 1);
    if (!analyser) return;
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(data);
    const bars = 64;
    const step = Math.max(1, Math.floor(data.length / bars));
    const barWidth = width / bars;
    for (let index = 0; index < bars; index += 1) {
      let sum = 0;
      for (let offset = 0; offset < step; offset += 1) sum += data[index * step + offset] || 0;
      const value = sum / step / 255;
      const barHeight = Math.max(2, value * (height - 5));
      levelsCtx.fillStyle = `hsla(${330 - value * 60}, 85%, ${54 + value * 16}%, ${0.45 + value * 0.55})`;
      levelsCtx.fillRect(index * barWidth + 1, height / 2 - barHeight / 2, Math.max(1, barWidth - 2), barHeight);
    }
  }

  function levelLoop() {
    drawLevels();
    if (analyser || recording) rafId = requestAnimationFrame(levelLoop);
  }

  function teardownMic() {
    cancelAnimationFrame(rafId);
    rafId = null;
    try { sourceNode?.disconnect(); } catch { /* noop */ }
    try { analyser?.disconnect(); } catch { /* noop */ }
    sourceNode = null;
    analyser = null;
    if (audioContext) {
      audioContext.close().catch(() => {});
      audioContext = null;
    }
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    levelsCtx.clearRect(0, 0, levelsCanvas.width, levelsCanvas.height);
  }

  function formatClock(seconds) {
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const tenths = Math.floor((seconds % 1) * 10);
    return `${minutes}:${String(secs).padStart(2, '0')}.${tenths}`;
  }

  function chooseMimeType() {
    if (!window.MediaRecorder) return '';
    return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
      .find((type) => MediaRecorder.isTypeSupported(type)) || '';
  }

  function extensionFor(mime) {
    if (mime.includes('mp4')) return 'm4a';
    if (mime.includes('ogg')) return 'ogg';
    return 'webm';
  }

  async function startTake() {
    if (!instrumental || recording) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      toast('This browser cannot record from the microphone.', 'error');
      return;
    }
    recordButton.disabled = true;
    recordStatus.textContent = 'Requesting microphone…';
    const backing = getBackingAudio();
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false, noiseSuppression: false,
          autoGainControl: false, channelCount: 1, sampleRate: 44100,
        },
        video: false,
      });
      audioContext = new (window.AudioContext || window.webkitAudioContext)();
      sourceNode = audioContext.createMediaStreamSource(stream);
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.7;
      sourceNode.connect(analyser);
      levelLoop();
      mimeType = chooseMimeType();
      recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 128000 } : undefined);
      chunks = [];
      recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
      recorder.onstop = finalizeTake;
      recorder.onerror = (event) => {
        toast(event.error?.message || 'Recorder error.', 'error');
        stopTake();
      };

      if (backing) {
        backing.pause();
        backing.currentTime = 0;
        backing.volume = 0.85;
      }
      const countdown = countdownInput.checked ? 3 : 0;
      const begin = async () => {
        try {
          if (playbackInput.checked && backing) {
            await backing.play();
          }
          recorder.start(1000);
          recording = true;
          recordStartedAt = performance.now();
          timerEl.textContent = '0:00.0';
          recordTimer = setInterval(() => {
            const seconds = (performance.now() - recordStartedAt) / 1000;
            timerEl.textContent = formatClock(seconds);
          }, 100);
          recordButton.disabled = true;
          stopButton.disabled = false;
          takeState.textContent = 'Recording';
          takeState.className = 'badge red';
          recordStatus.textContent = 'Recording your take…';
          if (backing) {
            backing.onended = () => {
              if (recording) stopTake();
            };
          }
        } catch (error) {
          toast(error.message || 'Could not start the backing track.', 'error');
          teardownMic();
          recordButton.disabled = false;
          syncState();
        }
      };
      if (countdown) {
        let remaining = countdown;
        recordStatus.textContent = `Starting in ${remaining}…`;
        countdownTimer = setInterval(() => {
          remaining -= 1;
          if (remaining > 0) {
            recordStatus.textContent = `Starting in ${remaining}…`;
          } else {
            clearInterval(countdownTimer);
            countdownTimer = null;
            begin();
          }
        }, 1000);
      } else {
        await begin();
      }
    } catch (error) {
      teardownMic();
      recordButton.disabled = false;
      syncState();
      const message = error?.name === 'NotAllowedError'
        ? 'Microphone permission was denied. Allow it in the address bar and try again.'
        : (error.message || 'Could not start recording.');
      recordStatus.textContent = message;
      toast(message, 'error', 'Microphone unavailable');
    }
  }

  function stopTake() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    const backing = getBackingAudio();
    if (backing) backing.pause();
    if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }
    if (!recorder) { recording = false; return; }
    if (recorder.state !== 'inactive') recorder.stop();
    recording = false;
    stopButton.disabled = true;
    recordStatus.textContent = 'Saving the take…';
    teardownMic();
  }

  async function finalizeTake() {
    takeSeconds = (performance.now() - recordStartedAt) / 1000;
    const type = mimeType || 'audio/webm';
    takeBlob = new Blob(chunks, { type });
    if (!takeBlob.size) {
      toast('The vocal take was empty. Try again and check the microphone.', 'error');
      recordStatus.textContent = 'Recording was empty.';
      recordButton.disabled = false;
      syncState();
      return;
    }
    if (takeUrl) URL.revokeObjectURL(takeUrl);
    takeUrl = URL.createObjectURL(takeBlob);
    timerEl.textContent = formatClock(takeSeconds);
    uploadProgress.classList.remove('hidden');
    uploadFill.style.width = '0%';
    uploadLabel.textContent = 'Converting the take to WAV on the local server…';
    takeState.textContent = 'Saving';
    takeState.className = 'badge amber';
    try {
      const file = await uploadRecording(
        takeBlob,
        `Karaoke vocal ${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.${extensionFor(type)}`,
        'wav',
        (fraction) => {
          uploadFill.style.width = `${Math.round(fraction * 100)}%`;
          uploadLabel.textContent = `Uploading to local server — ${Math.round(fraction * 100)}%`;
        },
      );
      if (disposed) return;
      uploadLabel.textContent = 'Take saved.';
      setVocal(file, { previewUrl: takeUrl });
      recordStatus.textContent = 'Take ready. Mix it with the instrumental.';
      toast('Vocal take saved locally.', 'success');
    } catch (error) {
      toast(error.message || 'Could not save the vocal take.', 'error', 'Save failed');
      recordStatus.textContent = 'Could not save the take.';
      takeState.textContent = 'Error';
      takeState.className = 'badge red';
    } finally {
      uploadProgress.classList.add('hidden');
      recordButton.disabled = false;
      syncState();
    }
  }

  function cleanupPlayer() {
    for (const row of trackRows) row.destroy();
    trackRows = [];
    if (engine) { engine.destroy(); engine = null; }
    playerSlot.innerHTML = '';
  }

  async function mix() {
    if (!instrumental || !vocal) return;
    cleanupPlayer();
    results.classList.add('hidden');
    setButtonBusy(mixerButton, true, 'Mixing karaoke…');
    jobPanel.show('Mixing vocal with instrumental');
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.karaokeMix({
          instrumental_file_id: instrumental.id,
          vocal_file_id: vocal.id,
          voice_gain_db: Number(root.querySelector('[data-voice]').value),
          instrumental_gain_db: Number(root.querySelector('[data-inst]').value),
          offset_ms: Number(root.querySelector('[data-offset]').value),
          formats: Array.from(formats),
        }),
        {
          signal: jobController.signal,
          onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
        },
      );
      if (disposed) return;
      jobPanel.done('Karaoke mix is ready.');
      await showResult(job.result);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide(); toast('Karaoke mix cancelled.', 'info');
      } else {
        jobPanel.error(error.message); toast(error.message, 'error', 'Mix failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(mixerButton, false);
    }
  }

  async function showResult(result) {
    results.classList.remove('hidden');
    resultMeta.textContent = `${formatTime(result.duration)} · local mix`;
    const mixed = pickPreview(result.roles?.mixed || []);
    const vocals = pickPreview(result.roles?.vocals || []);
    playerSlot.innerHTML = '<div class="skeleton" style="height:220px"></div>';
    downloadsSlot.innerHTML = '';
    if (mixed) {
      try {
        engine = new AudioEngine();
        const tracks = [{ id: mixed.id, url: mixed.media_url, name: mixed.name }];
        if (vocals) tracks.push({ id: vocals.id, url: vocals.media_url, name: vocals.name });
        await engine.load(tracks);
        if (disposed) return;
        const section = createPlayerSection({ engine, title: 'Karaoke preview', subtitle: 'Compare the mix and the isolated vocal.' });
        playerSlot.replaceChildren(section.element);
        trackRows = [
          createTrackRow({ file: mixed, label: 'Karaoke mix', color: 'var(--pink)', engine, badge: 'Mixed' }),
        ];
        if (vocals) {
          trackRows.push(createTrackRow({ file: vocals, label: 'Vocal take', color: 'var(--cyan)', engine, badge: 'Dry' }));
        }
        for (const row of trackRows) section.tracksContainer.appendChild(row.element);
      } catch (error) {
        playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message));
        refreshIcons();
      }
    }
    downloadsSlot.appendChild(createDownloadSection(result.files || [], null, { title: 'Download karaoke audio' }));
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Karaoke mix complete.', 'success');
  }

  recordButton.addEventListener('click', startTake);
  stopButton.addEventListener('click', stopTake);
  mixerButton.addEventListener('click', mix);
  useExistingButton.addEventListener('click', () => {
    vocalZone.innerHTML = '';
    const zone = createUploadZone({
      label: 'Drop an existing vocal recording',
      hint: 'or click to choose a WAV, MP3 or other audio file',
      compact: true,
      onFile: (file) => {
        vocalZone.innerHTML = '';
        setVocal(file);
      },
    });
    vocalZone.appendChild(zone.element);
  });

  let initial = await resolveInitialFile(ctx.query || {});
  let pendingVocal = null;
  try {
    const raw = sessionStorage.getItem('vocalremover.karaokeVocal');
    if (raw) {
      pendingVocal = JSON.parse(raw);
      sessionStorage.removeItem('vocalremover.karaokeVocal');
    }
  } catch { /* noop */ }
  if (initial) {
    setInstrumental(initial);
    instrumental = initial;
  } else {
    setInstrumental(null);
  }
  if (pendingVocal) setVocal(pendingVocal);
  syncState();
  refreshIcons();

  return () => {
    disposed = true;
    jobController?.abort();
    if (countdownTimer) clearInterval(countdownTimer);
    if (recordTimer) clearInterval(recordTimer);
    const backing = getBackingAudio();
    if (backing) { backing.pause(); backing.onended = null; }
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { /* noop */ }
    }
    teardownMic();
    if (takeUrl) URL.revokeObjectURL(takeUrl);
    cleanupPlayer();
  };
}

function pickPreview(files) {
  return files?.find((file) => file.ext === 'wav') || files?.find((file) => file.ext === 'mp3') || files?.[0] || null;
}

