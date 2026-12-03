import { api, runJob, ApiError } from '../api.js';
import {
  escapeHtml, icon, refreshIcons, toast, formatTime, notice, setButtonBusy,
} from '../ui.js';
import {
  createUploadZone, sourceFileCard, createPlayerSection, createTrackRow,
  JobPanel, createDownloadSection, modelRequiredCard, fillModelSelect, prettyRole,
} from '../components.js';
import { AudioEngine } from '../player.js';
import { appState, refreshModels, resolveInitialFile } from '../state.js';

export const meta = {
  id: 'stems',
  title: 'Stem Splitter',
  eyebrow: 'AI Separation',
  icon: 'git-merge',
};

const STEM_META = {
  drums: { label: 'Drums', color: 'var(--pink)', badge: 'Rhythm' },
  bass: { label: 'Bass', color: 'var(--blue)', badge: 'Low end' },
  other: { label: 'Other', color: 'var(--primary-2)', badge: 'Instruments' },
  vocals: { label: 'Vocals', color: 'var(--cyan)', badge: 'Voice' },
  guitar: { label: 'Guitar', color: 'var(--amber)', badge: 'Experimental' },
  piano: { label: 'Piano', color: 'var(--green)', badge: 'Experimental' },
};

export async function render(root, ctx) {
  let file = null;
  let models = ctx.state.models || await refreshModels();
  let selectedModel = models?.default_model || '';
  let engine = null;
  let trackRows = [];
  let jobController = null;
  let currentJobId = null;
  let disposed = false;
  let lastResult = null;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px">
          <span class="badge primary">${icon('sparkles')} AI powered</span>
          <span class="badge">4 or 6 stems</span>
        </div>
        <h2>Stem Splitter</h2>
        <p>Split a track into drums, bass, vocals and more. Use the stems for remixing, karaoke, practice or the multitrack studio.</p>
      </div>
      <div class="actions">
        <a class="btn btn-sm btn-outline" href="#/vocal-remover">${icon('mic-vocal')} Just vocals?</a>
        <a class="btn btn-sm btn-ghost" href="#/models">${icon('brain-circuit')} Models</a>
      </div>
    </div>

    <div data-model-gate></div>

    <div class="tool-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div>
              <div class="card-title">${icon('file-audio')} Source audio</div>
              <div class="card-sub">Choose a song. All stems are rendered locally with AI.</div>
            </div>
            <span class="badge">STEP 1</span>
          </div>
          <div data-source></div>
        </section>

        <div data-job></div>

        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('layers')} Stem mix</h3>
            <span class="badge green">Ready</span>
            <span class="muted" data-result-meta></span>
            <div class="actions">
              <button class="btn btn-xs btn-outline" type="button" data-studio>${icon('audio-lines')} Open in Studio</button>
              <button class="btn btn-xs btn-ghost" type="button" data-new>${icon('plus')} New file</button>
            </div>
          </div>
          <div data-player></div>
          <div data-downloads></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:14px">${icon('sliders-horizontal')} Separation</div>
          <div class="control">
            <label class="control-label" for="stem-model">AI model</label>
            <select class="select" id="stem-model" data-model-select></select>
            <div class="hint-text" data-model-hint></div>
          </div>
          <div class="control">
            <span class="control-label">Export formats</span>
            <div class="chip-row" data-formats>
              <button class="chip active" type="button" data-format="wav">${icon('check')} WAV</button>
              <button class="chip active" type="button" data-format="mp3">${icon('check')} MP3</button>
              <button class="chip" type="button" data-format="flac">${icon('circle')} FLAC</button>
            </div>
            <div class="hint-text">A ZIP with every WAV stem is created automatically.</div>
          </div>
          <div class="divider"></div>
          <button class="btn btn-primary btn-lg btn-block primary-action" type="button" data-process disabled>
            ${icon('git-merge')} <span>Split into stems</span>
          </button>
          <div class="action-hint">6-source models add guitar and piano. Piano is experimental.</div>
        </section>

        <div class="notice info">
          ${icon('headphones')}
          <div><strong>Mix check.</strong> Mute or solo stems in the player. Summing all stems recreates the original mix closely.</div>
        </div>
      </aside>
    </div>
  `;

  const sourceSlot = root.querySelector('[data-source]');
  const modelSelect = root.querySelector('[data-model-select]');
  const modelHint = root.querySelector('[data-model-hint]');
  const processButton = root.querySelector('[data-process]');
  const results = root.querySelector('[data-results]');
  const playerSlot = root.querySelector('[data-player]');
  const downloadsSlot = root.querySelector('[data-downloads]');
  const jobSlot = root.querySelector('[data-job]');
  const gateSlot = root.querySelector('[data-model-gate]');
  const resultMeta = root.querySelector('[data-result-meta]');
  const formats = new Set(['wav', 'mp3']);

  const jobPanel = new JobPanel({
    onCancel: async () => {
      if (!currentJobId) return;
      try { await api.cancelJob(currentJobId); } catch (error) { toast(error.message, 'error'); }
    },
  });
  jobSlot.appendChild(jobPanel.element);

  fillModelSelect(modelSelect, models, selectedModel);
  modelSelect.addEventListener('change', () => {
    selectedModel = modelSelect.value;
    updateModelHint();
    updateProcessState();
  });

  root.querySelectorAll('[data-format]').forEach((button) => {
    button.addEventListener('click', () => {
      const format = button.dataset.format;
      if (formats.has(format) && formats.size > 1) formats.delete(format);
      else formats.add(format);
      if (format === 'wav') formats.add('wav');
      button.classList.toggle('active', formats.has(format));
      const iconNode = button.querySelector('i');
      if (iconNode) iconNode.setAttribute('data-lucide', formats.has(format) ? 'check' : 'circle');
      refreshIcons();
    });
  });

  function updateModelHint() {
    const model = models?.models?.find((item) => item.id === selectedModel);
    modelHint.textContent = model
      ? `${model.stems.length} stems · ${model.speed} · ${model.size_mb} MB`
      : 'No verified model installed.';
  }

  function updateProcessState() {
    const installedModels = (models?.models || []).filter((m) => m.installed);
    const hasModel = installedModels.some((m) => m.id === selectedModel);
    processButton.disabled = !file || !hasModel;
    gateSlot.innerHTML = '';
    if (!installedModels.length) gateSlot.appendChild(modelRequiredCard(models?.models || []));
  }

  function setSource(nextFile) {
    file = nextFile;
    sourceSlot.innerHTML = '';
    if (file) {
      sourceSlot.appendChild(sourceFileCard(file, {
        onClear: () => setSource(null),
        onReplace: () => showUploader(),
      }));
    } else {
      showUploader();
    }
    updateProcessState();
  }

  function showUploader() {
    file = null;
    sourceSlot.innerHTML = '';
    const zone = createUploadZone({
      label: 'Drop a song to split into stems',
      hint: 'or click to choose an audio file',
      onFile: setSource,
    });
    sourceSlot.appendChild(zone.element);
    updateProcessState();
  }

  async function process() {
    if (!file || !selectedModel) return;
    cleanupPlayer();
    lastResult = null;
    results.classList.add('hidden');
    setButtonBusy(processButton, true, 'Splitting stems…');
    jobPanel.show('Preparing stem separation');
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.splitStems({
          file_id: file.id,
          model: selectedModel,
          formats: Array.from(formats),
        }),
        {
          signal: jobController.signal,
          onUpdate: (update) => {
            currentJobId = update.id;
            jobPanel.update(update);
          },
        },
      );
      if (disposed) return;
      currentJobId = null;
      jobPanel.done('All stems are ready.');
      lastResult = job.result;
      await showResult(job.result);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide();
        toast('Stem splitting cancelled. No output files were created.', 'info');
      } else {
        jobPanel.error(error.message);
        toast(error.message, 'error', 'Stem splitting failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(processButton, false);
    }
  }

  async function showResult(result) {
    const stemNames = result.stems || Object.keys(result.roles || {});
    const tracks = [];
    for (const name of stemNames) {
      const roleFiles = result.roles?.[name] || [];
      const preview = pickPreviewFile(roleFiles);
      if (preview) tracks.push({ name, file: preview });
    }
    if (!tracks.length) {
      toast('The result did not include playable stems.', 'error');
      return;
    }
    results.classList.remove('hidden');
    resultMeta.textContent = `${result.model || selectedModel} · ${tracks.length} stems · ${formatTime(result.duration)}`;
    playerSlot.innerHTML = '<div class="skeleton" style="height:360px"></div>';
    downloadsSlot.innerHTML = '';
    try {
      engine = new AudioEngine();
      await engine.load(tracks.map(({ name, file: stem }) => ({
        id: stem.id, url: stem.media_url, name: stem.name,
      })));
      if (disposed) return;
      const section = createPlayerSection({
        engine,
        title: 'Stem mixer',
        subtitle: 'Mute or solo any stem. All stems share one timeline.',
      });
      playerSlot.replaceChildren(section.element);
      trackRows = tracks.map(({ name, file: stem }) => {
        const config = STEM_META[name] || { label: prettyRole(name), color: 'var(--primary)', badge: '' };
        return createTrackRow({
          file: stem,
          label: config.label,
          color: config.color,
          badge: config.badge,
          role: name,
          engine,
        });
      });
      for (const row of trackRows) section.tracksContainer.appendChild(row.element);
    } catch (error) {
      engine = null;
      playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message) + ' Download the stems below instead.');
      refreshIcons();
    }
    downloadsSlot.appendChild(createDownloadSection(result.files || [], result.zip, { title: 'Download stems' }));
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Stem split complete. Try the stem mixer.', 'success');
  }

  function cleanupPlayer() {
    for (const row of trackRows) row.destroy();
    trackRows = [];
    if (engine) { engine.destroy(); engine = null; }
    playerSlot.innerHTML = '';
  }

  processButton.addEventListener('click', process);
  root.querySelector('[data-new]').addEventListener('click', () => setSource(null));
  root.querySelector('[data-studio]').addEventListener('click', () => {
    if (!lastResult) return;
    const imports = [];
    for (const [name, files] of Object.entries(lastResult.roles || {})) {
      const preview = files.find((f) => f.ext === 'wav') || files.find((f) => f.ext === 'mp3');
      if (preview) imports.push({ ...preview, stem: name });
    }
    try {
      sessionStorage.setItem('vocalremover.studioImport', JSON.stringify(imports));
    } catch { /* noop */ }
    window.location.hash = '#/studio';
  });

  const initial = await resolveInitialFile(ctx.query || {});
  if (initial) setSource(initial);
  else showUploader();
  updateModelHint();
  updateProcessState();

  return () => {
    disposed = true;
    jobController?.abort();
    cleanupPlayer();
  };
}

function pickPreviewFile(files) {
  return files?.find((file) => file.ext === 'wav') || files?.find((file) => file.ext === 'mp3') || files?.[0] || null;
}
