import { api, runJob, ApiError } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatTime, setButtonBusy,
  notice, audioMetaLine, extColor, formatBytes, fileTypeLabel,
} from '../ui.js';
import {
  createUploadZone, JobPanel, createDownloadSection, createPlayerSection,
  createTrackRow,
} from '../components.js';
import { AudioEngine } from '../player.js';
import { resolveInitialFile } from '../state.js';

export const meta = {
  id: 'joiner',
  title: 'Audio Joiner',
  eyebrow: 'Audio Tools',
  icon: 'git-merge',
};

export async function render(root, ctx) {
  let files = [];
  let engine = null;
  let trackRow = null;
  let jobController = null;
  let currentJobId = null;
  let disposed = false;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">Editor</span><span class="badge">Up to 30 files</span></div>
        <h2>Audio Joiner</h2>
        <p>Put songs or clips in the order you want, add gaps or crossfades between them, and export one continuous file.</p>
      </div>
      <div class="actions"><a class="btn btn-sm btn-outline" href="#/cutter">${icon('scissors')} Trim a clip first</a></div>
    </div>

    <div class="tool-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('list-music')} Files to join</div><div class="card-sub">The order here is the order in the output. Use the arrows to reorder.</div></div>
            <span class="badge" data-total>0 files</span>
          </div>
          <div class="stack join-list" style="gap:8px" data-list></div>
          <div data-upload></div>
        </section>

        <div data-job></div>

        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('git-merge')} Joined result</h3>
            <span class="badge green">Ready</span>
            <span class="muted" data-result-meta></span>
          </div>
          <div data-player></div>
          <div data-downloads></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:14px">${icon('sliders-horizontal')} Transition settings</div>
          <div class="control">
            <label class="control-label" for="join-crossfade">Crossfade <output data-cross-out>0.0 s</output></label>
            <input type="range" id="join-crossfade" min="0" max="10" step="0.1" value="0" data-crossfade>
            <div class="hint-text">When above zero, crossfades override the per-file gaps.</div>
          </div>
          <div class="control">
            <span class="control-label">Presets</span>
            <div class="chip-row">
              <button class="chip" type="button" data-cross-preset="0">Hard cut</button>
              <button class="chip" type="button" data-cross-preset="0.5">Short 0.5s</button>
              <button class="chip" type="button" data-cross-preset="2">Smooth 2s</button>
            </div>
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
            ${icon('git-merge')} <span>Join files</span>
          </button>
          <div class="action-hint">Files should share a similar loudness for the smoothest result.</div>
        </section>
        <div class="notice info">${icon('info')}<div>Leave the gap at <span class="mono">0</span> for seamless playback, or add up to 30 seconds of silence.</div></div>
      </aside>
    </div>
  `;

  const listEl = root.querySelector('[data-list]');
  const uploadSlot = root.querySelector('[data-upload]');
  const totalBadge = root.querySelector('[data-total]');
  const crossfadeInput = root.querySelector('[data-crossfade]');
  const crossOut = root.querySelector('[data-cross-out]');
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

  const upload = createUploadZone({
    label: files.length ? 'Add more audio files' : 'Drop two or more audio files',
    hint: 'or click to choose files. You can add more at any time.',
    compact: true,
    multiple: true,
    onFile: (file) => {
      if (files.length >= 30) {
        toast('You can join at most 30 files at once.', 'warn');
        return;
      }
      files.push({ ...file, gap: 0, key: `${file.id}-${Date.now()}-${Math.random()}` });
      renderList();
    },
  });
  uploadSlot.appendChild(upload.element);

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

  function updateCrossfade() {
    const value = Number(crossfadeInput.value);
    crossOut.textContent = `${value.toFixed(1)} s`;
    crossfadeInput.style.setProperty('--fill', `${(value / 10) * 100}%`);
    listEl.classList.toggle('crossfade-mode', value > 0.001);
    listEl.querySelectorAll('[data-gap]').forEach((input) => {
      input.disabled = value > 0.001;
    });
  }
  crossfadeInput.addEventListener('input', updateCrossfade);
  root.querySelectorAll('[data-cross-preset]').forEach((button) => {
    button.addEventListener('click', () => {
      crossfadeInput.value = button.dataset.crossPreset;
      updateCrossfade();
    });
  });

  function renderList() {
    listEl.innerHTML = '';
    totalBadge.textContent = `${files.length} file${files.length === 1 ? '' : 's'}`;
    if (!files.length) {
      listEl.innerHTML = notice('info', 'No files yet.', 'Add at least two audio files to join.');
      refreshIcons();
    }
    files.forEach((file, index) => {
      const row = document.createElement('div');
      row.className = 'join-row';
      row.innerHTML = `
        <div class="join-index mono">${String(index + 1).padStart(2, '0')}</div>
        <div class="file-thumb" style="width:38px;height:38px">${icon('file-audio')}</div>
        <div class="join-meta">
          <div class="small" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</div>
          <div class="tiny muted"><span class="badge" style="color:${extColor(file.ext)}">${escapeHtml(fileTypeLabel(file.ext))}</span> ${escapeHtml(audioMetaLine(file))}</div>
        </div>
        <div class="join-gap">
          <label class="tiny muted" for="gap-${index}">Gap after</label>
          <div class="row" style="gap:4px">
            <input class="input" id="gap-${index}" data-gap="${index}" type="number" min="0" max="30" step="0.1" value="${Number(file.gap || 0)}" style="width:64px;min-height:30px;padding:0 7px" ${index === files.length - 1 ? 'disabled' : ''}>
            <span class="tiny muted">s</span>
          </div>
        </div>
        <div class="join-actions">
          <button class="icon-btn" type="button" data-up="${index}" title="Move up" aria-label="Move up" ${index === 0 ? 'disabled' : ''}>${icon('arrow-up')}</button>
          <button class="icon-btn" type="button" data-down="${index}" title="Move down" aria-label="Move down" ${index === files.length - 1 ? 'disabled' : ''}>${icon('arrow-down')}</button>
          <button class="icon-btn" type="button" data-remove="${index}" title="Remove" aria-label="Remove">${icon('trash-2')}</button>
        </div>
      `;
      row.querySelector('[data-gap]')?.addEventListener('input', (event) => {
        file.gap = Math.max(0, Math.min(30, Number(event.target.value) || 0));
        updateTotal();
      });
      row.querySelector('[data-up]')?.addEventListener('click', () => move(index, -1));
      row.querySelector('[data-down]')?.addEventListener('click', () => move(index, 1));
      row.querySelector('[data-remove]')?.addEventListener('click', () => {
        files.splice(index, 1);
        renderList();
      });
      listEl.appendChild(row);
    });
    updateCrossfade();
    updateTotal();
    refreshIcons();
  }

  function move(index, direction) {
    const target = index + direction;
    if (target < 0 || target >= files.length) return;
    [files[index], files[target]] = [files[target], files[index]];
    renderList();
  }

  function updateTotal() {
    const total = files.reduce((sum, file) => sum + (Number(file.duration) || 0), 0)
      + files.slice(0, -1).reduce((sum, file) => sum + (Number(file.gap) || 0), 0);
    totalBadge.textContent = files.length
      ? `${files.length} file${files.length === 1 ? '' : 's'} · ${formatTime(total)}`
      : '0 files';
    processButton.disabled = files.length < 2;
  }

  function cleanupPlayer() {
    trackRow?.destroy(); trackRow = null;
    if (engine) { engine.destroy(); engine = null; }
    playerSlot.innerHTML = '';
  }

  async function process() {
    if (files.length < 2) return;
    cleanupPlayer();
    results.classList.add('hidden');
    setButtonBusy(processButton, true, 'Joining files…');
    jobPanel.show(`Joining ${files.length} files`);
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.join({
          file_ids: files.map((file) => file.id),
          gaps: files.slice(0, -1).map((file) => Number(file.gap) || 0),
          crossfade: Number(crossfadeInput.value),
          formats: Array.from(formats),
        }),
        {
          signal: jobController.signal,
          onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
        },
      );
      if (disposed) return;
      jobPanel.done('The joined file is ready.');
      await showResult(job.result);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide(); toast('Join cancelled.', 'info');
      } else {
        jobPanel.error(error.message); toast(error.message, 'error', 'Join failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(processButton, false);
    }
  }

  async function showResult(result) {
    results.classList.remove('hidden');
    resultMeta.textContent = `${result.source_count || files.length} source files · ${formatTime(result.duration)}`;
    const resultFiles = result.files || [];
    const preview = resultFiles.find((f) => f.ext === 'wav') || resultFiles.find((f) => f.ext === 'mp3') || resultFiles[0];
    playerSlot.innerHTML = '<div class="skeleton" style="height:160px"></div>';
    downloadsSlot.innerHTML = '';
    if (preview) {
      try {
        engine = new AudioEngine();
        await engine.load([{ id: preview.id, url: preview.media_url, name: preview.name }]);
        if (disposed) return;
        const section = createPlayerSection({ engine, title: 'Join preview', subtitle: 'Listen to the full joined result.' });
        playerSlot.replaceChildren(section.element);
        trackRow = createTrackRow({ file: preview, label: 'Joined audio', color: 'var(--amber)', engine, showMix: false });
        section.tracksContainer.appendChild(trackRow.element);
      } catch (error) {
        playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message));
        refreshIcons();
      }
    }
    downloadsSlot.appendChild(createDownloadSection(resultFiles, null, { title: 'Download joined audio' }));
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Files joined successfully.', 'success');
  }

  processButton.addEventListener('click', process);

  const initial = await resolveInitialFile(ctx.query || {});
  if (initial) {
    files.push({ ...initial, gap: 0, key: `${initial.id}-init` });
    renderList();
    toast('Add another file to join with this one.', 'info');
  } else {
    renderList();
  }
  updateCrossfade();
  refreshIcons();

  return () => {
    disposed = true;
    jobController?.abort();
    cleanupPlayer();
  };
}
