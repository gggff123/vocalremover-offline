/* Sample-synchronised Web Audio playback engine for previews and multi-track stems. */
import { fetchAudioBuffer } from './api.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export class AudioEngine {
  constructor({ masterVolume = 1 } = {}) {
    this.ctx = null;
    this.master = null;
    this.tracks = [];
    this.duration = 0;
    this.position = 0;
    this.playing = false;
    this.masterVolume = masterVolume;
    this._startContextTime = 0;
    this._pausedAt = 0;
    this._endTimer = null;
    this._raf = null;
    this._stopping = false;
    this._listeners = new Map();
    this._destroyed = false;
  }

  on(event, callback) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(callback);
    return () => this.off(event, callback);
  }

  off(event, callback) {
    this._listeners.get(event)?.delete(callback);
  }

  _emit(event, ...args) {
    for (const callback of this._listeners.get(event) || []) {
      try { callback(...args); } catch { /* a listener should not break playback */ }
    }
  }

  async ensureContext() {
    if (this.ctx) return this.ctx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('This browser does not support the Web Audio API.');
    this.ctx = new Ctx({ latencyHint: 'interactive' });
    this.master = this.ctx.createGain();
    this.master.gain.value = this.masterVolume;
    this.master.connect(this.ctx.destination);
    return this.ctx;
  }

  async load(tracks, { onProgress = null } = {}) {
    await this.ensureContext();
    this.stop();
    this._clearTracks();
    this.tracks = tracks.map((track) => ({
      ...track,
      gain: track.gain ?? 1,
      muted: Boolean(track.muted),
      solo: Boolean(track.solo),
      buffer: null,
      gainNode: null,
      source: null,
    }));
    this.duration = 0;
    let completed = 0;
    const total = Math.max(1, this.tracks.length);
    await Promise.all(this.tracks.map(async (track) => {
      if (this._destroyed) return;
      let buffer = null;
      try {
        buffer = await fetchAudioBuffer(track.url, this.ctx);
      } catch (error) {
        error.track = track;
        throw error;
      }
      track.buffer = buffer;
      track.gainNode = this.ctx.createGain();
      track.gainNode.gain.value = this._effectiveGain(track);
      track.gainNode.connect(this.master);
      this.duration = Math.max(this.duration, buffer.duration);
      completed += 1;
      if (onProgress) onProgress(completed / total);
    }));
    if (this._destroyed) return 0;
    this.position = clamp(this.position, 0, this.duration);
    this._emit('loaded', { duration: this.duration, tracks: this.tracks });
    this._emitTime();
    return this.duration;
  }

  get currentTime() {
    if (!this.ctx) return this._pausedAt;
    if (!this.playing) return this._pausedAt;
    const now = this.ctx.currentTime;
    return clamp(now - this._startContextTime, 0, this.duration);
  }

  async play(from = null) {
    if (!this.tracks.length || this.duration <= 0) {
      throw new Error('There is no audio loaded to play.');
    }
    await this.ensureContext();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (this.playing) this._stopSources();
    let offset = Number.isFinite(from) ? Number(from) : this._pausedAt;
    if (offset >= this.duration - 0.02) offset = 0;
    offset = clamp(offset, 0, Math.max(0, this.duration - 0.02));
    this._startContextTime = this.ctx.currentTime + 0.035 - offset;
    this._pausedAt = offset;
    this._playingStart = this.ctx.currentTime + 0.035;
    this.playing = true;
    this._stopping = false;
    const anySolo = this.tracks.some((track) => track.solo);
    for (const track of this.tracks) {
      if (!track.buffer) continue;
      if (track.muted || (anySolo && !track.solo)) continue;
      if (offset >= track.buffer.duration) continue;
      const source = this.ctx.createBufferSource();
      source.buffer = track.buffer;
      source.connect(track.gainNode);
      source.start(this._playingStart, offset);
      track.source = source;
    }
    this._emit('state', { playing: true });
    this._emitTime();
    this._startTick();
    clearTimeout(this._endTimer);
    const remaining = Math.max(0, this.duration - offset);
    this._endTimer = setTimeout(() => {
      if (!this.playing) return;
      this.playing = false;
      this._pausedAt = this.duration;
      this._stopSources();
      this._emit('state', { playing: false });
      this._emit('ended');
      this._emitTime();
    }, remaining * 1000 + 80);
  }

  pause() {
    if (!this.playing) return;
    this._pausedAt = clamp(this.currentTime, 0, this.duration);
    this.playing = false;
    this._stopSources();
    this._emit('state', { playing: false });
    this._emitTime();
  }

  async toggle() {
    if (this.playing) { this.pause(); return; }
    await this.play();
  }

  stop() {
    this.playing = false;
    this._pausedAt = 0;
    this._stopSources();
    this._emit('state', { playing: false });
    this._emitTime();
  }

  async seek(time) {
    const target = clamp(Number(time) || 0, 0, this.duration || 0);
    if (this.playing) {
      await this.play(target);
    } else {
      this._pausedAt = target;
      this.position = target;
      this._emitTime();
    }
  }

  _stopSources() {
    this._stopping = true;
    clearTimeout(this._endTimer);
    this._endTimer = null;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    for (const track of this.tracks) {
      if (track.source) {
        try {
          track.source.onended = null;
          track.source.stop();
          track.source.disconnect();
        } catch { /* already stopped */ }
        track.source = null;
      }
    }
    this._stopping = false;
  }

  _startTick() {
    if (this._raf) cancelAnimationFrame(this._raf);
    const tick = () => {
      if (!this.playing) return;
      this._emitTime();
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  _emitTime() {
    const current = this.currentTime;
    this.position = current;
    this._emit('time', { current, duration: this.duration, playing: this.playing });
  }

  _effectiveGain(track) {
    const anySolo = this.tracks.some((item) => item.solo);
    if (track.muted || (anySolo && !track.solo)) return 0;
    return clamp((track.gain ?? 1) * this.masterVolume, 0, 2);
  }

  _applyGains() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const track of this.tracks) {
      if (!track.gainNode) continue;
      const value = this._effectiveGain(track);
      try { track.gainNode.gain.setTargetAtTime(value, now, 0.015); }
      catch { track.gainNode.gain.value = value; }
    }
  }

  setTrackVolume(id, value) {
    const track = this.tracks.find((item) => item.id === id);
    if (!track) return;
    track.gain = clamp(Number(value), 0, 1.5);
    this._applyGains();
    this._emit('mix', this.tracks);
  }

  setMute(id, muted) {
    const track = this.tracks.find((item) => item.id === id);
    if (!track) return;
    track.muted = Boolean(muted);
    this._applyGains();
    this._emit('mix', this.tracks);
  }

  setSolo(id, solo) {
    const track = this.tracks.find((item) => item.id === id);
    if (!track) return;
    track.solo = Boolean(solo);
    this._applyGains();
    this._emit('mix', this.tracks);
  }

  clearSolo() {
    for (const track of this.tracks) track.solo = false;
    this._applyGains();
    this._emit('mix', this.tracks);
  }

  setMasterVolume(value) {
    this.masterVolume = clamp(Number(value), 0, 1);
    if (this.master) this.master.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    this._applyGains();
  }

  getTrack(id) {
    return this.tracks.find((item) => item.id === id);
  }

  _clearTracks() {
    this._stopSources();
    for (const track of this.tracks) {
      try { track.gainNode?.disconnect(); } catch { /* noop */ }
    }
    this.tracks = [];
    this.duration = 0;
    this._pausedAt = 0;
    this.position = 0;
  }

  destroy() {
    this._destroyed = true;
    this._stopSources();
    this._clearTracks();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this._listeners.clear();
  }
}

export function createTransport(engine, { onSeek = null, compact = false } = {}) {
  const element = document.createElement('div');
  element.className = 'transport';
  element.innerHTML = `
    <button class="play-btn ${compact ? 'sm' : ''}" type="button" data-play aria-label="Play">
      <i data-lucide="play"></i>
    </button>
    <div class="time"><span data-current>0:00</span> <span class="tot">/ <span data-duration>0:00</span></span></div>
    <div class="seek">
      <input type="range" min="0" max="1000" value="0" step="1" aria-label="Playback position" data-seek>
    </div>
    <button class="icon-btn" type="button" data-stop aria-label="Stop" title="Stop">
      <i data-lucide="square"></i>
    </button>
  `;
  const playButton = element.querySelector('[data-play]');
  const currentEl = element.querySelector('[data-current]');
  const durationEl = element.querySelector('[data-duration]');
  const seek = element.querySelector('[data-seek]');
  let seeking = false;
  let duration = 0;

  const paint = ({ current = 0, duration: total = duration, playing = false } = {}) => {
    duration = total || duration;
    currentEl.textContent = formatSeconds(current);
    durationEl.textContent = formatSeconds(duration);
    if (!seeking) {
      seek.value = String(duration > 0 ? Math.round((current / duration) * 1000) : 0);
    }
    playButton.innerHTML = `<i data-lucide="${playing ? 'pause' : 'play'}"></i>`;
    playButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    if (window.lucide?.createIcons) {
      try { window.lucide.createIcons({ attrs: { 'stroke-width': 1.8 } }); } catch { /* noop */ }
    }
  };
  const offTime = engine.on('time', paint);
  const offState = engine.on('state', () => paint({
    current: engine.currentTime, duration: engine.duration, playing: engine.playing,
  }));
  const offLoaded = engine.on('loaded', ({ duration: total }) => {
    duration = total;
    paint({ current: 0, duration: total, playing: false });
  });
  const offEnded = engine.on('ended', () => paint({ current: 0, duration, playing: false }));

  playButton.addEventListener('click', async () => {
    try { await engine.toggle(); } catch (error) { console.error(error); }
  });
  element.querySelector('[data-stop]').addEventListener('click', () => engine.stop());
  seek.addEventListener('input', () => {
    seeking = true;
    rangePaint(seek);
    const target = (Number(seek.value) / 1000) * duration;
    currentEl.textContent = formatSeconds(target);
    if (onSeek) onSeek(target);
  });
  seek.addEventListener('change', async () => {
    const target = (Number(seek.value) / 1000) * duration;
    seeking = false;
    await engine.seek(target);
  });
  duration = Number(engine.duration) || 0;
  paint({ current: engine.currentTime || 0, duration, playing: Boolean(engine.playing) });
  return {
    element,
    setDuration(total) { duration = total; paint({ duration: total }); },
    paint,
    destroy() {
      offTime(); offState(); offLoaded(); offEnded();
    },
  };
}

function formatSeconds(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return '0:00';
  const mins = Math.floor(value / 60);
  const secs = Math.floor(value % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function rangePaint(input) {
  const value = Number(input.value || 0);
  input.style.setProperty('--fill', `${(value / Number(input.max || 1000)) * 100}%`);
}
