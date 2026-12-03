/* Reusable UI pieces: uploads, file cards, stem tracks, job progress, downloads. */
import {
  $, escapeHtml, escapeAttr, icon, refreshIcons, createElement, formatTime,
  formatBytes, toast, fileCard, audioMetaLine, downloadFile, rangeFill, extColor,
  emptyState,
} from './ui.js';
import { uploadFile, ApiError, downloadUrl } from './api.js';
import { WaveformView } from './waveform.js';
import { createTransport } from './player.js';

const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'wma', 'aiff', 'aif', 'webm', 'mp4'];

export function isAudioFile(file) {
  const ext = (file?.name || '').split('.').pop().toLowerCase();
  return AUDIO_EXTENSIONS.includes(ext);
}

export function createUploadZone({
  onFile = null, label = 'Drop an audio file here', hint = 'or click to browse your computer',
  compact = false, multiple = false, accept = AUDIO_EXTENSIONS.map((ext) => `.${ext}`).join(','),
} = {}) {
  const element = createElement(`
    <div class="dropzone ${compact ? 'compact' : ''}" role="button" tabindex="0" aria-label="${escapeAttr(label)}">
      <input type="file" accept="${escapeAttr(accept)}" ${multiple ? 'multiple' : ''}>
      <div class="dropzone-icon">${icon('upload-cloud')}</div>
      <strong>${escapeHtml(label)}</strong>
      <span>${escapeHtml(hint)}</span>
      <div class="formats">WAV · MP3 · FLAC · OGG · M4A · WEBM</div>
      <div class="upload-progress hidden" aria-live="polite">
        <div class="progress" style="height:5px"><div class="progress-fill"></div></div>
        <div class="tiny muted" data-upload-label style="margin-top:5px;text-align:center">Uploading…</div>
      </div>
    </div>
  `);
  const input = element.querySelector('input');
  const progressWrap = element.querySelector('.upload-progress');
  const progressFill = element.querySelector('.progress-fill');
  const progressLabel = element.querySelector('[data-upload-label]');
  let busy = false;

  const setBusy = (value) => {
    busy = value;
    element.style.pointerEvents = value ? 'none' : '';
    element.style.opacity = value ? '.75' : '';
    input.disabled = value;
    progressWrap.classList.toggle('hidden', !value);
  };

  async function handleFiles(fileList) {
    if (busy) return;
    const files = Array.from(fileList || []).filter((file) => file && file.size > 0);
    if (!files.length) return;
    for (const file of files) {
      if (!isAudioFile(file)) {
        toast(`${file.name} is not a supported audio format.`, 'error');
        continue;
      }
      setBusy(true);
      progressFill.style.width = '0%';
      progressLabel.textContent = `Uploading ${file.name}…`;
      try {
        const uploaded = await uploadFile(file, {
          onProgress: (fraction, loaded, total) => {
            progressFill.style.width = `${Math.round(fraction * 100)}%`;
            progressLabel.textContent = `Uploading ${file.name} — ${Math.round(fraction * 100)}% (${formatBytes(loaded)} / ${formatBytes(total)})`;
          },
        });
        if (onFile) await onFile(uploaded);
        toast(`${uploaded.name} is ready.`, 'success', 'Upload complete');
      } catch (error) {
        toast(error.message || 'Upload failed.', 'error', 'Upload failed');
      } finally {
        setBusy(false);
        input.value = '';
      }
    }
  }

  element.addEventListener('click', (event) => {
    if (event.target.closest('.upload-progress')) return;
    if (!busy) input.click();
  });
  element.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!busy) input.click();
    }
  });
  input.addEventListener('change', () => handleFiles(input.files));
  ['dragenter', 'dragover'].forEach((name) => {
    element.addEventListener(name, (event) => {
      event.preventDefault();
      if (!busy) element.classList.add('dragover');
    });
  });
  ['dragleave', 'dragend'].forEach((name) => {
    element.addEventListener(name, () => element.classList.remove('dragover'));
  });
  element.addEventListener('drop', (event) => {
    event.preventDefault();
    element.classList.remove('dragover');
    if (event.dataTransfer?.files?.length) handleFiles(event.dataTransfer.files);
  });
  refreshIcons();
  return { element, setBusy, input, open: () => { if (!busy) input.click(); } };
}

export function sourceFileCard(file, { onClear = null, onReplace = null } = {}) {
  const element = createElement(`
    <div class="stack" style="gap:8px">
      ${fileCard(file, {
        actions: `
          ${onReplace ? `<button class="icon-btn" type="button" data-replace aria-label="Replace source file" title="Replace file">${icon('refresh-cw')}</button>` : ''}
          ${onClear ? `<button class="icon-btn" type="button" data-clear aria-label="Remove source file" title="Remove file">${icon('x')}</button>` : ''}
        `,
      })}
    </div>
  `);
  element.querySelector('[data-clear]')?.addEventListener('click', onClear);
  element.querySelector('[data-replace]')?.addEventListener('click', onReplace);
  return element;
}

export function createTrackRow({
  file, label = null, role = '', color = 'var(--primary)', engine, badge = '',
  downloadable = true, onRemove = null, showMix = true,
}) {
  const displayLabel = label || file.name.replace(/\.[^.]+$/, '');
  const element = createElement(`
    <div class="wave-panel track-row" data-track="${escapeAttr(file.id)}">
      <div class="wave-head">
        <div class="name">
          <span class="channel-dot" style="--ch:${escapeAttr(color)}"></span>
          <span title="${escapeAttr(file.name)}">${escapeHtml(displayLabel)}</span>
        </div>
        ${badge ? `<span class="badge">${escapeHtml(badge)}</span>` : ''}
        <div class="actions">
          <button class="icon-btn" type="button" data-play-track aria-label="Preview ${escapeAttr(displayLabel)}" title="Preview">${icon('play')}</button>
          ${downloadable ? `<a class="icon-btn" href="${escapeAttr(file.download_url)}" download="${escapeAttr(file.name)}" aria-label="Download ${escapeAttr(displayLabel)}" title="Download">${icon('download')}</a>` : ''}
          ${onRemove ? `<button class="icon-btn" type="button" data-remove aria-label="Remove track">${icon('x')}</button>` : ''}
        </div>
      </div>
      <div class="wave-body">
        <div data-wave></div>
        <div class="wave-time"><span data-current>0:00</span><span>${escapeHtml(formatTime(file.duration))}</span></div>
      </div>
      ${showMix ? `
      <div style="padding:0 13px 11px">
        <div class="track-controls">
          <div class="volume-wrap">
            ${icon('volume-2')}
            <input type="range" min="0" max="150" value="${Math.round((engine.getTrack(file.id)?.gain ?? 1) * 100)}" aria-label="${escapeAttr(displayLabel)} volume" data-volume>
            <output data-volume-out class="tiny mono muted">100%</output>
          </div>
          <button class="toggle-btn" type="button" data-mute title="Mute">M</button>
          <button class="toggle-btn solo" type="button" data-solo title="Solo">S</button>
        </div>
      </div>` : ''}
    </div>
  `);
  const waveform = new WaveformView(element.querySelector('[data-wave]'), {
    peaks: file.peaks || [],
    duration: file.duration,
    height: 58,
    waveColor: cssColor(color, 'rgba(139,92,246,.75)'),
    progressColor: cssColor(color, 'rgba(34,211,238,.9)'),
    onSeek: async (seconds) => {
      try {
        await engine.seek(seconds);
        if (!engine.playing) await engine.play(seconds);
      } catch { /* playback is optional */ }
    },
  });
  const currentEl = element.querySelector('[data-current]');
  const playButton = element.querySelector('[data-play-track]');
  const setPlayingIcon = (playing) => {
    if (!playButton) return;
    playButton.innerHTML = `<i data-lucide="${playing ? 'pause' : 'play'}"></i>`;
    playButton.setAttribute('aria-label', playing ? 'Pause' : 'Preview');
    refreshIcons();
  };
  const offTime = engine.on('time', ({ current }) => {
    waveform.setProgress(file.duration ? current / file.duration : 0);
    currentEl.textContent = formatTime(current);
  });
  const offState = engine.on('state', ({ playing }) => setPlayingIcon(playing));
  playButton?.addEventListener('click', async () => {
    if (engine.playing) engine.pause();
    else {
      try { await engine.play(); } catch (error) { toast(error.message, 'error'); }
    }
  });
  element.querySelector('[data-remove]')?.addEventListener('click', onRemove);

  const track = engine.getTrack(file.id);
  if (track) {
    element.querySelector('[data-mute]')?.classList.toggle('on', track.muted);
    element.querySelector('[data-solo]')?.classList.toggle('on', track.solo);
  }
  const volume = element.querySelector('[data-volume]');
  const volumeOut = element.querySelector('[data-volume-out]');
  if (volume) {
    rangeFill(volume);
    volume.addEventListener('input', () => {
      const value = Number(volume.value) / 100;
      engine.setTrackVolume(file.id, value);
      volumeOut.textContent = `${volume.value}%`;
      rangeFill(volume);
    });
  }
  element.querySelector('[data-mute]')?.addEventListener('click', (event) => {
    const trackRef = engine.getTrack(file.id);
    if (!trackRef) return;
    engine.setMute(file.id, !trackRef.muted);
    event.currentTarget.classList.toggle('on', !trackRef.muted);
  });
  element.querySelector('[data-solo]')?.addEventListener('click', (event) => {
    const trackRef = engine.getTrack(file.id);
    if (!trackRef) return;
    engine.setSolo(file.id, !trackRef.solo);
    event.currentTarget.classList.toggle('on', !trackRef.solo);
  });

  return {
    element,
    waveform,
    setProgress: (fraction) => waveform.setProgress(fraction),
    destroy() {
      offTime(); offState();
      waveform.destroy();
    },
  };
}

function cssColor(color, fallback) {
  if (!color) return fallback;
  if (color.startsWith('#')) return color;
  const probe = document.createElement('span');
  probe.style.color = color;
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  return computed && computed !== 'rgba(0, 0, 0, 0)' ? computed : fallback;
}

export function createPlayerSection({ engine, title = 'Preview', subtitle = '' } = {}) {
  const element = createElement(`
    <section class="stack" style="gap:10px">
      <div class="section-head" style="margin:0">
        <h3>${icon('headphones')} ${escapeHtml(title)}</h3>
        <span class="muted">${escapeHtml(subtitle)}</span>
      </div>
      <div data-transport></div>
      <div class="stack" style="gap:10px" data-tracks></div>
    </section>
  `);
  const transport = createTransport(engine);
  element.querySelector('[data-transport]').appendChild(transport.element);
  return {
    element,
    tracksContainer: element.querySelector('[data-tracks]'),
    transport,
    destroy() { transport.destroy(); },
  };
}

export class JobPanel {
  constructor({ onCancel = null } = {}) {
    this.onCancel = onCancel;
    this.element = createElement(`
      <div class="job-panel hidden" aria-live="polite">
        <div class="job-top">
          <span class="spinner sm" data-spinner></span>
          <strong data-title>Processing…</strong>
          <span class="pct" data-percent>0%</span>
        </div>
        <div class="progress"><div class="progress-fill" data-fill></div></div>
        <div class="job-msg" data-message><span>Waiting for the background worker…</span></div>
        <div class="job-actions"><button class="btn btn-xs btn-ghost" type="button" data-cancel>${icon('x')} Cancel</button></div>
      </div>
    `);
    this.titleEl = this.element.querySelector('[data-title]');
    this.percentEl = this.element.querySelector('[data-percent]');
    this.fillEl = this.element.querySelector('[data-fill]');
    this.messageEl = this.element.querySelector('[data-message]');
    this.spinnerEl = this.element.querySelector('[data-spinner]');
    this.cancelButton = this.element.querySelector('[data-cancel]');
    this.cancelButton.addEventListener('click', () => {
      this.cancelButton.disabled = true;
      this.messageEl.innerHTML = `<span>Cancelling after the current step…</span>`;
      if (this.onCancel) this.onCancel();
    });
  }

  show(title = 'Processing…') {
    this.element.classList.remove('hidden');
    this.titleEl.textContent = title;
    this.percentEl.textContent = '0%';
    this.fillEl.style.width = '0%';
    this.messageEl.className = 'job-msg';
    this.messageEl.innerHTML = '<span>Queued on the local worker…</span>';
    this.spinnerEl.classList.remove('hidden');
    this.cancelButton.classList.remove('hidden');
    this.cancelButton.disabled = false;
    this._title = title;
    return this;
  }

  update(job) {
    if (!job) return;
    this.element.classList.remove('hidden');
    const progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
    this.fillEl.style.width = `${progress}%`;
    this.percentEl.textContent = `${Math.round(progress)}%`;
    if (job.stage && job.stage !== 'Finished') this.titleEl.textContent = job.stage;
    if (job.message) {
      this.messageEl.innerHTML = `<span>${escapeHtml(job.message)}</span>`;
    }
    const terminal = ['succeeded', 'failed', 'cancelled'].includes(job.status);
    this.cancelButton.classList.toggle('hidden', terminal);
    if (terminal) this.spinnerEl.classList.add('hidden');
  }

  error(message) {
    this.element.classList.remove('hidden');
    this.spinnerEl.classList.add('hidden');
    this.cancelButton.classList.add('hidden');
    this.titleEl.textContent = 'Processing failed';
    this.messageEl.className = 'job-msg error';
    this.messageEl.innerHTML = `<span>${escapeHtml(message)}</span>`;
  }

  done(message = 'Finished') {
    this.element.classList.remove('hidden');
    this.fillEl.style.width = '100%';
    this.percentEl.textContent = '100%';
    this.spinnerEl.classList.add('hidden');
    this.cancelButton.classList.add('hidden');
    this.titleEl.textContent = 'Finished';
    this.messageEl.className = 'job-msg';
    this.messageEl.innerHTML = `<span>${escapeHtml(message)}</span>`;
  }

  hide() { this.element.classList.add('hidden'); }
}

export function createDownloadSection(files, zip = null, { title = 'Downloads' } = {}) {
  const groups = new Map();
  for (const file of files || []) {
    const role = file?.meta?.role || file?.meta?.label || 'audio';
    if (!groups.has(role)) groups.set(role, []);
    groups.get(role).push(file);
  }
  const element = createElement(`
    <section class="stack" style="gap:10px">
      <div class="split">
        <h3 style="display:flex;align-items:center;gap:8px">${icon('download')} ${escapeHtml(title)}</h3>
        ${zip ? `<button class="btn btn-sm btn-primary" type="button" data-zip>${icon('file-archive')} Download ZIP</button>` : ''}
      </div>
      <div class="stack" style="gap:8px" data-groups></div>
      <div class="hint-text">${icon('folder-open')} Files are also saved in the <span class="mono">output</span> folder inside the app.</div>
    </section>
  `);
  const container = element.querySelector('[data-groups]');
  for (const [role, roleFiles] of groups) {
    const group = createElement(`
      <div class="result-group">
        <div class="result-group-head">
          <span class="channel-dot"></span>
          <strong>${escapeHtml(prettyRole(role))}</strong>
          <span class="badge">${roleFiles.length} file${roleFiles.length === 1 ? '' : 's'}</span>
        </div>
        <div class="result-group-body"></div>
      </div>
    `);
    const body = group.querySelector('.result-group-body');
    for (const file of roleFiles) {
      const chip = createElement(`
        <button class="download-chip" type="button" title="${escapeAttr(file.name)}">
          ${icon('download')}
          <span>${escapeHtml(`${prettyRole(role)} ${String(file.ext).toUpperCase()}`)}</span>
          <span class="ext">${escapeHtml(formatBytes(file.size))}</span>
        </button>
      `);
      chip.addEventListener('click', () => downloadFile(file));
      body.appendChild(chip);
    }
    container.appendChild(group);
  }
  const zipButton = element.querySelector('[data-zip]');
  if (zipButton) zipButton.addEventListener('click', () => downloadFile(zip));
  if (!groups.size) {
    container.innerHTML = emptyState('file-audio', 'No downloads yet', 'Process a file to generate exports.');
  }
  refreshIcons();
  return element;
}

export function prettyRole(role) {
  const labels = {
    vocals: 'Vocals', instrumental: 'Instrumental', drums: 'Drums', bass: 'Bass',
    other: 'Other', guitar: 'Guitar', piano: 'Piano', karaoke_mix: 'Karaoke mix',
    karaoke_vocal: 'Vocal take', studio_mix: 'Studio mix', effects: 'Effects',
    converted: 'Converted', joined: 'Joined', cut: 'Cut', pitch: 'Pitch',
    speed: 'Speed', audio: 'Audio',
  };
  return labels[role] || String(role).replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function modelRequiredCard(models = [], { title = 'Install an AI model first' } = {}) {
  const list = Array.isArray(models) ? models : (models?.models || []);
  const installed = list.filter((model) => model.installed);
  const element = createElement(`
    <div class="notice warn">
      ${icon('brain-circuit')}
      <div>
        <strong>${escapeHtml(title)}</strong>
        <div style="margin-top:4px">
          ${installed.length
            ? `Installed: ${installed.map((m) => escapeHtml(m.title)).join(', ')}. If processing refuses to start, verify the model in Model Manager.`
            : 'Vocal removal and stem splitting need a local AI checkpoint. Download one once, then the app works offline.'}
          <a href="#/models" style="margin-left:4px">Open Model Manager →</a>
        </div>
      </div>
    </div>
  `);
  return element;
}

export function fillModelSelect(select, models, selectedId) {
  const list = Array.isArray(models) ? models : (models?.models || []);
  const installed = list.filter((model) => model.installed);
  if (!installed.length) {
    select.innerHTML = '<option value="">No model installed</option>';
    select.disabled = true;
    return;
  }
  select.disabled = false;
  select.innerHTML = installed.map((model) => `
    <option value="${escapeAttr(model.id)}" ${model.id === selectedId ? 'selected' : ''}>
      ${escapeHtml(model.title)}${model.recommended ? ' · recommended' : ''}${model.stems?.length === 6 ? ' · 6 stems' : ''}
    </option>
  `).join('');
}

export function createRecentFilePicker({ files = [], onPick = null, title = 'Recent files' } = {}) {
  const element = createElement(`
    <section class="card card-pad">
      <div class="card-head">
        <div>
          <div class="card-title">${icon('history')} ${escapeHtml(title)}</div>
          <div class="card-sub">Uploaded files and generated audio stay on this computer.</div>
        </div>
      </div>
      <div class="stack" style="gap:8px" data-list></div>
    </section>
  `);
  const list = element.querySelector('[data-list]');
  if (!files.length) {
    list.innerHTML = emptyState('inbox', 'Nothing here yet', 'Upload a song to get started.');
  } else {
    for (const file of files.slice(0, 8)) {
      const row = createElement(`
        <div class="split" style="gap:10px;padding:8px 10px;border:1px solid var(--line);border-radius:9px">
          <div style="min-width:0;display:flex;align-items:center;gap:9px">
            <span class="badge" style="color:${extColor(file.ext)}">${escapeHtml(String(file.ext).toUpperCase())}</span>
            <div style="min-width:0">
              <div class="small" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:420px">${escapeHtml(file.name)}</div>
              <div class="tiny muted">${escapeHtml(audioMetaLine(file))}</div>
            </div>
          </div>
          <button class="btn btn-xs btn-outline" type="button">Use</button>
        </div>
      `);
      row.querySelector('button').addEventListener('click', () => onPick?.(file));
      list.appendChild(row);
    }
  }
  refreshIcons();
  return element;
}

export function createSourceStep({
  onFile, file = null, title = '1. Choose your audio', hint = 'Drag and drop a song, or browse.',
  multiple = false, extra = '',
}) {
  const element = createElement(`
    <section class="card card-pad stack" style="gap:12px">
      <div class="card-head" style="margin:0">
        <div>
          <div class="card-title">${escapeHtml(title)}</div>
          <div class="card-sub">${escapeHtml(hint)}</div>
        </div>
        <span class="badge">LOCAL</span>
      </div>
      <div data-slot></div>
      ${extra}
    </section>
  `);
  const slot = element.querySelector('[data-slot]');
  let uploadZone = null;
  const showZone = () => {
    slot.innerHTML = '';
    uploadZone = createUploadZone({ onFile, multiple });
    slot.appendChild(uploadZone.element);
  };
  if (file) {
    slot.appendChild(sourceFileCard(file, {
      onReplace: () => { file = null; showZone(); },
      onClear: () => { file = null; showZone(); },
    }));
  } else {
    showZone();
  }
  return { element, showZone, getFile: () => file };
}

export function createFileInfoPanel(file, { onPreview = null } = {}) {
  return createElement(`
    <div class="panel-soft stack" style="gap:10px">
      <div class="split">
        <strong class="small">${icon('file-audio')} ${escapeHtml(file.name)}</strong>
        ${onPreview ? '<button class="btn btn-xs btn-outline" type="button" data-preview>Preview</button>' : ''}
      </div>
      <div class="file-sub">
        <span class="badge">${escapeHtml(String(file.ext).toUpperCase())}</span>
        <span>${escapeHtml(audioMetaLine(file))}</span>
      </div>
      ${onPreview ? '<div data-player></div>' : ''}
    </div>
  `);
}
