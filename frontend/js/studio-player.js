/* Multitrack clip playback for the Studio. Sample-synced scheduling via Web Audio. */
import { fetchAudioBuffer } from './api.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export class StudioPlayer {
  constructor({ masterVolume = 0.9 } = {}) {
    this.ctx = null;
    this.master = null;
    this.masterVolume = masterVolume;
    this.buffers = new Map();
    this.tracks = [];
    this.duration = 0;
    this.playing = false;
    this._pausedAt = 0;
    this._startContextTime = 0;
    this._sources = [];
    this._raf = null;
    this._endTimer = null;
    this._listeners = new Map();
    this._destroyed = false;
  }

  on(event, callback) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(callback);
    return () => this._listeners.get(event)?.delete(callback);
  }

  _emit(event, ...args) {
    for (const callback of this._listeners.get(event) || []) {
      try { callback(...args); } catch { /* noop */ }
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

  async loadFiles(files, { onProgress = null } = {}) {
    await this.ensureContext();
    const unique = [];
    for (const file of files || []) {
      if (!file?.id || this.buffers.has(file.id)) continue;
      unique.push(file);
    }
    let done = 0;
    await Promise.all(unique.map(async (file) => {
      if (this._destroyed) return;
      const buffer = await fetchAudioBuffer(file.media_url, this.ctx);
      this.buffers.set(file.id, buffer);
      done += 1;
      if (onProgress) onProgress(done / Math.max(1, unique.length));
    }));
  }

  setTracks(tracks) {
    this.tracks = tracks || [];
    this._recalculateDuration();
    return this.duration;
  }

  _recalculateDuration() {
    let longest = 0;
    for (const track of this.tracks) {
      for (const clip of track.clips || []) {
        longest = Math.max(longest, Number(clip.start || 0) + Number(clip.duration || 0));
      }
    }
    this.duration = longest;
    this._pausedAt = clamp(this._pausedAt, 0, this.duration);
    this._emit('duration', this.duration);
    return longest;
  }

  get currentTime() {
    if (!this.playing || !this.ctx) return this._pausedAt;
    return clamp(this.ctx.currentTime - this._startContextTime, 0, this.duration);
  }

  async play(from = null) {
    if (!this.tracks.length) throw new Error('Add at least one track to the studio.');
    await this.ensureContext();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this._stopSources();
    this._recalculateDuration();
    if (this.duration <= 0) throw new Error('The timeline is empty.');
    let offset = Number.isFinite(from) ? Number(from) : this._pausedAt;
    if (offset >= this.duration - 0.01) offset = 0;
    offset = clamp(offset, 0, Math.max(0, this.duration - 0.01));
    const when = this.ctx.currentTime + 0.045;
    this._startContextTime = when - offset;
    this._pausedAt = offset;
    this.playing = true;
    const anySolo = this.tracks.some((track) => track.solo);
    for (const track of this.tracks) {
      if (track.mute || (anySolo && !track.solo)) continue;
      const trackGainValue = clamp(Number(track.gain ?? 1), 0, 2);
      if (trackGainValue <= 0.0001) continue;
      const trackGain = this.ctx.createGain();
      trackGain.gain.value = trackGainValue;
      trackGain.connect(this.master);
      for (const clip of track.clips || []) {
        const buffer = this.buffers.get(clip.fileId);
        if (!buffer) continue;
        const clipStart = Number(clip.start) || 0;
        const clipDuration = Number(clip.duration) || 0;
        const clipEnd = clipStart + clipDuration;
        if (clipDuration <= 0 || clipEnd <= offset + 0.001) continue;
        const startsNow = clipStart < offset;
        const localStart = startsNow ? clamp(offset - clipStart, 0, clipDuration) : 0;
        const srcOffset = clamp((Number(clip.offset) || 0) + localStart, 0, Math.max(0, buffer.duration - 0.002));
        if (srcOffset >= buffer.duration) continue;
        const playDuration = Math.min(clipDuration - localStart, buffer.duration - srcOffset);
        if (playDuration <= 0.001) continue;
        const scheduledAt = startsNow ? when : when + (clipStart - offset);
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        const clipGain = this.ctx.createGain();
        const baseGain = clamp(Number(clip.gain ?? 1), 0, 2);
        const fadeIn = Math.max(0, Number(clip.fadeIn) || 0);
        const fadeOut = Math.max(0, Number(clip.fadeOut) || 0);
        clipGain.gain.setValueAtTime(baseGain, scheduledAt);
        if (fadeIn > 0.001) {
          const remainingFade = Math.max(0, fadeIn - localStart);
          if (remainingFade > 0.001) {
            const initial = baseGain * clamp(localStart / fadeIn, 0, 1);
            clipGain.gain.setValueAtTime(initial, scheduledAt);
            clipGain.gain.linearRampToValueAtTime(baseGain, scheduledAt + Math.min(remainingFade, playDuration));
          }
        }
        if (fadeOut > 0.001) {
          const fadeStart = scheduledAt + Math.max(0, playDuration - fadeOut);
          clipGain.gain.setValueAtTime(baseGain, fadeStart);
          clipGain.gain.linearRampToValueAtTime(0.0001, scheduledAt + playDuration);
        }
        source.connect(clipGain);
        clipGain.connect(trackGain);
        source.start(scheduledAt, srcOffset, playDuration);
        this._sources.push({ source, nodes: [clipGain, trackGain] });
      }
    }
    if (!this._sources.length) {
      this.playing = false;
      this._pausedAt = offset;
      throw new Error('Nothing is audible at this position. Check mute and solo states.');
    }
    this._emit('state', { playing: true });
    this._emitTime();
    this._startTick();
    clearTimeout(this._endTimer);
    this._endTimer = setTimeout(() => {
      if (!this.playing) return;
      this.playing = false;
      this._pausedAt = this.duration;
      this._stopSources();
      this._emit('state', { playing: false });
      this._emit('ended');
      this._emitTime();
    }, Math.max(0, this.duration - offset) * 1000 + 90);
  }

  pause() {
    if (!this.playing) return;
    this._pausedAt = this.currentTime;
    this.playing = false;
    this._stopSources();
    this._emit('state', { playing: false });
    this._emitTime();
  }

  async toggle() {
    if (this.playing) this.pause();
    else await this.play();
  }

  stop() {
    this.playing = false;
    this._pausedAt = 0;
    this._stopSources();
    this._emit('state', { playing: false });
    this._emitTime();
  }

  async seek(time) {
    const target = clamp(Number(time) || 0, 0, this.duration);
    if (this.playing) await this.play(target);
    else {
      this._pausedAt = target;
      this._emitTime();
    }
  }

  async refresh() {
    this._recalculateDuration();
    if (this.playing) {
      const current = this.currentTime;
      try { await this.play(current); } catch { this.pause(); }
    } else {
      this._emitTime();
    }
  }

  setMasterVolume(value) {
    this.masterVolume = clamp(Number(value), 0, 1);
    if (this.master) this.master.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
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
    this._emit('time', {
      current: this.currentTime, duration: this.duration, playing: this.playing,
    });
  }

  _stopSources() {
    clearTimeout(this._endTimer);
    this._endTimer = null;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    for (const item of this._sources) {
      try { item.source.onended = null; item.source.stop(); } catch { /* noop */ }
      for (const node of item.nodes) {
        try { node.disconnect(); } catch { /* noop */ }
      }
    }
    this._sources = [];
  }

  destroy() {
    this._destroyed = true;
    this._stopSources();
    this.buffers.clear();
    this._listeners.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
