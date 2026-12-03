import { api, runJob, ApiError } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatTime, setButtonBusy,
  bindRange, rangeFill, notice,
} from '../ui.js';
import {
  createUploadZone, sourceFileCard, JobPanel, createDownloadSection,
  createPlayerSection, createTrackRow,
} from '../components.js';
import { AudioEngine } from '../player.js';
import { resolveInitialFile } from '../state.js';

export const meta = {
  id: 'pitch',
  title: 'Pitch Changer',
  eyebrow: 'Audio Tools',
  icon: 'music-2',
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
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">DSP</span><span class="badge">Pitch preserved timing</span></div>
        <h2>Pitch Changer</h2>
        <p>Transpose a song up or down without changing its length. Useful for vocal practice, key matching and remixes.</p>
      </div>
      <div class="actions"><a class="btn btn-sm btn-outline" href="#/speed">${icon('rabbit')} Change speed instead</a></div>
    </div>

    <div class="tool-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('file-audio')} Source audio</div><div class="card-sub">Choose a song or stem to transpose.</div></div>
            <span class="badge">STEP 1</span>
          </div>
          <div data-source></div>
        </section>
        <div data-job></div>
        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('music-2')} Shifted audio</h3>
            <span class="badge green" data-result-badge>Ready</span>
            <span class="muted" data-result-meta></span>
          </div>
          <div data-player></div>
          <div data-downloads></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:14px">${icon('sliders-horizontal')} Pitch shift</div>
          <div class="control">
            <div class="control-label"><span>Semitones</span><output data-pitch-out>0.0 st</output></div>
            <input type="range" min="-12" max="12" step="0.1" value="0" data-pitch>
            <div class="range-ticks"><span>-12</span><span>-6</span><span>0</span><span>+6</span><span>+12</span></div>
          </div>
          <div class="chip-row" style="margin-bottom:14px">
            <button class="chip" type="button" data-step="-12">-1 oct</button>
            <button class="chip" type="button" data-step="-5">-5</button>
            <button class="chip" type="button" data-step="-1">-1</button>
            <button class="chip" type="button" data-step="0">Reset</button>
            <button class="chip" type="button" data-step="1">+1</button>
            <button class="chip" type="button" data-step="5">+5</button>
            <button class="chip" type="button" data-step="12">+1 oct</button>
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
            ${icon('music-2')} <span>Apply pitch shift</span>
          </button>
          <div class="action-hint">Uses high-quality phase-vocoder time stretching.</div>
        </section>
        <div class="notice info">${icon('info')}<div><strong>Tip:</strong> a shift of +1 or -1 semitone is subtle; octave shifts are dramatic. Extreme settings can add artifacts.</div></div>
      </aside>
    </div>
  `;

  const sourceSlot = root.querySelector('[data-source]');
  const pitchInput = root.querySelector('[data-pitch]');
  const pitchOut = root.querySelector('[data-pitch-out]');
  const processButton = root.querySelector('[data-process]');
  const jobSlot = root.querySelector('[data-job]');
  const results = root.querySelector('[data-results]');
  const playerSlot = root.querySelector('[data-player]');
  const downloadsSlot = root.querySelector('[data-downloads]');
  const resultMeta = root.querySelector('[data-result-meta]');
  const formats = new Set(['wav', 'mp3']);
  let lastFiles = [];

  const jobPanel = new JobPanel({
    onCancel: async () => { if (currentJobId) { try { await api.cancelJob(currentJobId); } catch (error) { toast(error.message, 'error'); } } },
  });
  jobSlot.appendChild(jobPanel.element);

  const updatePitch = bindRange(pitchInput, pitchOut, (value) => `${value > 0 ? '+' : ''}${value.toFixed(1)} st`);
  root.querySelectorAll('[data-step]').forEach((button) => {
    button.addEventListener('click', () => {
      const step = Number(button.dataset.step);
      pitchInput.value = step === 0 ? '0' : String(step);
      updatePitch();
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
    if (file) {
      sourceSlot.appendChild(sourceFileCard(file, {
        onClear: () => setSource(null), onReplace: showUploader,
      }));
    } else showUploader();
    processButton.disabled = !file;
  }
  function showUploader() {
    file = null;
    sourceSlot.innerHTML = '';
    const zone = createUploadZone({
      label: 'Drop a song to transpose',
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
    const semitones = Number(pitchInput.value);
    cleanupPlayer();
    results.classList.add('hidden');
    setButtonBusy(processButton, true, 'Shifting pitch…');
    jobPanel.show(`Transposing ${semitones > 0 ? '+' : ''}${semitones.toFixed(1)} semitones`);
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.pitch({ file_id: file.id, semitones, formats: Array.from(formats) }),
        {
          signal: jobController.signal,
          onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
        },
      );
      if (disposed) return;
      lastFiles = job.result.files || [];
      jobPanel.done(`Pitch shifted by ${semitones > 0 ? '+' : ''}${semitones.toFixed(1)} semitones.`);
      await showResult(job.result, semitones);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide();
        toast('Pitch shift cancelled.', 'info');
      } else {
        jobPanel.error(error.message);
        toast(error.message, 'error', 'Pitch shift failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(processButton, false);
    }
  }

  async function showResult(result, semitones) {
    results.classList.remove('hidden');
    resultMeta.textContent = `${semitones > 0 ? '+' : ''}${semitones.toFixed(1)} st · ${formatTime(result.duration)}`;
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
          label: `${semitones > 0 ? '+' : ''}${semitones.toFixed(1)} semitones`,
          color: semitones < 0 ? 'var(--blue)' : 'var(--green)',
          engine,
          showMix: false,
        });
        section.tracksContainer.appendChild(trackRow.element);
      } catch (error) {
        playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message));
        refreshIcons();
      }
    }
    downloadsSlot.appendChild(createDownloadSection(files, null, { title: 'Download shifted audio' }));
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Pitch shift ready.', 'success');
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
