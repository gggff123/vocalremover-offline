/* Waveform rendering (WaveSurfer for static waveforms, canvas for studio clips). */

export class WaveformView {
  constructor(container, {
    peaks = [], duration = 0, height = 62, waveColor = '#7c5cf0',
    progressColor = '#22d3ee', onSeek = null, interactive = true,
  } = {}) {
    this.container = container;
    this.duration = Number(duration) || 0;
    this.peaks = Array.isArray(peaks) ? peaks : [];
    this.onSeek = onSeek;
    this.ws = null;
    this.destroyed = false;
    this._resizeObserver = null;
    container.innerHTML = `
      <div class="wave-wrap" style="height:${height}px">
        <div class="wave-stage" style="height:${height}px"></div>
        <div class="wave-playhead" style="height:${height}px"></div>
      </div>
    `;
    this.wrap = container.querySelector('.wave-wrap');
    this.stage = container.querySelector('.wave-stage');
    this.playhead = container.querySelector('.wave-playhead');
    this._render(height, waveColor, progressColor);
    if (interactive && onSeek) {
      this.wrap.addEventListener('pointerdown', (event) => {
        if (!this.duration) return;
        const rect = this.wrap.getBoundingClientRect();
        const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        this.setProgress(fraction);
        onSeek(fraction * this.duration, fraction);
      });
    }
  }

  _render(height, waveColor, progressColor) {
    if (!this.peaks.length) {
      const canvas = document.createElement('canvas');
      const ratio = window.devicePixelRatio || 1;
      const width = this.stage.clientWidth || 600;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      canvas.style.width = '100%';
      canvas.style.height = `${height}px`;
      const ctx = canvas.getContext('2d');
      ctx.scale(ratio, ratio);
      ctx.strokeStyle = 'rgba(255,255,255,.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();
      this.stage.appendChild(canvas);
      return;
    }
    if (!window.WaveSurfer) {
      this.stage.innerHTML = '<div class="muted small" style="padding:18px">Waveform preview unavailable.</div>';
      return;
    }
    try {
      this.ws = window.WaveSurfer.create({
        container: this.stage,
        peaks: [this.peaks],
        duration: this.duration || undefined,
        height,
        waveColor,
        progressColor,
        cursorWidth: 0,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        normalize: true,
        interact: false,
        fillParent: true,
        hideScrollbar: true,
        dragToSeek: false,
        autoScroll: false,
      });
      this._resizeObserver = new ResizeObserver(() => {
        if (this.destroyed) return;
        try { this.ws?.drawBuffer(); } catch { /* noop */ }
      });
      this._resizeObserver.observe(this.wrap);
    } catch (error) {
      console.warn('Waveform render failed', error);
      this.stage.innerHTML = '<div class="muted small" style="padding:18px">Waveform preview unavailable.</div>';
    }
  }

  setDuration(duration) {
    this.duration = Number(duration) || this.duration;
    if (this.ws && this.duration) {
      try { this.ws.options.duration = this.duration; } catch { /* noop */ }
    }
  }

  /** fraction 0..1 */
  setProgress(fraction) {
    if (!this.playhead) return;
    const value = Math.min(1, Math.max(0, Number(fraction) || 0));
    this.playhead.style.left = `${value * 100}%`;
    this.playhead.classList.toggle('visible', value > 0.001);
  }

  setTime(seconds) {
    if (!this.duration) return;
    this.setProgress(Number(seconds) / this.duration);
  }

  setColors(waveColor, progressColor) {
    if (!this.ws) return;
    try { this.ws.setOptions({ waveColor, progressColor }); } catch { /* noop */ }
  }

  destroy() {
    this.destroyed = true;
    this._resizeObserver?.disconnect();
    try { this.ws?.destroy(); } catch { /* noop */ }
    this.ws = null;
    if (this.container) this.container.innerHTML = '';
  }
}

export function drawPeaks(canvas, peaks, {
  color = 'rgba(196,181,253,.85)', background = 'transparent',
  height = null, line = false,
} = {}) {
  if (!canvas) return;
  const ratio = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || canvas.parentElement?.clientWidth || 240;
  const cssHeight = height || canvas.clientHeight || 48;
  canvas.width = Math.max(1, Math.floor(cssWidth * ratio));
  canvas.height = Math.max(1, Math.floor(cssHeight * ratio));
  canvas.style.height = `${cssHeight}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  if (background !== 'transparent') {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, cssWidth, cssHeight);
  }
  if (!peaks?.length) {
    ctx.strokeStyle = 'rgba(255,255,255,.12)';
    ctx.beginPath();
    ctx.moveTo(0, cssHeight / 2);
    ctx.lineTo(cssWidth, cssHeight / 2);
    ctx.stroke();
    return;
  }
  const mid = cssHeight / 2;
  const count = peaks.length;
  const step = Math.max(1, Math.floor(count / Math.max(1, cssWidth)));
  if (line) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < count; i += step) {
      const x = (i / (count - 1 || 1)) * cssWidth;
      const amplitude = Math.max(0.025, Number(peaks[i]) || 0);
      const y = mid - amplitude * mid * 0.88;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    return;
  }
  ctx.fillStyle = color;
  const barWidth = Math.max(1, cssWidth / (count / step));
  for (let i = 0; i < count; i += step) {
    const x = (i / (count - 1 || 1)) * cssWidth;
    const amplitude = Math.max(0.018, Number(peaks[i]) || 0);
    const h = Math.max(1.5, amplitude * cssHeight * 0.86);
    ctx.fillRect(x, mid - h / 2, Math.min(barWidth, 2.2), h);
  }
}

export function drawTimeline(canvas, duration, pixelsPerSecond, { offset = 0 } = {}) {
  if (!canvas) return;
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(300, (duration || 60) * pixelsPerSecond + 220);
  const height = 30;
  canvas.width = Math.floor(width * ratio);
  canvas.height = Math.floor(height * ratio);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const step = pixelsPerSecond >= 80 ? 1 : pixelsPerSecond >= 40 ? 2 : pixelsPerSecond >= 20 ? 5 : 10;
  ctx.fillStyle = 'rgba(255,255,255,.36)';
  ctx.strokeStyle = 'rgba(255,255,255,.12)';
  ctx.font = '10px "Cascadia Code", Consolas, monospace';
  ctx.textBaseline = 'middle';
  const total = duration + offset;
  for (let second = 0; second <= total + step; second += step) {
    const x = second * pixelsPerSecond;
    if (x > width) break;
    ctx.beginPath();
    ctx.moveTo(x, height - 7);
    ctx.lineTo(x, height);
    ctx.stroke();
    const mins = Math.floor(second / 60);
    const secs = Math.floor(second % 60);
    ctx.fillText(`${mins}:${String(secs).padStart(2, '0')}`, x + 4, height / 2 - 2);
  }
  return width;
}
