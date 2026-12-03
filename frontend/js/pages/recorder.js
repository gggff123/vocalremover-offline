import { uploadRecording } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, notice, setButtonBusy, formatBytes,
  formatTime, fileCard, downloadFile,
} from '../ui.js';
import { navigateWithFile } from '../state.js';

export const meta = {
  id: 'recorder',
  title: 'Voice Recorder',
  eyebrow: 'Recording',
  icon: 'mic',
};

export async function render(root, ctx) {
  let stream = null;
  let recorder = null;
  let chunks = [];
  let mimeType = '';
  let recording = false;
  let paused = false;
  let startedAt = 0;
  let pausedAt = 0;
  let pausedTotal = 0;
  let timerId = null;
  let analyser = null;
  let audioContext = null;
  let sourceNode = null;
  let rafId = null;
  let blob = null;
  let blobUrl = null;
  let savedFile = null;
  let disposed = false;
  let takeDuration = 0;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">Microphone</span><span class="badge">Browser capture</span></div>
        <h2>Voice Recorder</h2>
        <p>Record vocals, ideas or a podcast take with your microphone. Audio is captured by the browser and saved to this computer only.</p>
      </div>
      <div class="actions"><a class="btn btn-sm btn-outline" href="#/karaoke">${icon('disc-3')} Karaoke recorder</a></div>
    </div>

    <div class="tool-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:14px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('mic')} Recording</div><div class="card-sub">Give the browser microphone permission when prompted.</div></div>
            <span class="badge" data-mic-state>Not started</span>
          </div>

          <div class="record-stage">
            <button class="record-orb" type="button" data-orb aria-label="Start recording">${icon('mic')}</button>
            <div class="record-timer" data-timer>0:00.0</div>
            <div class="record-status" data-status>Click the microphone to start</div>
            <canvas data-levels width="640" height="64" style="width:100%;max-width:640px;height:64px"></canvas>
            <div class="row-wrap" style="justify-content:center">
              <button class="btn btn-primary" type="button" data-record>${icon('circle')} Record</button>
              <button class="btn btn-outline" type="button" data-pause disabled>${icon('pause')} Pause</button>
              <button class="btn btn-outline" type="button" data-stop disabled>${icon('square')} Stop</button>
              <button class="btn btn-ghost" type="button" data-reset disabled>${icon('trash-2')} Discard</button>
            </div>
          </div>

          <div class="grid grid-2">
            <label class="field">
              <span class="label">Microphone</span>
              <select class="select" data-device><option value="">Default input</option></select>
            </label>
            <label class="field">
              <span class="label">Save recording as</span>
              <select class="select" data-format>
                <option value="wav">WAV · lossless</option>
                <option value="mp3">MP3 · 320 kbps</option>
                <option value="flac">FLAC · lossless compressed</option>
              </select>
            </label>
          </div>
          <div class="row-wrap">
            <button class="btn btn-sm btn-ghost" type="button" data-refresh-devices>${icon('refresh-cw')} Refresh microphones</button>
            <span class="grow"></span>
            <span class="tiny muted">${icon('shield-check')} Browser capture, no cloud</span>
          </div>
        </section>

        <section class="card card-pad stack hidden" data-preview style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('play')} Recording preview</div><div class="card-sub" data-preview-sub></div></div>
            <span class="badge amber">Unsaved</span>
          </div>
          <audio controls data-audio style="width:100%"></audio>
          <div class="row-wrap">
            <button class="btn btn-primary" type="button" data-save>${icon('save')} Save to library</button>
            <button class="btn btn-ghost" type="button" data-discard>${icon('x')} Discard take</button>
            <span class="grow"></span>
            <span class="tiny muted" data-save-progress></span>
          </div>
        </section>

        <section class="card card-pad stack hidden" data-saved style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('circle-check')} Saved recording</div><div class="card-sub">Use it in any tool or download it.</div></div>
            <span class="badge green">In library</span>
          </div>
          <div data-saved-card></div>
          <div class="row-wrap">
            <button class="btn btn-sm btn-outline" type="button" data-use="vocal-remover">${icon('mic-vocal')} Remove vocals</button>
            <button class="btn btn-sm btn-outline" type="button" data-use="effects">${icon('sliders-horizontal')} Effects</button>
            <button class="btn btn-sm btn-outline" type="button" data-use="studio">${icon('audio-lines')} Studio</button>
            <button class="btn btn-sm btn-ghost" type="button" data-karaoke>${icon('disc-3')} Use in karaoke</button>
            <span class="grow"></span>
            <button class="btn btn-sm btn-primary" type="button" data-download>${icon('download')} Download</button>
          </div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:12px">${icon('info')} Recording tips</div>
          <div class="stack" style="gap:10px">
            <div class="panel-soft"><div class="small"><strong>Input level</strong></div><div class="tiny muted" style="margin-top:2px">Aim for a strong signal without hitting the top of the meter. The meter is shown live above.</div></div>
            <div class="panel-soft"><div class="small"><strong>Clean takes</strong></div><div class="tiny muted" style="margin-top:2px">A quiet room and a close microphone beat expensive processing. Use Effects afterwards for fades or normalization.</div></div>
            <div class="panel-soft"><div class="small"><strong>Format</strong></div><div class="tiny muted" style="margin-top:2px">The browser records compressed WebM/OGG. Saving converts the take to WAV, MP3 or FLAC locally with FFmpeg.</div></div>
          </div>
        </section>
        <div class="notice info">${icon('shield-check')}<div>Microphone audio is captured in this tab. Nothing is sent anywhere except the local server at <span class="mono">127.0.0.1</span>.</div></div>
      </aside>
    </div>
  `;

  const timerEl = root.querySelector('[data-timer]');
  const statusEl = root.querySelector('[data-status]');
  const stateBadge = root.querySelector('[data-mic-state]');
  const orb = root.querySelector('[data-orb]');
  const recordButton = root.querySelector('[data-record]');
  const pauseButton = root.querySelector('[data-pause]');
  const stopButton = root.querySelector('[data-stop]');
  const resetButton = root.querySelector('[data-reset]');
  const deviceSelect = root.querySelector('[data-device]');
  const formatSelect = root.querySelector('[data-format]');
  const refreshButton = root.querySelector('[data-refresh-devices]');
  const preview = root.querySelector('[data-preview]');
  const previewAudio = root.querySelector('[data-audio]');
  const previewSub = root.querySelector('[data-preview-sub]');
  const saveButton = root.querySelector('[data-save]');
  const discardButton = root.querySelector('[data-discard]');
  const saveProgress = root.querySelector('[data-save-progress]');
  const savedSection = root.querySelector('[data-saved]');
  const savedCard = root.querySelector('[data-saved-card]');
  const levelsCanvas = root.querySelector('[data-levels]');
  const levelsCtx = levelsCanvas.getContext('2d');

  function setStatus(text, tone = '') {
    statusEl.textContent = text;
    statusEl.style.color = tone === 'live' ? 'var(--red)' : tone === 'warn' ? 'var(--amber)' : '';
  }

  function formatClock(seconds) {
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const tenths = Math.floor((seconds % 1) * 10);
    return `${minutes}:${String(secs).padStart(2, '0')}.${tenths}`;
  }

  function elapsed() {
    if (!recording) return paused ? (pausedAt - startedAt - pausedTotal) / 1000 : 0;
    const now = paused ? pausedAt : performance.now();
    return Math.max(0, (now - startedAt - pausedTotal) / 1000);
  }

  function paintTimer() {
    timerEl.textContent = formatClock(elapsed());
  }

  function startTimer() {
    stopTimer();
    timerId = setInterval(() => {
      paintTimer();
      if (recording && !paused && elapsed() >= 1800) {
        toast('Recording reached the 30 minute limit.', 'warn');
        stopRecording();
      }
    }, 100);
  }

  function stopTimer() {
    clearInterval(timerId);
    timerId = null;
  }

  function chooseMimeType() {
    if (!window.MediaRecorder) return '';
    const candidates = [
      'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus',
      'audio/ogg', 'audio/mp4',
    ];
    return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
  }

  function extensionFor(mime) {
    if (mime.includes('mp4')) return 'm4a';
    if (mime.includes('ogg')) return 'ogg';
    return 'webm';
  }

  async function loadDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((device) => device.kind === 'audioinput');
      const current = deviceSelect.value;
      deviceSelect.innerHTML = '<option value="">Default input</option>' + inputs.map((device, index) => `
        <option value="${escapeHtml(device.deviceId)}">${escapeHtml(device.label || `Microphone ${index + 1}`)}</option>
      `).join('');
      if (inputs.some((device) => device.deviceId === current)) deviceSelect.value = current;
    } catch {
      /* device labels may require permission */
    }
  }

  function teardownAudioGraph() {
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

  function drawLevels() {
    const width = levelsCanvas.width;
    const height = levelsCanvas.height;
    levelsCtx.clearRect(0, 0, width, height);
    levelsCtx.fillStyle = 'rgba(255,255,255,.07)';
    levelsCtx.fillRect(0, height / 2 - 0.5, width, 1);
    if (!analyser) return;
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(data);
    const bars = 72;
    const step = Math.max(1, Math.floor(data.length / bars));
    const barWidth = width / bars;
    let peak = 0;
    for (let index = 0; index < bars; index += 1) {
      let sum = 0;
      for (let offset = 0; offset < step; offset += 1) sum += data[index * step + offset] || 0;
      const value = sum / step / 255;
      peak = Math.max(peak, value);
      const barHeight = Math.max(2, value * (height - 6));
      const hue = 250 - value * 70;
      levelsCtx.fillStyle = `hsla(${hue}, 85%, ${55 + value * 18}%, ${0.5 + value * 0.5})`;
      levelsCtx.fillRect(index * barWidth + 1, height / 2 - barHeight / 2, Math.max(1, barWidth - 2), barHeight);
    }
    if (peak > 0.98) stateBadge.textContent = 'Clipping';
    else if (peak > 0.55) stateBadge.textContent = 'Good level';
    else if (recording) stateBadge.textContent = 'Recording';
  }

  function animationLoop() {
    drawLevels();
    if (analyser || recording) rafId = requestAnimationFrame(animationLoop);
  }

  async function configureStream() {
    const constraints = {
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
        sampleRate: 44100,
      },
      video: false,
    };
    if (deviceSelect.value) constraints.audio.deviceId = { exact: deviceSelect.value };
    const nextStream = await navigator.mediaDevices.getUserMedia(constraints);
    teardownAudioGraph();
    stream = nextStream;
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    sourceNode = audioContext.createMediaStreamSource(stream);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.72;
    sourceNode.connect(analyser);
    animationLoop();
    await loadDevices();
    return stream;
  }

  function resetTake() {
    blob = null;
    chunks = [];
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = null;
    previewAudio.removeAttribute('src');
    previewAudio.load();
    preview.classList.add('hidden');
    savedSection.classList.add('hidden');
    savedFile = null;
    timerEl.textContent = '0:00.0';
    recording = false;
    paused = false;
    pausedTotal = 0;
    startedAt = 0;
    pausedAt = 0;
    pauseButton.disabled = true;
    stopButton.disabled = true;
    resetButton.disabled = true;
    recordButton.disabled = false;
    recordButton.innerHTML = `${icon('circle')} Record`;
    orb.classList.remove('recording', 'paused');
    orb.innerHTML = icon('mic');
    setStatus('Click the microphone to start');
    stateBadge.textContent = 'Not started';
    refreshIcons();
  }

  async function startRecording() {
    if (recording) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('This browser does not support microphone capture.', 'error');
      return;
    }
    if (!window.MediaRecorder) {
      toast('This browser does not support MediaRecorder.', 'error');
      return;
    }
    resetTake();
    recordButton.disabled = true;
    setStatus('Requesting microphone…');
    try {
      await configureStream();
      mimeType = chooseMimeType();
      const options = mimeType ? { mimeType, audioBitsPerSecond: 128000 } : {};
      recorder = new MediaRecorder(stream, options);
      chunks = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = (event) => {
        toast(event.error?.message || 'The recorder reported an error.', 'error');
        stopRecording();
      };
      recorder.onstop = finalizeRecording;
      recorder.start(1000);
      recording = true;
      paused = false;
      pausedTotal = 0;
      startedAt = performance.now();
      pausedAt = 0;
      startTimer();
      paintTimer();
      recordButton.disabled = true;
      recordButton.innerHTML = `${icon('check')} Recording`;
      pauseButton.disabled = false;
      pauseButton.innerHTML = `${icon('pause')} Pause`;
      stopButton.disabled = false;
      resetButton.disabled = false;
      orb.classList.add('recording');
      setStatus('Recording…', 'live');
      stateBadge.textContent = 'Recording';
      autoStopTimer?.remove?.();
    } catch (error) {
      teardownAudioGraph();
      recording = false;
      recordButton.disabled = false;
      const message = error?.name === 'NotAllowedError'
        ? 'Microphone permission was denied. Allow it in the browser address bar and try again.'
        : error?.name === 'NotFoundError'
          ? 'No microphone was found. Check that one is connected and enabled.'
          : (error.message || 'Could not start the microphone.');
      setStatus(message, 'warn');
      toast(message, 'error', 'Microphone unavailable');
    }
  }

  function pauseRecording() {
    if (!recorder) return;
    if (!paused) {
      if (recorder.state === 'recording') recorder.pause();
      pausedAt = performance.now();
      paused = true;
      pauseButton.innerHTML = `${icon('play')} Resume`;
      orb.classList.add('paused');
      setStatus('Paused');
      stateBadge.textContent = 'Paused';
      refreshIcons();
    } else {
      pausedTotal += performance.now() - pausedAt;
      paused = false;
      if (recorder.state === 'paused') recorder.resume();
      pausedAt = 0;
      pauseButton.innerHTML = `${icon('pause')} Pause`;
      orb.classList.remove('paused');
      setStatus('Recording…', 'live');
      stateBadge.textContent = 'Recording';
      refreshIcons();
    }
  }

  function stopRecording() {
    if (!recorder) return;
    if (paused) {
      pausedTotal += performance.now() - pausedAt;
      paused = false;
      if (recorder.state === 'paused') recorder.resume();
    }
    if (recorder.state !== 'inactive') recorder.stop();
    takeDuration = elapsed();
    recording = false;
    paused = false;
    stopTimer();
    pauseButton.disabled = true;
    stopButton.disabled = true;
    setStatus('Finalizing recording…');
    teardownAudioGraph();
  }

  function finalizeRecording() {
    const type = mimeType || 'audio/webm';
    blob = new Blob(chunks, { type });
    if (!blob.size) {
      toast('The recording was empty. Check the microphone and try again.', 'error');
      resetTake();
      return;
    }
    blobUrl = URL.createObjectURL(blob);
    previewAudio.src = blobUrl;
    previewSub.textContent = `${extensionFor(type).toUpperCase()} · ${formatBytes(blob.size)} · ${formatClock(takeDuration)}`;
    preview.classList.remove('hidden');
    savedSection.classList.add('hidden');
    setStatus('Recording ready to save');
    stateBadge.textContent = 'Take ready';
    recordButton.disabled = false;
    recordButton.innerHTML = `${icon('circle')} New take`;
    resetButton.disabled = false;
    pauseButton.disabled = true;
    stopButton.disabled = true;
    commandButtonsState(true);
    refreshIcons();
    preview.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function commandButtonsState(enabled) {
    saveButton.disabled = !enabled;
  }

  async function saveRecording() {
    if (!blob) return;
    const format = formatSelect.value;
    setButtonBusy(saveButton, true, 'Saving locally…');
    saveProgress.textContent = 'Converting with FFmpeg…';
    try {
      const ext = extensionFor(mimeType || blob.type);
      const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-').replace('T', ' ');
      const file = await uploadRecording(blob, `Recording ${stamp}.${ext}`, format, (fraction) => {
        saveProgress.textContent = `Uploading to local server — ${Math.round(fraction * 100)}%`;
      });
      savedFile = file;
      savedCard.replaceChildren();
      const card = document.createElement('div');
      card.innerHTML = fileCard(file, { compact: false });
      savedCard.appendChild(card.firstElementChild);
      savedSection.classList.remove('hidden');
      preview.classList.add('hidden');
      setStatus('Saved to library');
      stateBadge.textContent = 'Saved';
      toast(`${file.name} saved to the local library.`, 'success', 'Recording saved');
      savedSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (error) {
      toast(error.message || 'Could not save the recording.', 'error', 'Save failed');
      saveProgress.textContent = '';
    } finally {
      setButtonBusy(saveButton, false);
      commandButtonsState(true);
    }
  }

  function discardTake() {
    resetTake();
    toast('Recording discarded. The saved library file, if any, is untouched.', 'info');
  }

  recordButton.addEventListener('click', startRecording);
  orb.addEventListener('click', () => {
    if (recording) stopRecording();
    else startRecording();
  });
  pauseButton.addEventListener('click', pauseRecording);
  stopButton.addEventListener('click', stopRecording);
  resetButton.addEventListener('click', () => {
    if (recording) stopRecording();
    else resetTake();
  });
  saveButton.addEventListener('click', saveRecording);
  discardButton.addEventListener('click', discardTake);
  refreshButton.addEventListener('click', async () => {
    refreshButton.disabled = true;
    try {
      await loadDevices();
      toast('Microphone list refreshed.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      refreshButton.disabled = false;
    }
  });
  deviceSelect.addEventListener('change', async () => {
    if (recording) return;
    if (stream) {
      try { await configureStream(); } catch (error) { toast(error.message, 'error'); }
    }
  });
  root.querySelectorAll('[data-use]').forEach((button) => {
    button.addEventListener('click', () => {
      if (savedFile) navigateWithFile(button.dataset.use, savedFile);
    });
  });
  root.querySelector('[data-karaoke]').addEventListener('click', () => {
    if (!savedFile) return;
    try {
      sessionStorage.setItem('vocalremover.karaokeVocal', JSON.stringify(savedFile));
    } catch { /* noop */ }
    window.location.hash = '#/karaoke';
  });
  root.querySelector('[data-download]').addEventListener('click', () => {
    if (savedFile) downloadFile(savedFile);
  });

  resetTake();
  await loadDevices();
  refreshIcons();

  return () => {
    disposed = true;
    stopTimer();
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { /* noop */ }
    }
    teardownAudioGraph();
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  };
}

