import { api, runJob, ApiError } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatTime, setButtonBusy,
  bindRange, notice,
} from '../ui.js';
import {
  createUploadZone, sourceFileCard, JobPanel, createDownloadSection,
  createPlayerSection, createTrackRow,
} from '../components.js';
import { AudioEngine } from '../player.js';
import { resolveInitialFile } from '../state.js';

export const meta = {
  id: 'speed',
  title: 'Speed Changer',
  eyebrow: 'Audio Tools',
  icon: 'rabbit',
};

export async function render(root, ctx) {
  let file = null;
  let engine = null;
  let trackRow = null;
  let jobController = null;
  let currentJobId = null;
  let disposed = false;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">DSP</span><span class="badge">Two modes</span></div>
        <h2>Speed Changer</h2>
        <p>Slow a track down for practice or speed it up for a remix. Choose whether the pitch follows the tempo.</p>
      </div>
      <div class="actions"><a class="btn btn-sm btn-outline" href="#/pitch">${icon('music-2')} Change pitch instead</a></div>
    </div>

    <div class="tool-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('file-audio')} Source audio</div><div class="card-sub">Choose a song to speed up or slow down.</div></div>
            <span class="badge">STEP 1</span>
          </div>
          <div data-source></div>
        </section>
        <div data-job></div>
        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('rabbit')} Speed-changed audio</h3>
            <span class="badge green">Ready</span>
            <span class="muted" data-result-meta></span>
          </div>
          <div data-player></div>
          <div data-downloads></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:14px">${icon('sliders-horizontal')} Playback speed</div>
          <div class="control">
            <div class="control-label"><span>Speed</span><output data-speed-out>1.00×</output></div>
            <input type="range" min="0.5" max="2" step="0.01" value="1" data-speed>
            <div class="range-ticks"><span>0.5×</span><span>1×</span><span>1.5×</span><span>2×</span></div>
          </div>
          <div class="chip-row" style="margin-bottom:14px">
            <button class="chip" type="button" data-speed-preset="0.75">0.75×</button>
            <button class="chip" type="button" data-speed-preset="0.9">0.9×</button>
            <button class="chip" type="button" data-speed-preset="1">Reset</button>
            <button class="chip" type="button" data-speed-preset="1.1">1.1×</button>
            <button class="chip" type="button" data-speed-preset="1.25">1.25×</button>
            <button class="chip" type="button" data-speed-preset="1.5">1.5×</button>
          </div>
          <div class="control">
            <label class="switch" style="justify-content:space-between">
              <span>Keep original pitch</span>
              <input type="checkbox" data-preserve checked>
              <span class="track" aria-hidden="true"></span>
            </label>
            <div class="hint-text">On: time-stretch without changing key. Off: resampling, so pitch follows speed.</div>
          </div>
          <div class="control">
            <span class="control-label">Export</span>
            <div class="chip-row" data-formats>
              <button class="chip active" type="button" data-format="wav">${icon('check')} WAV</button>
              <button class="chip active" type="button" data-format="mp3">${icon('check')} MP3</button>
              <button class="chip" type="button" data-format="flac">${icon('circle')} FLAC</button>
            </div>
          </div>
          <div class="divider"></div>
          <button class="btn btn-primary btn-lg btn-block primary-action" type="button" data-process disabled>
            ${icon('rabbit')} <span>Apply speed change</span>
          </button>
          <div class="action-hint">Duration changes by the inverse of the speed.</div>
        </section>
        <div class="notice info">${icon('info')}<div>Slow practice works best around <strong>0.7×–0.9×</strong>. Extreme time-stretching can introduce smearing.</div></div>
      </aside>
    </div>
  `;

  const sourceSlot = root.querySelector('[data-source]');
  const speedInput = root.querySelector('[data-speed]');
  const speedOut = root.querySelector('[data-speed-out]');
  const preserveInput = root.querySelector('[data-preserve]');
  const processButton = root.querySelector('[data-process]');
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

  const updateSpeed = bindRange(speedInput, speedOut, (value) => `${value.toFixed(2)}×`);
  root.querySelectorAll('[data-speed-preset]').forEach((button) => {
    button.addEventListener('click', () => {
      speedInput.value = button.dataset.speedPreset;
      updateSpeed();
    });
  });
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
    if (file) sourceSlot.appendChild(sourceFileCard(file, { onClear: () => setSource(null), onReplace: showUploader }));
    else showUploader();
    processButton.disabled = !file;
  }
  function showUploader() {
    file = null;
    sourceSlot.innerHTML = '';
    const zone = createUploadZone({
      label: 'Drop a song to change speed',
      hint: 'or click to choose an audio file',
      onFile: setSource,
    });
    sourceSlot.appendChild(zone.element);
    processButton.disabled = true;
  }

  function cleanupPlayer() {
    trackRow?.destroy(); trackRow = null;
    if (engine) { engine.destroy(); engine = null; }
    playerSlot.innerHTML = '';
  }

  async function process() {
    if (!file) return;
    const rate = Number(speedInput.value);
    const preservePitch = preserveInput.checked;
    cleanupPlayer();
    results.classList.add('hidden');
    setButtonBusy(processButton, true, 'Changing speed…');
    jobPanel.show(`Applying ${rate.toFixed(2)}× speed`);
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.speed({
          file_id: file.id, rate, preserve_pitch: preservePitch,
          formats: Array.from(formats),
        }),
        {
          signal: jobController.signal,
          onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
        },
      );
      if (disposed) return;
      jobPanel.done('Speed change complete.');
      await showResult(job.result, rate, preservePitch);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide(); toast('Speed change cancelled.', 'info');
      } else {
        jobPanel.error(error.message); toast(error.message, 'error', 'Speed change failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(processButton, false);
    }
  }

  async function showResult(result, rate, preservePitch) {
    results.classList.remove('hidden');
    resultMeta.textContent = `${rate.toFixed(2)}× · ${preservePitch ? 'pitch preserved' : 'pitch follows speed'} · ${formatTime(result.duration)}`;
    const files = result.files || [];
    const preview = files.find((f) => f.ext === 'wav') || files.find((f) => f.ext === 'mp3') || files[0];
    playerSlot.innerHTML = '<div class="skeleton" style="height:160px"></div>';
    downloadsSlot.innerHTML = '';
    if (preview) {
      try {
        engine = new AudioEngine();
        await engine.load([{ id: preview.id, url: preview.media_url, name: preview.name }]);
        if (disposed) return;
        const section = createPlayerSection({ engine, title: 'Preview', subtitle: 'Listen before you download.' });
        playerSlot.replaceChildren(section.element);
        trackRow = createTrackRow({
          file: preview,
          label: `${rate.toFixed(2)}× speed`,
          color: rate < 1 ? 'var(--blue)' : 'var(--amber)',
          engine,
          showMix: false,
        });
        section.tracksContainer.appendChild(trackRow.element);
      } catch (error) {
        playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message));
        refreshIcons();
      }
    }
    downloadsSlot.appendChild(createDownloadSection(files, null, { title: 'Download changed audio' }));
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Speed change ready.', 'success');
  }

  processButton.addEventListener('click', process);

  const initial = await resolveInitialFile(ctx.query || {});
  if (initial) setSource(initial);
  else showUploader();
  refreshIcons();

  return () => {
    disposed = true;
    jobController?.abort();
    cleanupPlayer();
  };
}
