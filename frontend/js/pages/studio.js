import { api, runJob, ApiError } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatTime, setButtonBusy,
  notice, confirmDialog, openModal, emptyState, audioMetaLine, formatDate,
  extColor, fileTypeLabel,
} from '../ui.js';
import {
  JobPanel, createUploadZone, createDownloadSection, createPlayerSection,
  createTrackRow,
} from '../components.js';
import { StudioPlayer } from '../studio-player.js';
import { AudioEngine } from '../player.js';
import { drawPeaks } from '../waveform.js';
import {
  appState, resolveInitialFile, refreshModels,
} from '../state.js';

export const meta = {
  id: 'studio',
  title: 'Audio Studio',
  eyebrow: 'Multitrack',
  icon: 'audio-lines',
};

const COLORS = ['#a78bfa', '#22d3ee', '#f472b6', '#34d399', '#fbbf24', '#60a5fa', '#fb7185', '#c084fc'];
const TRACK_HEIGHT = 92;

export async function render(root, ctx) {
  let tracks = [];
  let selectedClipId = null;
  let pps = 48;
  let grid = Number(appState.settings?.studio_grid || 0.5);
  let disposed = false;
  let jobController = null;
  let currentJobId = null;
  let engine = null;
  let resultRow = null;
  let loadingFiles = false;
  let dragState = null;
  let scrubbing = false;
  let colorIndex = 0;
  let resultTimer = null;

  await refreshModels({ quiet: true }).catch(() => {});
  grid = Number(appState.settings?.studio_grid || grid || 0.5);

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">Multitrack</span><span class="badge">Clip editor</span></div>
        <h2>Audio Studio</h2>
        <p>Arrange clips on a timeline, trim and split them, balance tracks, then render a real mix on the local server.</p>
      </div>
      <div class="actions">
        <a class="btn btn-sm btn-outline" href="#/stems">${icon('git-merge')} Split stems</a>
        <button class="btn btn-sm btn-ghost" type="button" data-new>${icon('plus')} New project</button>
      </div>
    </div>

    <div class="studio-shell" data-shell>
      <div class="studio-bar">
        <button class="btn btn-sm btn-primary" type="button" data-add>${icon('plus')} Add audio</button>
        <button class="btn btn-sm btn-outline" type="button" data-library>${icon('folder-open')} Library</button>
        <span class="sep"></span>
        <button class="icon-btn" type="button" data-play aria-label="Play" title="Play / pause (Space)">${icon('play')}</button>
        <button class="icon-btn" type="button" data-stop aria-label="Stop" title="Stop">${icon('square')}</button>
        <span class="mono small" data-time style="min-width:104px">0:00 / 0:00</span>
        <span class="sep"></span>
        <div class="studio-zoom">
          ${icon('zoom-in')}
          <input type="range" min="16" max="160" step="1" value="${pps}" data-zoom aria-label="Timeline zoom">
        </div>
        <div class="studio-zoom">
          ${icon('grid-3x3')}
          <select class="select" data-grid style="min-height:26px;padding:0 6px;font-size:11px">
            ${[0.1, 0.25, 0.5, 1, 2].map((value) => `<option value="${value}" ${Number(grid) === value ? 'selected' : ''}>${value}s</option>`).join('')}
          </select>
        </div>
        <span class="grow"></span>
        <div class="studio-zoom" title="Monitor volume only; the exported mix uses track levels">
          ${icon('volume-2')}
          <input type="range" min="0" max="100" value="90" data-master aria-label="Monitor volume">
        </div>
        <button class="btn btn-sm btn-primary" type="button" data-export disabled>${icon('download')} Export mix</button>
      </div>

      <div class="studio-main">
        <div class="studio-headers">
          <div class="ruler-spacer"></div>
          <div data-heads></div>
        </div>
        <div class="studio-scroll" data-scroll>
          <div class="studio-canvas" data-canvas>
            <div class="studio-ruler" data-ruler><canvas data-ruler-canvas height="30"></canvas></div>
            <div data-lanes></div>
            <div class="studio-playhead" data-playhead style="left:0"></div>
          </div>
        </div>
      </div>

      <div class="studio-selection" data-selection></div>
    </div>

    <div data-job></div>

    <section class="stack hidden" data-results style="gap:14px;margin-top:18px">
      <div class="section-head" style="margin:0">
        <h3>${icon('audio-lines')} Studio mix</h3>
        <span class="badge green">Ready</span>
        <span class="muted" data-result-meta></span>
      </div>
      <div data-player></div>
      <div data-downloads></div>
    </section>
  `;

  const shell = root.querySelector('[data-shell]');
  const scroll = root.querySelector('[data-scroll]');
  const canvas = root.querySelector('[data-canvas]');
  const ruler = root.querySelector('[data-ruler]');
  const rulerCanvas = root.querySelector('[data-ruler-canvas]');
  const lanes = root.querySelector('[data-lanes]');
  const heads = root.querySelector('[data-heads]');
  const playhead = root.querySelector('[data-playhead]');
  const timeEl = root.querySelector('[data-time]');
  const playButton = root.querySelector('[data-play]');
  const stopButton = root.querySelector('[data-stop]');
  const exportButton = root.querySelector('[data-export]');
  const selectionBar = root.querySelector('[data-selection]');
  const jobSlot = root.querySelector('[data-job]');
  const results = root.querySelector('[data-results]');
  const playerSlot = root.querySelector('[data-player]');
  const downloadsSlot = root.querySelector('[data-downloads]');
  const resultMeta = root.querySelector('[data-result-meta]');
  const masterInput = root.querySelector('[data-master]');
  const zoomInput = root.querySelector('[data-zoom]');
  const gridSelect = root.querySelector('[data-grid]');
  const formats = new Set(['wav', 'mp3']);

  const player = new StudioPlayer();
  player.setMasterVolume(0.9);

  const jobPanel = new JobPanel({
    onCancel: async () => { if (currentJobId) { try { await api.cancelJob(currentJobId); } catch (error) { toast(error.message, 'error'); } } },
  });
  jobSlot.appendChild(jobPanel.element);

  player.on('time', ({ current, duration, playing }) => {
    if (playhead) playhead.style.left = `${current * pps}px`;
    if (timeEl) timeEl.textContent = `${formatTime(current)} / ${formatTime(duration || player.duration)}`;
    if (playing) autoScroll(current);
  });
  player.on('state', ({ playing }) => {
    playButton.innerHTML = `<i data-lucide="${playing ? 'pause' : 'play'}"></i>`;
    refreshIcons();
  });
  player.on('duration', () => {
    updateTimelineWidth();
    updateStatus();
  });
  player.on('ended', () => {
    playButton.innerHTML = icon('play');
    refreshIcons();
  });

  function uid(prefix) {
    if (window.crypto?.randomUUID) return `${prefix}-${window.crypto.randomUUID()}`;
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function trackColor() {
    const color = COLORS[colorIndex % COLORS.length];
    colorIndex += 1;
    return color;
  }

  function allClips() {
    return tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip })));
  }

  function findClip(clipId) {
    for (const track of tracks) {
      const clip = track.clips.find((item) => item.id === clipId);
      if (clip) return { track, clip };
    }
    return null;
  }

  function selected() {
    return selectedClipId ? findClip(selectedClipId) : null;
  }

  function timelineDuration() {
    return allClips().reduce((max, { clip }) => Math.max(max, clip.start + clip.duration), 0);
  }

  function updateStatus() {
    exportButton.disabled = !allClips().length;
    const total = timelineDuration();
    timeEl.textContent = `${formatTime(player.currentTime)} / ${formatTime(total)}`;
  }

  function updateTimelineWidth() {
    const viewport = scroll.clientWidth || 900;
    const width = Math.max(viewport, (Math.max(timelineDuration(), 24) + 3) * pps);
    canvas.style.width = `${width}px`;
    canvas.style.setProperty('--grid-size', `${Math.max(8, grid * pps)}px`);
    drawRuler(width);
  }

  function drawRuler(width) {
    const ratio = window.devicePixelRatio || 1;
    rulerCanvas.width = Math.floor(width * ratio);
    rulerCanvas.height = Math.floor(30 * ratio);
    rulerCanvas.style.width = `${width}px`;
    rulerCanvas.style.height = '30px';
    const g = rulerCanvas.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, width, 30);
    g.fillStyle = 'rgba(255,255,255,.035)';
    g.fillRect(0, 0, width, 30);
    const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    const step = candidates.find((value) => value * pps >= 70) || 300;
    const minor = step / 5;
    g.strokeStyle = 'rgba(255,255,255,.12)';
    g.fillStyle = 'rgba(255,255,255,.45)';
    g.font = '10px "Cascadia Code", Consolas, monospace';
    g.textBaseline = 'middle';
    for (let second = 0; second * pps <= width; second += minor) {
      const x = second * pps;
      const major = Math.abs(second / step - Math.round(second / step)) < 0.001;
      g.beginPath();
      g.moveTo(x, major ? 12 : 22);
      g.lineTo(x, 30);
      g.stroke();
      if (major) {
        const mins = Math.floor(second / 60);
        const secs = Math.floor(second % 60);
        g.fillText(`${mins}:${String(secs).padStart(2, '0')}`, x + 4, 8);
      }
    }
  }

  function autoScroll(current) {
    const x = current * pps;
    const left = scroll.scrollLeft;
    const right = left + scroll.clientWidth;
    if (x > right - 60) scroll.scrollLeft = x - scroll.clientWidth * 0.35;
    else if (x < left) scroll.scrollLeft = Math.max(0, x - 40);
  }

  function renderAll() {
    player.setTracks(tracks);
    updateTimelineWidth();
    renderHeads();
    renderLanes();
    renderSelection();
    updateStatus();
    playhead.style.left = `${player.currentTime * pps}px`;
    refreshIcons();
  }

  function renderHeads() {
    heads.innerHTML = '';
    tracks.forEach((track, index) => {
      const head = document.createElement('div');
      head.className = 'studio-track-head';
      head.innerHTML = `
        <div class="name">
          <span class="channel-dot" style="--ch:${track.color}"></span>
          <span title="${escapeHtml(track.name)}">${escapeHtml(track.name)}</span>
        </div>
        <div class="mini-controls">
          <button class="toggle-btn ${track.mute ? 'on' : ''}" type="button" data-mute title="Mute">M</button>
          <button class="toggle-btn solo ${track.solo ? 'on' : ''}" type="button" data-solo title="Solo">S</button>
          <button class="icon-btn" type="button" data-remove-track title="Remove track" aria-label="Remove track" style="width:24px;height:22px">${icon('x')}</button>
          <span class="grow"></span>
          <span class="tiny mono muted">${String(index + 1).padStart(2, '0')}</span>
        </div>
        <input type="range" min="0" max="150" value="${Math.round((track.gain ?? 1) * 100)}" data-track-gain aria-label="${escapeHtml(track.name)} volume">
      `;
      head.querySelector('[data-mute]').addEventListener('click', () => {
        track.mute = !track.mute;
        head.querySelector('[data-mute]').classList.toggle('on', track.mute);
        player.setTracks(tracks);
        player.refresh();
      });
      head.querySelector('[data-solo]').addEventListener('click', () => {
        track.solo = !track.solo;
        head.querySelector('[data-solo]').classList.toggle('on', track.solo);
        player.setTracks(tracks);
        player.refresh();
      });
      head.querySelector('[data-remove-track]').addEventListener('click', () => removeTrack(track));
      const gainInput = head.querySelector('[data-track-gain]');
      gainInput.style.setProperty('--fill', `${(Number(gainInput.value) / 150) * 100}%`);
      gainInput.addEventListener('input', () => {
        track.gain = Number(gainInput.value) / 100;
        gainInput.style.setProperty('--fill', `${(Number(gainInput.value) / 150) * 100}%`);
      });
      gainInput.addEventListener('change', () => {
        player.setTracks(tracks);
        player.refresh();
      });
      heads.appendChild(head);
    });
    if (!tracks.length) {
      heads.innerHTML = '<div class="studio-track-head" style="opacity:.45"><div class="name">No tracks yet</div><div class="tiny muted">Add audio to begin</div></div>';
    }
  }

  function renderLanes() {
    lanes.innerHTML = '';
    if (!tracks.length) {
      const empty = document.createElement('div');
      empty.className = 'studio-empty';
      empty.innerHTML = `
        <div>${icon('audio-lines')}</div>
        <strong>Your timeline is empty</strong>
        <p>Add a song or stems, then drag, trim and arrange clips.</p>
        <button class="btn btn-sm btn-primary" type="button" data-empty-add>${icon('plus')} Add audio</button>
      `;
      empty.querySelector('[data-empty-add]').addEventListener('click', openAddModal);
      lanes.appendChild(empty);
      return;
    }
    tracks.forEach((track) => {
      const lane = document.createElement('div');
      lane.className = 'studio-track-lane';
      lane.dataset.track = track.id;
      for (const clip of track.clips) {
        lane.appendChild(buildClipElement(track, clip));
      }
      lanes.appendChild(lane);
    });
  }

  function buildClipElement(track, clip) {
    const element = document.createElement('div');
    element.className = `studio-clip ${clip.id === selectedClipId ? 'selected' : ''}`;
    element.dataset.clip = clip.id;
    element.style.left = `${clip.start * pps}px`;
    element.style.width = `${Math.max(4, clip.duration * pps)}px`;
    element.style.setProperty('--clip-color', track.color);
    element.style.background = `linear-gradient(180deg, ${hexToRgba(track.color, 0.42)}, ${hexToRgba(track.color, 0.16)})`;
    element.style.borderColor = hexToRgba(track.color, 0.8);
    element.innerHTML = `
      <span class="clip-label">${escapeHtml(clip.file.name.replace(/\.[^.]+$/, ''))} · ${formatTime(clip.duration)}</span>
      <canvas height="48"></canvas>
      <span class="handle left" data-handle="left"></span>
      <span class="handle right" data-handle="right"></span>
    `;
    const clipCanvas = element.querySelector('canvas');
    requestAnimationFrame(() => drawPeaks(clipCanvas, clip.file.peaks || [], {
      color: hexToRgba(track.color, 0.95), height: 48,
    }));
    element.addEventListener('pointerdown', (event) => beginClipDrag(event, track, clip, element));
    if (clip.id === selectedClipId) selectClip(clip.id, false);
    return element;
  }

  function beginClipDrag(event, track, clip, element) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    selectClip(clip.id);
    const handle = event.target.closest('[data-handle]');
    const mode = handle ? handle.dataset.handle : 'move';
    const fileDuration = clip.file.duration || player.buffers.get(clip.fileId)?.duration || clip.offset + clip.duration;
    dragState = {
      mode, clip, track, element, startX: event.clientX,
      origStart: clip.start, origOffset: clip.offset, origDuration: clip.duration,
      fileDuration,
    };
    const onMove = (moveEvent) => {
      if (!dragState) return;
      const delta = (moveEvent.clientX - dragState.startX) / pps;
      const snapEnabled = !moveEvent.altKey;
      const snap = (value) => snapEnabled ? Math.round(value / grid) * grid : value;
      if (dragState.mode === 'move') {
        clip.start = Math.max(0, snap(dragState.origStart + delta));
      } else if (dragState.mode === 'left') {
        const end = dragState.origStart + dragState.origDuration;
        let nextStart = Math.max(0, Math.min(end - 0.05, snap(dragState.origStart + delta)));
        let nextOffset = dragState.origOffset + (nextStart - dragState.origStart);
        if (nextOffset < 0) {
          nextStart -= nextOffset;
          nextOffset = 0;
        }
        clip.start = Math.max(0, nextStart);
        clip.offset = nextOffset;
        clip.duration = Math.max(0.05, end - clip.start);
      } else if (dragState.mode === 'right') {
        const minEnd = dragState.origStart + 0.05;
        const maxEnd = dragState.origStart + Math.max(0.05, dragState.fileDuration - dragState.origOffset);
        const nextEnd = Math.max(minEnd, Math.min(maxEnd, snap(dragState.origStart + dragState.origDuration + delta)));
        clip.duration = Math.max(0.05, nextEnd - dragState.origStart);
      }
      element.style.left = `${clip.start * pps}px`;
      element.style.width = `${Math.max(4, clip.duration * pps)}px`;
      updateSelectionValues();
      updateStatus();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      dragState = null;
      player.setTracks(tracks);
      player.refresh();
      renderAll();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  }

  function selectClip(clipId, rerender = true) {
    selectedClipId = clipId;
    if (rerender) {
      root.querySelectorAll('.studio-clip').forEach((element) => {
        element.classList.toggle('selected', element.dataset.clip === clipId);
      });
      renderSelection();
    }
  }

  function renderSelection() {
    const found = selected();
    if (!found) {
      selectionBar.innerHTML = `<span class="studio-hint">${icon('mouse-pointer-2')} Select a clip to trim, split, duplicate or add fades.</span>`;
      refreshIcons();
      return;
    }
    const { clip, track } = found;
    const playheadTime = player.currentTime;
    const canSplit = playheadTime > clip.start + 0.03 && playheadTime < clip.start + clip.duration - 0.03;
    selectionBar.innerHTML = `
      <span class="channel-dot" style="--ch:${track.color}"></span>
      <strong class="small" style="max-width:220px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(clip.file.name)}</strong>
      <span class="tiny mono muted" data-sel-time>${formatTime(clip.start, { precise: true })} → ${formatTime(clip.start + clip.duration, { precise: true })}</span>
      <span class="sep" style="width:1px;height:22px;background:var(--line)"></span>
      <button class="btn btn-xs btn-outline" type="button" data-split>${icon('scissors')} Split at playhead</button>
      <button class="btn btn-xs btn-outline" type="button" data-duplicate>${icon('copy')} Duplicate</button>
      <button class="btn btn-xs btn-ghost" type="button" data-delete-clip>${icon('trash-2')} Delete</button>
      <span class="sep" style="width:1px;height:22px;background:var(--line)"></span>
      <label class="studio-hint" style="display:flex;align-items:center;gap:6px">Fade in
        <input type="range" min="0" max="${Math.max(0.1, Math.min(10, clip.duration)).toFixed(2)}" step="0.05" value="${clip.fadeIn || 0}" data-fade-in style="width:76px">
        <output class="tiny mono" data-fade-in-out>${Number(clip.fadeIn || 0).toFixed(2)}s</output>
      </label>
      <label class="studio-hint" style="display:flex;align-items:center;gap:6px">Fade out
        <input type="range" min="0" max="${Math.max(0.1, Math.min(10, clip.duration)).toFixed(2)}" step="0.05" value="${clip.fadeOut || 0}" data-fade-out style="width:76px">
        <output class="tiny mono" data-fade-out-out>${Number(clip.fadeOut || 0).toFixed(2)}s</output>
      </label>
      <label class="studio-hint" style="display:flex;align-items:center;gap:6px;margin-left:auto">Gain
        <input type="range" min="0" max="200" step="1" value="${Math.round((clip.gain ?? 1) * 100)}" data-clip-gain style="width:80px">
        <output class="tiny mono" data-clip-gain-out>${Math.round((clip.gain ?? 1) * 100)}%</output>
      </label>
    `;
    selectionBar.querySelector('[data-split]').addEventListener('click', () => splitAtPlayhead(clip));
    selectionBar.querySelector('[data-duplicate]').addEventListener('click', () => duplicateClip(track, clip));
    selectionBar.querySelector('[data-delete-clip]').addEventListener('click', () => deleteClip(track, clip));
    const fadeIn = selectionBar.querySelector('[data-fade-in]');
    const fadeOut = selectionBar.querySelector('[data-fade-out]');
    const gain = selectionBar.querySelector('[data-clip-gain]');
    fadeIn.addEventListener('input', () => {
      clip.fadeIn = Number(fadeIn.value);
      selectionBar.querySelector('[data-fade-in-out]').textContent = `${clip.fadeIn.toFixed(2)}s`;
      fadeIn.style.setProperty('--fill', `${(clip.fadeIn / Number(fadeIn.max)) * 100}%`);
    });
    fadeOut.addEventListener('input', () => {
      clip.fadeOut = Number(fadeOut.value);
      selectionBar.querySelector('[data-fade-out-out]').textContent = `${clip.fadeOut.toFixed(2)}s`;
      fadeOut.style.setProperty('--fill', `${(clip.fadeOut / Number(fadeOut.max)) * 100}%`);
    });
    gain.addEventListener('input', () => {
      clip.gain = Number(gain.value) / 100;
      selectionBar.querySelector('[data-clip-gain-out]').textContent = `${gain.value}%`;
      gain.style.setProperty('--fill', `${(Number(gain.value) / 200) * 100}%`);
    });
    const apply = () => {
      player.setTracks(tracks);
      player.refresh();
      renderAll();
    };
    fadeIn.addEventListener('change', apply);
    fadeOut.addEventListener('change', apply);
    gain.addEventListener('change', apply);
    [fadeIn, fadeOut, gain].forEach((input) => {
      input.style.setProperty('--fill', `${(Number(input.value) / Number(input.max)) * 100}%`);
    });
    refreshIcons();
  }

  function updateSelectionValues() {
    const found = selected();
    if (!found) return;
    const el = selectionBar.querySelector('[data-sel-time]');
    if (el) el.textContent = `${formatTime(found.clip.start, { precise: true })} → ${formatTime(found.clip.start + found.clip.duration, { precise: true })}`;
  }

  function splitAtPlayhead(clip) {
    const playheadTime = player.currentTime;
    const found = findClip(clip.id);
    if (!found) return;
    if (playheadTime <= clip.start + 0.03 || playheadTime >= clip.start + clip.duration - 0.03) {
      toast('Move the playhead inside the selected clip first.', 'warn');
      return;
    }
    const firstDuration = playheadTime - clip.start;
    const second = {
      ...clip,
      id: uid('clip'),
      start: playheadTime,
      offset: clip.offset + firstDuration,
      duration: clip.duration - firstDuration,
      fadeIn: 0,
    };
    clip.duration = firstDuration;
    clip.fadeOut = 0;
    found.track.clips.push(second);
    selectedClipId = second.id;
    player.setTracks(tracks);
    player.refresh();
    renderAll();
    toast('Clip split at the playhead.', 'success');
  }

  function duplicateClip(track, clip) {
    const copy = {
      ...clip,
      id: uid('clip'),
      start: clip.start + clip.duration,
    };
    track.clips.push(copy);
    selectedClipId = copy.id;
    player.setTracks(tracks);
    player.refresh();
    renderAll();
  }

  function deleteClip(track, clip) {
    track.clips = track.clips.filter((item) => item.id !== clip.id);
    selectedClipId = null;
    player.setTracks(tracks);
    player.refresh();
    renderAll();
  }

  function removeTrack(track) {
    tracks = tracks.filter((item) => item.id !== track.id);
    if (selected()?.track?.id === track.id) selectedClipId = null;
    player.setTracks(tracks);
    player.refresh();
    renderAll();
    toast('Track removed.', 'info');
  }

  async function addFile(file, { at = 0, silent = false } = {}) {
    if (tracks.length >= 24) {
      toast('The studio supports at most 24 tracks.', 'warn');
      return false;
    }
    if (allClips().length >= 300) {
      toast('The studio supports at most 300 clips.', 'warn');
      return false;
    }
    try {
      await player.loadFiles([file]);
    } catch (error) {
      toast(error.message || `Could not decode ${file.name}.`, 'error', 'Could not add audio');
      return false;
    }
    const bufferDuration = player.buffers.get(file.id)?.duration;
    const duration = Number(file.duration) || bufferDuration || 0;
    if (!duration) {
      toast(`${file.name} has no playable audio.`, 'error');
      return false;
    }
    const track = {
      id: uid('track'), name: file.name.replace(/\.[^.]+$/, ''), color: trackColor(),
      file, gain: 1, mute: false, solo: false,
      clips: [{
        id: uid('clip'), fileId: file.id, file,
        start: Math.max(0, at), offset: 0, duration,
        gain: 1, fadeIn: 0, fadeOut: 0,
      }],
    };
    tracks.push(track);
    selectedClipId = track.clips[0].id;
    player.setTracks(tracks);
    renderAll();
    if (!silent) toast(`${file.name} added to the timeline.`, 'success');
    return true;
  }

  async function addFiles(files, { stack = false } = {}) {
    if (!files?.length) return;
    loadingFiles = true;
    const addButton = root.querySelector('[data-add]');
    setButtonBusy(addButton, true, 'Loading audio…');
    try {
      for (const file of files) {
        await addFile(file, { at: 0, silent: true });
      }
      toast(`${files.length} file${files.length === 1 ? '' : 's'} added.`, 'success');
    } finally {
      loadingFiles = false;
      setButtonBusy(addButton, false);
    }
  }

  async function openAddModal() {
    if (loadingFiles) return;
    const modal = openModal({
      title: 'Add audio to the studio',
      subtitle: 'Upload a new file or pick something already in your local library.',
      wide: true,
      body: `
        <div class="stack" style="gap:12px">
          <div data-zone></div>
          <div class="split"><span class="small muted">Recent library files</span><a class="tiny" href="#/home">Open home</a></div>
          <div class="stack" style="gap:6px;max-height:280px;overflow:auto" data-recent>
            <div class="skeleton" style="height:54px"></div>
          </div>
        </div>
      `,
    });
    const zone = createUploadZone({
      label: 'Drop audio here to add a track',
      hint: 'or click to choose an audio file',
      compact: true,
      onFile: async (file) => {
        modal.close();
        await addFiles([file]);
      },
    });
    modal.element.querySelector('[data-zone]').appendChild(zone.element);
    const recent = modal.element.querySelector('[data-recent]');
    try {
      const data = await api.recent(16);
      const files = data.files || [];
      recent.innerHTML = '';
      if (!files.length) recent.innerHTML = emptyState('inbox', 'No recent files', 'Upload one above to begin.');
      for (const file of files) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'file-card';
        row.style.cssText = 'text-align:left;width:100%;cursor:pointer';
        row.innerHTML = `
          <div class="file-thumb">${icon('file-audio')}</div>
          <div class="file-meta">
            <div class="file-name">${escapeHtml(file.name)}</div>
            <div class="file-sub"><span class="badge" style="color:${extColor(file.ext)}">${escapeHtml(fileTypeLabel(file.ext))}</span><span>${escapeHtml(audioMetaLine(file))}</span></div>
          </div>
          <span class="btn btn-xs btn-outline">Add</span>
        `;
        row.addEventListener('click', async () => {
          modal.close();
          await addFiles([file]);
        });
        recent.appendChild(row);
      }
      refreshIcons();
    } catch (error) {
      recent.innerHTML = notice('warn', 'Library unavailable', escapeHtml(error.message));
      refreshIcons();
    }
  }

  async function openLibrary() {
    const modal = openModal({
      title: 'Recent library files',
      subtitle: 'All files stay on this computer.',
      wide: true,
      body: '<div class="stack" data-list><div class="skeleton" style="height:54px"></div></div>',
    });
    const list = modal.element.querySelector('[data-list]');
    try {
      const data = await api.recent(24);
      const files = data.files || [];
      list.innerHTML = '';
      if (!files.length) list.innerHTML = emptyState('inbox', 'The library is empty', 'Upload a song from Home or the add dialog.');
      for (const file of files) {
        const row = document.createElement('div');
        row.className = 'split';
        row.style.cssText = 'padding:8px 10px;border:1px solid var(--line);border-radius:8px';
        row.innerHTML = `
          <div style="min-width:0;display:flex;gap:9px;align-items:center">
            <span class="badge" style="color:${extColor(file.ext)}">${escapeHtml(fileTypeLabel(file.ext))}</span>
            <div style="min-width:0">
              <div class="small" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(file.name)}</div>
              <div class="tiny muted">${escapeHtml(audioMetaLine(file))} · ${escapeHtml(formatDate(file.created_at))}</div>
            </div>
          </div>
          <div class="row" style="gap:4px">
            <button class="btn btn-xs btn-outline" type="button" data-add>Add</button>
            <a class="icon-btn" href="${escapeHtml(file.download_url)}" download title="Download" aria-label="Download">${icon('download')}</a>
          </div>
        `;
        row.querySelector('[data-add]').addEventListener('click', async () => {
          modal.close();
          await addFiles([file]);
        });
        list.appendChild(row);
      }
      refreshIcons();
    } catch (error) {
      list.innerHTML = notice('warn', 'Library unavailable', escapeHtml(error.message));
      refreshIcons();
    }
  }

  function seek(time) {
    const target = Math.max(0, Math.min(timelineDuration() || 0, time));
    player.seek(target).catch(() => {});
    playhead.style.left = `${target * pps}px`;
    timeEl.textContent = `${formatTime(target)} / ${formatTime(timelineDuration())}`;
    renderSelection();
  }

  async function togglePlay() {
    try {
      if (!allClips().length) {
        toast('Add audio to the timeline first.', 'info');
        return;
      }
      await player.toggle();
    } catch (error) {
      toast(error.message, 'error', 'Playback unavailable');
    }
  }

  function openExport() {
    const modal = openModal({
      title: 'Export studio mix',
      subtitle: `${tracks.length} tracks · ${formatTime(timelineDuration())}`,
      body: `
        <div class="stack" style="gap:12px">
          <div class="notice info">${icon('info')}<div>The server renders every audible clip offline, respecting track mute, solo, clip gain, fades and start positions.</div></div>
          <div class="control">
            <span class="control-label">Formats</span>
            <div class="chip-row" data-modal-formats>
              ${['wav', 'mp3', 'flac'].map((format) => `<button class="chip ${formats.has(format) ? 'active' : ''}" type="button" data-mf="${format}">${icon(formats.has(format) ? 'check' : 'circle')} ${format.toUpperCase()}</button>`).join('')}
            </div>
          </div>
          <div class="panel-soft small">${icon('hard-drive')} Export length: <span class="mono">${formatTime(timelineDuration())}</span> · outputs go to <span class="mono">output/</span></div>
        </div>
      `,
      actions: [
        { label: 'Cancel', variant: 'btn-ghost' },
        {
          label: 'Render mix', variant: 'btn-primary', icon: 'download',
          onClick: () => {
            formats.clear();
            for (const value of modalFormats) formats.add(value);
            startExport();
          },
        },
      ],
    });
    const modalFormats = new Set(formats);
    modal.element.querySelectorAll('[data-mf]').forEach((button) => {
      button.addEventListener('click', () => {
        const format = button.dataset.mf;
        if (modalFormats.has(format) && modalFormats.size > 1) modalFormats.delete(format);
        else modalFormats.add(format);
        if (format === 'wav') modalFormats.add('wav');
        button.classList.toggle('active', modalFormats.has(format));
        button.querySelector('i')?.setAttribute('data-lucide', modalFormats.has(format) ? 'check' : 'circle');
        refreshIcons();
      });
    });
  }

  async function startExport() {
    if (!allClips().length) return;
    player.pause();
    setButtonBusy(exportButton, true, 'Rendering…');
    jobPanel.show('Rendering the studio mix');
    results.classList.add('hidden');
    jobController?.abort();
    jobController = new AbortController();
    const payloadTracks = tracks.map((track) => ({
      gain: Number(track.gain ?? 1),
      mute: Boolean(track.mute),
      solo: Boolean(track.solo),
      clips: track.clips.map((clip) => ({
        file_id: clip.fileId,
        start: Number(clip.start.toFixed(4)),
        offset: Number(clip.offset.toFixed(4)),
        duration: Number(clip.duration.toFixed(4)),
        gain: Number((clip.gain ?? 1).toFixed(4)),
        fade_in: Number((clip.fadeIn || 0).toFixed(4)),
        fade_out: Number((clip.fadeOut || 0).toFixed(4)),
      })),
    }));
    try {
      const job = await runJob(
        () => api.studioMix({
          tracks: payloadTracks,
          duration: Number(timelineDuration().toFixed(4)),
          formats: Array.from(formats),
        }),
        {
          signal: jobController.signal,
          onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
        },
      );
      if (disposed) return;
      jobPanel.done('Studio mix rendered.');
      await showResult(job.result);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide(); toast('Mix export cancelled.', 'info');
      } else {
        jobPanel.error(error.message); toast(error.message, 'error', 'Mix export failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(exportButton, false);
    }
  }

  async function showResult(result) {
    results.classList.remove('hidden');
    resultMeta.textContent = `${result.track_count} tracks · ${result.clip_count} clips · ${formatTime(result.duration)}`;
    const files = result.files || [];
    const preview = files.find((file) => file.ext === 'wav') || files.find((file) => file.ext === 'mp3') || files[0];
    playerSlot.innerHTML = '<div class="skeleton" style="height:160px"></div>';
    downloadsSlot.innerHTML = '';
    if (preview) {
      try {
        if (resultTimer) { clearTimeout(resultTimer); resultTimer = null; }
        if (engine) engine.destroy();
        engine = new AudioEngine();
        await engine.load([{ id: preview.id, url: preview.media_url, name: preview.name }]);
        if (disposed) return;
        const section = createPlayerSection({ engine, title: 'Mix preview', subtitle: 'Rendered on the local server.' });
        playerSlot.replaceChildren(section.element);
        resultRow = createTrackRow({ file: preview, label: 'Studio mix', color: 'var(--primary)', engine, showMix: false });
        section.tracksContainer.appendChild(resultRow.element);
      } catch (error) {
        playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message));
        refreshIcons();
      }
    }
    downloadsSlot.appendChild(createDownloadSection(files, null, { title: 'Download studio mix' }));
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Studio mix exported.', 'success');
  }

  playButton.addEventListener('click', togglePlay);
  stopButton.addEventListener('click', () => {
    player.stop();
    playhead.style.left = '0px';
  });
  exportButton.addEventListener('click', openExport);
  masterInput.addEventListener('input', () => player.setMasterVolume(Number(masterInput.value) / 100));
  masterInput.style.setProperty('--fill', '90%');
  zoomInput.addEventListener('input', () => {
    const centerTime = (scroll.scrollLeft + scroll.clientWidth / 2) / pps;
    pps = Number(zoomInput.value);
    updateTimelineWidth();
    renderLanes();
    scroll.scrollLeft = Math.max(0, centerTime * pps - scroll.clientWidth / 2);
    playhead.style.left = `${player.currentTime * pps}px`;
  });
  gridSelect.addEventListener('change', () => {
    grid = Number(gridSelect.value);
    canvas.style.setProperty('--grid-size', `${Math.max(8, grid * pps)}px`);
  });
  root.querySelector('[data-add]').addEventListener('click', openAddModal);
  root.querySelector('[data-library]').addEventListener('click', openLibrary);
  root.querySelector('[data-new]').addEventListener('click', async () => {
    if (!tracks.length) return;
    const ok = await confirmDialog({
      title: 'Start a new project?',
      message: 'The current timeline is cleared. Audio files remain in your library and outputs are untouched.',
      confirmText: 'Clear timeline',
      danger: true,
    });
    if (!ok) return;
    player.stop();
    tracks = [];
    selectedClipId = null;
    player.setTracks([]);
    renderAll();
  });

  // Timeline click / scrub, but not when interacting with a clip.
  canvas.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.studio-clip')) return;
    if (event.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    const time = Math.max(0, (event.clientX - rect.left) / pps);
    seek(time);
    scrubbing = true;
    const onMove = (moveEvent) => {
      if (!scrubbing) return;
      const x = Math.max(0, (moveEvent.clientX - rect.left) / pps);
      seek(x);
    };
    const onUp = () => {
      scrubbing = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  });

  const onKey = (event) => {
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    if (event.code === 'Space') {
      event.preventDefault();
      togglePlay();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      const found = selected();
      if (found) {
        event.preventDefault();
        deleteClip(found.track, found.clip);
      }
    }
  };
  document.addEventListener('keydown', onKey);

  let resizeObserver = null;
  if (window.ResizeObserver) {
    resizeObserver = new ResizeObserver(() => {
      updateTimelineWidth();
      playhead.style.left = `${player.currentTime * pps}px`;
    });
    resizeObserver.observe(scroll);
  }

  // Initial file from Home / another tool.
  const initial = await resolveInitialFile(ctx.query || {});
  if (initial) await addFiles([initial]);

  // Stems page may hand off several stems at once.
  try {
    const raw = sessionStorage.getItem('vocalremover.studioImport');
    if (raw) {
      const imports = JSON.parse(raw);
      sessionStorage.removeItem('vocalremover.studioImport');
      if (Array.isArray(imports) && imports.length) await addFiles(imports);
    }
  } catch { /* noop */ }

  renderAll();
  updateTimelineWidth();
  refreshIcons();

  return () => {
    disposed = true;
    document.removeEventListener('keydown', onKey);
    resizeObserver?.disconnect();
    if (resultTimer) clearTimeout(resultTimer);
    jobController?.abort();
    player.destroy();
    resultRow?.destroy();
    if (engine) engine.destroy();
    jobPanel.hide();
  };
}

function hexToRgba(hex, alpha) {
  const value = String(hex || '#a78bfa').replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const int = parseInt(full, 16);
  const r = (int >> 16) & 255;
  const g = (int >> 8) & 255;
  const b = int & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}
