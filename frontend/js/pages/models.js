import {
  api, runJob, waitForJob, uploadModelFiles, ApiError,
} from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatBytes, formatDate, setButtonBusy,
  notice, openModal, confirmDialog, clamp,
} from '../ui.js';
import { JobPanel } from '../components.js';
import { appState, refreshModels } from '../state.js';

export const meta = {
  id: 'models',
  title: 'Model Manager',
  eyebrow: 'AI Engine',
  icon: 'brain-circuit',
};

export async function render(root, ctx) {
  let data = ctx.state.models || await refreshModels();
  let models = data?.models || [];
  let busy = false;
  let jobController = null;
  let currentJobId = null;
  let disposed = false;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">Local AI</span><span class="badge">Explicit downloads</span></div>
        <h2>Model Manager</h2>
        <p>Download or import AI checkpoints once, verify them, and use them offline forever. No model is downloaded silently.</p>
      </div>
      <div class="actions">
        <button class="btn btn-sm btn-outline" type="button" data-import-open>${icon('folder-open')} Import files</button>
        <a class="btn btn-sm btn-ghost" href="#/settings">${icon('settings-2')} Threads</a>
      </div>
    </div>

    <div class="stat-grid" style="margin-bottom:18px">
      <div class="stat"><div class="stat-icon">${icon('hard-drive')}</div><div><div class="stat-label">Installed</div><div class="stat-value" data-stat-installed>—</div><div class="stat-sub">verified models</div></div></div>
      <div class="stat"><div class="stat-icon cyan">${icon('database')}</div><div><div class="stat-label">On disk</div><div class="stat-value" data-stat-disk>—</div><div class="stat-sub">model checkpoints</div></div></div>
      <div class="stat"><div class="stat-icon green">${icon('cpu')}</div><div><div class="stat-label">Engine</div><div class="stat-value">CPU</div><div class="stat-sub">PyTorch</div></div></div>
      <div class="stat"><div class="stat-icon amber">${icon('shield-check')}</div><div><div class="stat-label">Verification</div><div class="stat-value">SHA-256</div><div class="stat-sub">+ load check</div></div></div>
    </div>

    <div data-job></div>

    <div class="split" style="margin-bottom:12px">
      <div>
        <h3 style="display:flex;align-items:center;gap:8px">${icon('brain-circuit')} Available models</h3>
        <div class="muted small" style="margin-top:3px">The first install needs internet. Afterwards, all inference is offline.</div>
      </div>
      <div class="row-wrap">
        <button class="chip active" type="button" data-filter="all">All</button>
        <button class="chip" type="button" data-filter="installed">Installed</button>
        <button class="chip" type="button" data-filter="small">Under 200 MB</button>
      </div>
    </div>

    <div class="model-grid" data-models></div>

    <div class="grid grid-2" style="margin-top:18px;align-items:start">
      <section class="card card-pad stack" style="gap:10px">
        <div class="card-title">${icon('folder-open')} Import an existing checkpoint</div>
        <p class="small muted">Already have the official Demucs model files? Import the exact <span class="mono">.th</span> checkpoints or a ZIP containing them. Imported files are checksum-verified with the same rules as downloads.</p>
        <div class="form-grid">
          <label class="field"><span class="label">Model</span><select class="select" data-import-model></select></label>
          <label class="field"><span class="label">Checkpoint files</span><input class="input" type="file" accept=".th,.zip" multiple data-import-files></label>
        </div>
        <div class="row-wrap">
          <button class="btn btn-sm btn-primary" type="button" data-import>${icon('upload-cloud')} Import & verify</button>
          <span class="grow"></span>
          <span class="tiny muted" data-import-status>No import running.</span>
        </div>
        <div class="hint-text">Do not rename checkpoint files. The app matches them to the official manifest by filename and SHA-256 checksum.</div>
      </section>

      <section class="card card-pad stack" style="gap:10px">
        <div class="card-title">${icon('info')} Storage & licenses</div>
        <dl class="kv">
          <dt>Model folder</dt><dd class="mono">models/demucs</dd>
          <dt>Manifest</dt><dd>Demucs official remote</dd>
          <dt>Downloads</dt><dd>Only when you click install</dd>
          <dt>Runtime</dt><dd>Fully offline</dd>
        </dl>
        <div class="notice warn">${icon('scale')}<div><strong>Weight license.</strong> ${escapeHtml(data?.notice || 'Demucs pretrained weights have unclear upstream licensing and should be treated as research-use unless you have verified otherwise.')}</div></div>
        <div class="hint-text">Demucs source code is MIT licensed. Model weights are not bundled with this app.</div>
      </section>
    </div>
  `;

  const grid = root.querySelector('[data-models]');
  const jobSlot = root.querySelector('[data-job]');
  const importModel = root.querySelector('[data-import-model]');
  const importFiles = root.querySelector('[data-import-files]');
  const importButton = root.querySelector('[data-import]');
  const importStatus = root.querySelector('[data-import-status]');
  const installedStat = root.querySelector('[data-stat-installed]');
  const diskStat = root.querySelector('[data-stat-disk]');
  let filter = 'all';
  let importProgress = 0;

  const jobPanel = new JobPanel({
    onCancel: async () => {
      if (!currentJobId) return;
      try { await api.cancelJob(currentJobId); } catch (error) { toast(error.message, 'error'); }
    },
  });
  jobSlot.appendChild(jobPanel.element);

  importModel.innerHTML = models.map((model) =>
    `<option value="${escapeHtml(model.id)}">${escapeHtml(model.title)}${model.installed ? ' · verified' : ''}</option>`).join('');

  function updateStats() {
    const installed = models.filter((model) => model.installed);
    installedStat.textContent = String(installed.length);
    const mb = models.reduce((sum, model) => sum + (Number(model.downloaded_mb) || 0), 0);
    diskStat.textContent = mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  }

  function visibleModels() {
    if (filter === 'installed') return models.filter((model) => model.installed);
    if (filter === 'small') return models.filter((model) => Number(model.size_mb) <= 200);
    return models;
  }

  function renderGrid() {
    grid.innerHTML = '';
    const list = visibleModels();
    if (!list.length) {
      grid.innerHTML = `<div class="empty">${icon('search')}<strong>No models match this filter</strong><p>Try the All tab.</p></div>`;
      refreshIcons();
      return;
    }
    for (const model of list) grid.appendChild(buildModelCard(model));
    updateStats();
    refreshIcons();
  }

  function buildModelCard(model) {
    const card = document.createElement('article');
    card.className = `model-card ${model.recommended ? 'recommended' : ''}`;
    const statusBadge = model.installed
      ? '<span class="badge green">Verified</span>'
      : model.files_present
        ? '<span class="badge amber">Needs verification</span>'
        : '<span class="badge">Not installed</span>';
    card.innerHTML = `
      <div class="model-top">
        <div class="model-icon">${icon(model.stems?.length === 6 ? 'layers' : 'brain-circuit')}</div>
        <div style="min-width:0;flex:1">
          <div class="row-wrap" style="gap:6px">
            <h3 class="model-name">${escapeHtml(model.title)}</h3>
            ${model.recommended ? '<span class="badge primary">Recommended</span>' : ''}
            ${model.is_default ? '<span class="badge cyan">Default</span>' : ''}
          </div>
          <div class="model-id mono">${escapeHtml(model.id)} · ${escapeHtml(model.engine)}</div>
        </div>
        ${statusBadge}
      </div>
      <p class="model-desc">${escapeHtml(model.description)}</p>
      <div class="model-facts">
        <div><span>Size</span><strong>${escapeHtml(String(model.size_mb))} MB</strong></div>
        <div><span>Speed</span><strong>${escapeHtml(model.speed)}</strong></div>
        <div><span>Quality</span><strong>${escapeHtml(model.quality)}</strong></div>
      </div>
      <div class="chip-row" style="margin:10px 0">
        ${(model.stems || []).map((stem) => `<span class="badge">${escapeHtml(stem)}</span>`).join('')}
        ${model.stems?.length === 6 ? '<span class="badge amber">Piano experimental</span>' : ''}
      </div>
      <div class="model-req">${icon('cpu')} ${escapeHtml(model.requirements || 'Runs on CPU.')}</div>
      ${model.installed && model.verified_at ? `<div class="tiny muted">Verified ${escapeHtml(formatDate(model.verified_at))} · ${escapeHtml(String(model.downloaded_mb || model.size_mb))} MB on disk</div>` : ''}
      <div class="model-actions">
        <div class="row-wrap" style="flex:1">
          ${model.installed ? `
            ${model.is_default ? '' : `<button class="btn btn-sm btn-outline" type="button" data-action="default">${icon('star')} Make default</button>`}
            <button class="btn btn-sm btn-ghost" type="button" data-action="verify">${icon('shield-check')} Verify</button>
            <button class="btn btn-sm btn-ghost" type="button" data-action="details">${icon('info')} Files</button>
            <button class="btn btn-sm btn-ghost" type="button" data-action="delete">${icon('trash-2')} Delete</button>
          ` : model.files_present ? `
            <button class="btn btn-sm btn-primary" type="button" data-action="verify">${icon('shield-check')} Verify installation</button>
            <button class="btn btn-sm btn-ghost" type="button" data-action="details">${icon('info')} Files</button>
          ` : `
            <button class="btn btn-sm btn-primary" type="button" data-action="install">${icon('download')} Download & verify</button>
            <button class="btn btn-sm btn-ghost" type="button" data-action="details">${icon('info')} Expected files</button>
          `}
        </div>
      </div>
    `;
    card.querySelector('[data-action="install"]')?.addEventListener('click', () => install(model));
    card.querySelector('[data-action="verify"]')?.addEventListener('click', () => verify(model));
    card.querySelector('[data-action="default"]')?.addEventListener('click', () => makeDefault(model));
    card.querySelector('[data-action="delete"]')?.addEventListener('click', () => remove(model));
    card.querySelector('[data-action="details"]')?.addEventListener('click', () => showDetails(model));
    return card;
  }

  async function refreshData({ quiet = true } = {}) {
    try {
      data = await refreshModels({ quiet });
      models = data?.models || [];
      appState.models = data;
      updateStats();
      renderGrid();
      importModel.innerHTML = models.map((model) =>
        `<option value="${escapeHtml(model.id)}">${escapeHtml(model.title)}${model.installed ? ' · verified' : ''}</option>`).join('');
      if (ctx.refreshHealth) await ctx.refreshHealth({ quiet: true });
    } catch (error) {
      if (!quiet) toast(error.message, 'error');
    }
  }

  async function runModelJob(label, start) {
    if (busy) {
      toast('A model operation is already running. Wait for it to finish.', 'warn');
      return null;
    }
    busy = true;
    jobController?.abort();
    jobController = new AbortController();
    jobPanel.show(label);
    try {
      const job = await runJob(start, {
        signal: jobController.signal,
        onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
      });
      if (disposed) return null;
      jobPanel.done('Model verified and ready.');
      await refreshData();
      toast('Model operation completed.', 'success');
      return job;
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return null;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide();
        toast('Model operation cancelled.', 'info');
      } else {
        jobPanel.error(error.message);
        toast(error.message, 'error', 'Model operation failed');
      }
      await refreshData();
      return null;
    } finally {
      currentJobId = null;
      busy = false;
    }
  }

  async function install(model) {
    if (busy) return;
    const ok = await confirmDialog({
      title: `Download ${model.title}?`,
      message: `This downloads about ${model.size_mb} MB from the official Demucs host, then verifies SHA-256 checksums and loads the model once. Nothing is downloaded unless you confirm.`,
      confirmText: 'Download & verify',
    });
    if (!ok) return;
    await runModelJob(`Downloading ${model.title}`, () => api.installModel(model.id));
  }

  async function verify(model) {
    if (busy) return;
    await runModelJob(`Verifying ${model.title}`, () => api.verifyModel(model.id));
  }

  async function makeDefault(model) {
    if (busy) return;
    busy = true;
    try {
      await api.setDefaultModel(model.id);
      toast(`${model.title} is now the default model.`, 'success');
      await refreshData();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      busy = false;
    }
  }

  async function remove(model) {
    if (busy) return;
    const ok = await confirmDialog({
      title: `Delete ${model.title}?`,
      message: 'The verified checkpoints are removed from disk. You can download or import them again later. Existing outputs are not affected.',
      confirmText: 'Delete model',
      danger: true,
    });
    if (!ok) return;
    busy = true;
    try {
      await api.deleteModel(model.id);
      toast(`${model.title} deleted.`, 'success');
      await refreshData();
    } catch (error) {
      toast(error.message, 'error', 'Could not delete model');
    } finally {
      busy = false;
    }
  }

  function showDetails(model) {
    const signatures = model.signatures || [];
    const body = document.createElement('div');
    body.className = 'stack';
    body.style.gap = '10px';
    body.innerHTML = `
      <div class="notice info">${icon('info')}<div>Files must use these exact names inside <span class="mono">models/demucs</span>. Checksums are the first bytes of the official SHA-256 signature and are verified before the model is marked installed.</div></div>
      <div class="stack" style="gap:6px">
        ${signatures.length ? signatures.map((item) => `
          <div class="checksum-row">
            <span class="mono small" style="min-width:0;overflow:hidden;text-overflow:ellipsis">${escapeHtml(item.filename)}</span>
            <span class="badge ${item.present ? 'green' : ''}">${item.present ? 'present' : 'missing'}</span>
            <span class="mono tiny muted" title="Expected SHA-256 prefix">${escapeHtml(item.expected_sha_prefix)}</span>
          </div>
        `).join('') : '<div class="muted small">This model manifest could not be read.</div>'}
      </div>
      <div class="checksum-row"><span class="small">Manifest file</span><span class="mono small">${escapeHtml(model.id)}.yaml</span></div>
      <div class="checksum-row"><span class="small">Folder</span><span class="mono small">models/demucs</span></div>
      <div class="notice warn">${icon('scale')}<div>${escapeHtml(model.weight_license || '')}</div></div>
    `;
    openModal({
      title: `${model.title} · files`,
      subtitle: model.recommended ? 'Recommended default model' : model.engine,
      wide: true,
      body,
      actions: [{ label: 'Close', variant: 'btn-outline' }],
    });
    refreshIcons();
  }

  root.querySelectorAll('[data-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      filter = button.dataset.filter;
      root.querySelectorAll('[data-filter]').forEach((item) => item.classList.toggle('active', item === button));
      renderGrid();
    });
  });

  root.querySelector('[data-import-open]').addEventListener('click', () => {
    root.querySelector('[data-import]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    importFiles?.click();
  });

  importButton.addEventListener('click', async () => {
    if (busy) { toast('A model operation is already running.', 'warn'); return; }
    const files = Array.from(importFiles.files || []);
    if (!files.length) { toast('Choose at least one .th checkpoint or a .zip archive.', 'warn'); return; }
    if (files.some((file) => !/\.(th|zip)$/i.test(file.name))) {
      toast('Only .th checkpoint files or .zip archives can be imported.', 'error');
      return;
    }
    busy = true;
    jobController?.abort();
    jobController = new AbortController();
    importProgress = 0;
    jobPanel.show('Uploading model files');
    jobPanel.update({
      status: 'running', progress: 0, stage: 'Uploading',
      message: 'Sending the checkpoint to the local server…',
    });
    importStatus.textContent = 'Uploading…';
    try {
      const response = await uploadModelFiles(importModel.value, files, (fraction) => {
        importProgress = Math.round(clamp(fraction, 0, 1) * 100);
        jobPanel.update({
          status: 'running', progress: importProgress * 0.35, stage: 'Uploading',
          message: `Uploading checkpoints — ${importProgress}%`,
        });
        importStatus.textContent = `Uploading — ${importProgress}%`;
      });
      if (disposed) return;
      const jobId = response?.job?.id;
      if (!jobId) throw new ApiError('The import did not create a job.', { code: 'no_job' });
      currentJobId = jobId;
      const job = await waitForJob(jobId, {
        signal: jobController.signal,
        onUpdate: (update) => {
          currentJobId = update.id;
          jobPanel.update({
            ...update,
            progress: 35 + (Number(update.progress) || 0) * 0.65,
          });
        },
      });
      if (disposed) return;
      jobPanel.done('Imported checkpoints verified.');
      importStatus.textContent = 'Import complete.';
      importFiles.value = '';
      await refreshData();
      toast('Model imported and verified.', 'success');
      jobPanel.update(job);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide(); toast('Model import cancelled.', 'info');
      } else {
        jobPanel.error(error.message);
        toast(error.message, 'error', 'Model import failed');
      }
      importStatus.textContent = 'Import failed.';
    } finally {
      busy = false;
      currentJobId = null;
    }
  });

  renderGrid();
  refreshIcons();

  return () => {
    disposed = true;
    jobController?.abort();
  };
}
