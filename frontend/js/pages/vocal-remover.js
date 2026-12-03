import { api, runJob, ApiError } from '../api.js';
import {
  $, escapeHtml, icon, refreshIcons, toast, formatTime, formatDate,
  emptyState, notice, setButtonBusy, rangeFill,
} from '../ui.js';
import {
  createUploadZone, sourceFileCard, createPlayerSection, createTrackRow,
  JobPanel, createDownloadSection, modelRequiredCard, fillModelSelect, prettyRole,
} from '../components.js';
import { AudioEngine } from '../player.js';
import {
  appState, refreshModels, resolveInitialFile, navigateWithFile,
} from '../state.js';

export const meta = {
  id: 'vocal-remover',
  title: 'Vocal Remover',
  eyebrow: 'AI Separation',
  icon: 'mic-vocal',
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

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px">
          <span class="badge primary">${icon('sparkles')} AI powered</span>
          <span class="badge">CPU · local</span>
        </div>
        <h2>Vocal Remover</h2>
        <p>Separate a song into clean vocals and an instrumental using a real local AI model. Nothing is uploaded.</p>
      </div>
      <div class="actions">
        <a class="btn btn-sm btn-outline" href="#/stems">${icon('git-merge')} Need stems?</a>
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
              <div class="card-sub">The original is never modified and is always kept.</div>
            </div>
            <span class="badge">STEP 1</span>
          </div>
          <div data-source></div>
        </section>

        <div data-job></div>

        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('sparkles')} Separation result</h3>
            <span class="badge green" data-result-badge>Ready</span>
            <span class="muted" data-result-meta></span>
            <div class="actions">
              <button class="btn btn-xs btn-outline" type="button" data-new>${icon('plus')} New file</button>
            </div>
          </div>
          <div data-player></div>
          <div data-downloads></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:14px">${icon('sliders-horizontal')} Settings</div>
          <div class="control">
            <label class="control-label" for="vocal-model">AI model</label>
            <select class="select" id="vocal-model" data-model-select></select>
            <div class="hint-text" data-model-hint>Choose a verified local model.</div>
          </div>
          <div class="control">
            <span class="control-label">Export formats</span>
            <div class="chip-row" data-formats>
              <button class="chip active" type="button" data-format="wav">${icon('check')} WAV</button>
              <button class="chip active" type="button" data-format="mp3">${icon('check')} MP3</button>
              <button class="chip" type="button" data-format="flac">${icon('circle')} FLAC</button>
            </div>
            <div class="hint-text">WAV is included for lossless previews and ZIP archives.</div>
          </div>
          <div class="divider"></div>
          <button class="btn btn-primary btn-lg btn-block primary-action" type="button" data-process disabled>
            ${icon('wand-sparkles')} <span>Remove vocals</span>
          </button>
          <div class="action-hint">Runs on your CPU. A 4-minute song can take a few minutes.</div>
        </section>

        <div class="notice info">
          ${icon('shield-check')}
          <div><strong>Private by design.</strong> Files stay in this folder and outputs are saved under <span class="mono">output/</span>.</div>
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
    const model = models?.models?.find((item) => item.id === selectedModel);
    modelHint.textContent = model
      ? `${model.engine} · ${model.speed} on CPU · ${model.size_mb} MB`
      : 'No model installed.';
    updateProcessState();
  });

  root.querySelectorAll('[data-format]').forEach((button) => {
    button.addEventListener('click', () => {
      const format = button.dataset.format;
      if (formats.has(format) && formats.size > 1) formats.delete(format);
      else formats.add(format);
      if (format === 'wav' && !formats.has('wav')) formats.add('wav');
      button.classList.toggle('active', formats.has(format));
      const iconNode = button.querySelector('i');
      if (iconNode) iconNode.setAttribute('data-lucide', formats.has(format) ? 'check' : 'circle');
      refreshIcons();
    });
  });

  function updateProcessState() {
    const hasModel = Boolean(selectedModel) && Boolean(models?.models?.find((m) => m.id === selectedModel)?.installed);
    processButton.disabled = !file || !hasModel;
    const installed = (models?.models || []).filter((m) => m.installed);
    gateSlot.innerHTML = '';
    if (!installed.length) {
      gateSlot.appendChild(modelRequiredCard(models?.models || []));
    } else if (file && !hasModel) {
      gateSlot.innerHTML = '';
    }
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
      label: 'Drop a song to separate',
      hint: 'or click to choose an audio file',
      onFile: (uploaded) => setSource(uploaded),
    });
    sourceSlot.appendChild(zone.element);
    updateProcessState();
  }

  async function process() {
    if (!file || !selectedModel) return;
    cleanupPlayer();
    results.classList.add('hidden');
    setButtonBusy(processButton, true, 'Separating…');
    jobPanel.show('Preparing vocal removal');
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.vocalRemove({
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
      jobPanel.done('Vocals and instrumental are ready.');
      await showResult(job.result, file);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide();
        toast('Processing cancelled. No output files were created.', 'info');
      } else {
        jobPanel.error(error.message);
        toast(error.message, 'error', 'Vocal removal failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(processButton, false);
    }
  }

  async function showResult(result, sourceFile) {
    const files = result.files || [];
    const vocals = pickPreviewFile(result.roles?.vocals || files.filter((f) => f.meta?.role === 'vocals'));
    const instrumental = pickPreviewFile(result.roles?.instrumental || files.filter((f) => f.meta?.role === 'instrumental'));
    results.classList.remove('hidden');
    resultMeta.textContent = `${result.model || selectedModel} · ${formatTime(result.duration)} · ${result.elapsed_seconds ? `${Math.round(result.elapsed_seconds)}s` : 'done'}`;
    playerSlot.innerHTML = '<div class="skeleton" style="height:220px"></div>';
    downloadsSlot.innerHTML = '';
    try {
      engine = new AudioEngine();
      await engine.load([
        { id: vocals.id, url: vocals.media_url, name: vocals.name },
        { id: instrumental.id, url: instrumental.media_url, name: instrumental.name },
      ]);
      if (disposed) return;
      const section = createPlayerSection({
        engine,
        title: 'A/B preview',
        subtitle: 'Mute or solo a stem to hear the separation.',
      });
      playerSlot.replaceChildren(section.element);
      const trackRowsLocal = [
        createTrackRow({ file: vocals, label: 'Vocals', color: 'var(--pink)', engine, badge: 'Acapella', role: 'vocals' }),
        createTrackRow({ file: instrumental, label: 'Instrumental', color: 'var(--cyan)', engine, badge: 'Backing track', role: 'instrumental' }),
      ];
      trackRows = trackRowsLocal;
      for (const row of trackRowsLocal) section.tracksContainer.appendChild(row.element);
      section.tracksContainer.parentElement.querySelector('[data-track-count]')?.remove();
    } catch (error) {
      engine = null;
      playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message) + ' Use the downloads below.');
      refreshIcons();
    }
    const downloads = createDownloadSection(files, result.zip, { title: 'Download vocals or instrumental' });
    downloadsSlot.appendChild(downloads);
    root.querySelector('[data-result-badge]').textContent = 'Ready';
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Separation complete. Preview or download your files.', 'success');
  }

  function cleanupPlayer() {
    for (const row of trackRows) row.destroy();
    trackRows = [];
    if (engine) {
      engine.destroy();
      engine = null;
    }
    playerSlot.innerHTML = '';
  }

  processButton.addEventListener('click', process);
  root.querySelector('[data-new]').addEventListener('click', () => setSource(null));

  const initial = await resolveInitialFile(ctx.query || {});
  if (initial) setSource(initial);
  else showUploader();
  if (selectedModel) modelSelect.dispatchEvent(new Event('change'));
  else {
    modelHint.textContent = 'No model installed yet.';
    updateProcessState();
  }

  return () => {
    disposed = true;
    jobController?.abort();
    cleanupPlayer();
    jobPanel.hide();
  };
}

function pickPreviewFile(files) {
  if (!files?.length) throw new Error('The result did not contain the expected audio files.');
  return files.find((file) => file.ext === 'wav') || files.find((file) => file.ext === 'mp3') || files[0];
}
