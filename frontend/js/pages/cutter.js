import { api, runJob, ApiError } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatTime, setButtonBusy, notice,
  parseTimeInput, clamp,
} from '../ui.js';
import {
  createUploadZone, sourceFileCard, JobPanel, createDownloadSection,
  createPlayerSection, createTrackRow,
} from '../components.js';
import { AudioEngine } from '../player.js';
import { resolveInitialFile } from '../state.js';

export const meta = {
  id: 'cutter',
  title: 'Audio Cutter',
  eyebrow: 'Audio Tools',
  icon: 'scissors',
};

export async function render(root, ctx) {
  let file = null;
  let wavesurfer = null;
  let regions = null;
  let region = null;
  let duration = 0;
  let engine = null;
  let trackRow = null;
  let jobController = null;
  let currentJobId = null;
  let disposed = false;
  let syncing = false;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">Editor</span><span class="badge">Sample accurate</span></div>
        <h2>Audio Cutter</h2>
        <p>Drag the selection handles on the waveform, preview the range, then export only the part you need.</p>
      </div>
      <div class="actions"><a class="btn btn-sm btn-outline" href="#/joiner">${icon('git-merge')} Join clips instead</a></div>
    </div>

    <div class="tool-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('file-audio')} Source audio</div><div class="card-sub">Load a track, then drag across the waveform to select a region.</div></div>
            <span class="badge">STEP 1</span>
          </div>
          <div data-source></div>
        </section>

        <section class="card card-pad stack hidden" data-editor style="gap:12px">
          <div class="split">
            <div class="card-title">${icon('scissors')} Selection</div>
            <div class="badge" data-duration-badge>—</div>
          </div>
          <div class="cutter-stage">
            <div class="cutter-timeline" style="height:26px"></div>
            <div class="cutter-wave" style="min-height:140px"></div>
            <div class="cutter-legend tiny muted" style="display:flex;gap:14px;flex-wrap:wrap;padding:8px 8px 2px">
              <span>${icon('mouse-pointer-2')} Drag the purple region or its edges</span>
              <span>${icon('play')} Space to preview selection</span>
            </div>
          </div>
          <div class="time-fields">
            <label class="field"><span class="label">Start</span><input class="input" data-start type="text" inputmode="decimal" aria-label="Start time"></label>
            <label class="field"><span class="label">End</span><input class="input" data-end type="text" inputmode="decimal" aria-label="End time"></label>
            <label class="field"><span class="label">Length</span><input class="input" data-length type="text" readonly aria-label="Selection length"></label>
          </div>
          <div class="row-wrap">
            <button class="btn btn-sm btn-primary" type="button" data-preview>${icon('play')} Preview selection</button>
            <button class="btn btn-sm btn-outline" type="button" data-stop>${icon('square')} Stop</button>
            <button class="btn btn-sm btn-ghost" type="button" data-full>${icon('maximize-2')} Select all</button>
            <span class="grow"></span>
            <span class="tiny muted" data-play-state>Ready</span>
          </div>
        </section>

        <div data-job></div>

        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('scissors')} Cut result</h3>
            <span class="badge green">Ready</span>
            <span class="muted" data-result-meta></span>
          </div>
          <div data-player></div>
          <div data-downloads></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:14px">${icon('sliders-horizontal')} Export settings</div>
          <div class="control">
            <label class="control-label" for="cut-fade">Fade in / out <output data-fade-out>5 ms</output></label>
            <input type="range" id="cut-fade" min="0" max="500" step="1" value="5" data-fade>
            <div class="hint-text">A tiny fade prevents clicks at the cut boundary.</div>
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
          <button class="btn btn-primary btn-lg btn-block primary-action" type="button" data-process disabled>
            ${icon('scissors')} <span>Export selection</span>
          </button>
          <div class="action-hint">The source file is never modified.</div>
        </section>
        <div class="notice info">${icon('info')}<div>Type times as <span class="mono">m:ss.mmm</span> or total seconds. Drag new selections directly on the waveform.</div></div>
      </aside>
    </div>
  `;

  const sourceSlot = root.querySelector('[data-source]');
  const editor = root.querySelector('[data-editor]');
  const waveContainer = root.querySelector('.cutter-wave');
  const timelineContainer = root.querySelector('.cutter-timeline');
  const startInput = root.querySelector('[data-start]');
  const endInput = root.querySelector('[data-end]');
  const lengthInput = root.querySelector('[data-length]');
  const previewButton = root.querySelector('[data-preview]');
  const stopButton = root.querySelector('[data-stop]');
  const fullButton = root.querySelector('[data-full]');
  const playState = root.querySelector('[data-play-state]');
  const fadeInput = root.querySelector('[data-fade]');
  const fadeOut = root.querySelector('[data-fade-out]');
  const processButton = root.querySelector('[data-process]');
  const durationBadge = root.querySelector('[data-duration-badge]');
  const jobSlot = root.querySelector('[data-job]');
  const results = root.querySelector('[data-results]');
  const playerSlot = root.querySelector('[data-player]');
  const downloadsSlot = root.querySelector('[data-downloads]');
  const resultMeta = root.querySelector('[data-result-meta]');
  const formats = new Set(['wav', 'mp3']);

  const jobPanel = new JobPanel({
    onCancel: async () => { if (currentJobId) { try { await api.cancelJob(currentJobId); } catch (error) { toast(error.message, 'error'); } } },
  });
  jobSlot.appendChild(jobPanel.element);

  fadeInput.addEventListener('input', () => {
    fadeOut.textContent = `${fadeInput.value} ms`;
    fadeInput.style.setProperty('--fill', `${(Number(fadeInput.value) / 500) * 100}%`);
  });
  fadeOut.textContent = '5 ms';
  fadeInput.style.setProperty('--fill', '1%');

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

  function setSource(nextFile) {
    file = nextFile;
    sourceSlot.innerHTML = '';
    destroyEditor();
    results.classList.add('hidden');
    if (file) {
      sourceSlot.appendChild(sourceFileCard(file, { onClear: () => setSource(null), onReplace: showUploader }));
      editor.classList.remove('hidden');
      setupEditor(file);
    } else {
      showUploader();
      editor.classList.add('hidden');
    }
    processButton.disabled = true;
  }

  function showUploader() {
    file = null;
    sourceSlot.innerHTML = '';
    const zone = createUploadZone({
      label: 'Drop a song to cut',
      hint: 'or click to choose an audio file',
      onFile: setSource,
    });
    sourceSlot.appendChild(zone.element);
  }

  function destroyEditor() {
    try { wavesurfer?.destroy(); } catch { /* noop */ }
    wavesurfer = null;
    regions = null;
    region = null;
    duration = 0;
    waveContainer.innerHTML = '';
    timelineContainer.innerHTML = '';
  }

  function setupEditor(sourceFile) {
    if (!window.WaveSurfer?.regions) {
      waveContainer.innerHTML = notice('danger', 'Waveform editor unavailable', 'The local WaveSurfer assets did not load. Restart the app.');
      refreshIcons();
      return;
    }
    duration = Number(sourceFile.duration) || 0;
    durationBadge.textContent = formatTime(duration, { precise: true });
    startInput.value = formatTime(0, { precise: true });
    endInput.value = formatTime(duration, { precise: true });
    lengthInput.value = formatTime(duration, { precise: true });

    regions = window.WaveSurfer.regions.create({ dragSelection: { slop: 4 }, regionMinLength: 0.01 });
    const plugins = [regions];
    let timeline = null;
    if (window.WaveSurfer.timeline) {
      timeline = window.WaveSurfer.timeline.create({ container: timelineContainer, height: 24 });
      plugins.push(timeline);
    }
    try {
      wavesurfer = window.WaveSurfer.create({
        container: waveContainer,
        height: 132,
        waveColor: 'rgba(139,92,246,.55)',
        progressColor: 'rgba(34,211,238,.8)',
        cursorColor: 'rgba(255,255,255,.85)',
        cursorWidth: 2,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        normalize: true,
        plugins,
        minPxPerSec: 1,
      });
    } catch (error) {
      waveContainer.innerHTML = notice('danger', 'Waveform failed', escapeHtml(error.message));
      refreshIcons();
      return;
    }
    wavesurfer.on('ready', () => {
      if (disposed) return;
      duration = wavesurfer.getDuration() || duration;
      durationBadge.textContent = formatTime(duration, { precise: true });
      const regionObject = wavesurfer.addRegion({
        start: 0,
        end: Math.max(0.05, duration),
        color: 'rgba(139,92,246,.22)',
        drag: true,
        resize: true,
        minLength: 0.02,
      });
      region = regionObject;
      updateFieldsFromRegion();
      processButton.disabled = false;
      playState.textContent = 'Double-click or drag to make a selection';
    });
    wavesurfer.on('region-updated', (updated) => {
      if (!region || updated !== region) return;
      updateFieldsFromRegion();
    });
    wavesurfer.on('region-created', (created) => {
      if (!region || created === region) return;
      const previous = region;
      region = created;
      try { previous.remove(); } catch { /* noop */ }
      updateFieldsFromRegion();
    });
    wavesurfer.on('play', () => {
      playState.textContent = 'Playing selection…';
      previewButton.innerHTML = `${icon('pause')} Pause`;
      refreshIcons();
    });
    wavesurfer.on('pause', () => {
      playState.textContent = 'Paused';
      previewButton.innerHTML = `${icon('play')} Preview selection`;
      refreshIcons();
    });
    wavesurfer.on('finish', () => {
      playState.textContent = 'Ready';
      previewButton.innerHTML = `${icon('play')} Preview selection`;
      refreshIcons();
    });
    wavesurfer.on('error', (error) => {
      waveContainer.innerHTML = notice('danger', 'Could not load waveform', escapeHtml(String(error?.message || error)));
      refreshIcons();
    });
    try {
      wavesurfer.load(sourceFile.media_url);
    } catch (error) {
      waveContainer.innerHTML = notice('danger', 'Could not load waveform', escapeHtml(error.message));
      refreshIcons();
    }
  }

  function updateFieldsFromRegion() {
    if (!region || syncing) return;
    syncing = true;
    const start = clamp(Number(region.start), 0, duration);
    const end = clamp(Number(region.end), start, duration);
    startInput.value = formatTime(start, { precise: true });
    endInput.value = formatTime(end, { precise: true });
    lengthInput.value = formatTime(end - start, { precise: true });
    syncing = false;
  }

  function applyFieldsToRegion() {
    if (!region) return;
    const start = parseTimeInput(startInput.value);
    const end = parseTimeInput(endInput.value);
    if (start == null || end == null || end <= start) {
      toast('Enter a valid start and end time, with end after start.', 'warn');
      updateFieldsFromRegion();
      return;
    }
    const clampedStart = clamp(start, 0, duration);
    const clampedEnd = clamp(end, 0, duration);
    if (clampedEnd - clampedStart < 0.01) {
      toast('The selection must be at least 10 ms long.', 'warn');
      updateFieldsFromRegion();
      return;
    }
    syncing = true;
    region.update({ start: clampedStart, end: clampedEnd });
    syncing = false;
    updateFieldsFromRegion();
  }

  startInput.addEventListener('change', applyFieldsToRegion);
  endInput.addEventListener('change', applyFieldsToRegion);
  startInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') applyFieldsToRegion(); });
  endInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') applyFieldsToRegion(); });

  previewButton.addEventListener('click', () => {
    if (!wavesurfer || !region) return;
    if (wavesurfer.isPlaying()) {
      wavesurfer.pause();
    } else {
      wavesurfer.play(region.start, region.end);
    }
  });
  stopButton.addEventListener('click', () => {
    if (!wavesurfer) return;
    wavesurfer.pause();
    wavesurfer.seekTo(0);
    playState.textContent = 'Ready';
  });
  fullButton.addEventListener('click', () => {
    if (!region) return;
    region.update({ start: 0, end: duration });
    updateFieldsFromRegion();
  });

  function cleanupPlayer() {
    trackRow?.destroy(); trackRow = null;
    if (engine) { engine.destroy(); engine = null; }
    playerSlot.innerHTML = '';
  }

  async function process() {
    if (!file || !region) return;
    const start = Number(region.start);
    const end = Number(region.end);
    cleanupPlayer();
    results.classList.add('hidden');
    setButtonBusy(processButton, true, 'Exporting selection…');
    jobPanel.show('Cutting the selected range');
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.cut({
          file_id: file.id, start, end, fade_ms: Number(fadeInput.value),
          formats: Array.from(formats),
        }),
        {
          signal: jobController.signal,
          onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
        },
      );
      if (disposed) return;
      jobPanel.done('Your cut is ready.');
      await showResult(job.result);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide(); toast('Cut cancelled.', 'info');
      } else {
        jobPanel.error(error.message); toast(error.message, 'error', 'Cut failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(processButton, false);
    }
  }

  async function showResult(result) {
    results.classList.remove('hidden');
    resultMeta.textContent = `${formatTime(result.start, { precise: true })} → ${formatTime(result.end, { precise: true })} · ${formatTime(result.duration)}`;
    const files = result.files || [];
    const preview = files.find((f) => f.ext === 'wav') || files.find((f) => f.ext === 'mp3') || files[0];
    playerSlot.innerHTML = '<div class="skeleton" style="height:150px"></div>';
    downloadsSlot.innerHTML = '';
    if (preview) {
      try {
        engine = new AudioEngine();
        await engine.load([{ id: preview.id, url: preview.media_url, name: preview.name }]);
        if (disposed) return;
        const section = createPlayerSection({ engine, title: 'Cut preview', subtitle: 'Listen to the exported range.' });
        playerSlot.replaceChildren(section.element);
        trackRow = createTrackRow({ file: preview, label: 'Cut selection', color: 'var(--cyan)', engine, showMix: false });
        section.tracksContainer.appendChild(trackRow.element);
      } catch (error) {
        playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message));
        refreshIcons();
      }
    }
    downloadsSlot.appendChild(createDownloadSection(files, null, { title: 'Download cut audio' }));
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Cut exported.', 'success');
  }

  processButton.addEventListener('click', process);

  // Space plays/pauses the selection when focus is not in a field.
  const onKey = (event) => {
    if (event.code !== 'Space') return;
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag)) return;
    event.preventDefault();
    previewButton.click();
  };
  document.addEventListener('keydown', onKey);

  const initial = await resolveInitialFile(ctx.query || {});
  if (initial) setSource(initial);
  else {
    showUploader();
    editor.classList.add('hidden');
  }
  refreshIcons();

  return () => {
    disposed = true;
    document.removeEventListener('keydown', onKey);
    jobController?.abort();
    destroyEditor();
    cleanupPlayer();
  };
}
