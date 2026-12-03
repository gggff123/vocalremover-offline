/* Shared UI helpers: DOM, toasts, modals, formatting, icons. */
import { triggerDownload } from './api.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const escapeAttr = escapeHtml;

export function icon(name, cls = '') {
  return `<i data-lucide="${escapeAttr(name)}"${cls ? ` class="${escapeAttr(cls)}"` : ''}></i>`;
}

let iconTimer = null;
export function refreshIcons() {
  if (!window.lucide?.createIcons) return;
  clearTimeout(iconTimer);
  iconTimer = setTimeout(() => {
    try {
      window.lucide.createIcons({ attrs: { 'stroke-width': 1.8 } });
    } catch { /* icons are decorative */ }
  }, 0);
}

export function createElement(html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function debounce(fn, wait = 180) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function formatTime(seconds, { precise = false, fallback = '--:--' } = {}) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return fallback;
  const total = value;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  if (precise) {
    const ms = Math.floor((total - Math.floor(total)) * 1000);
    const base = `${hours ? `${hours}:` : ''}${hours ? String(minutes).padStart(2, '0') : minutes}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
    return base;
  }
  if (hours) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

export function parseTimeInput(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value ?? '').trim().replace(',', '.');
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const parts = text.split(':');
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((part) => Number(part));
  if (nums.some((num) => !Number.isFinite(num) || num < 0)) return null;
  if (parts.length === 2) return nums[0] * 60 + nums[1];
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  const amount = value / (1024 ** index);
  return `${amount >= 10 || index === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
}

export function formatDb(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0 dB';
  return `${num > 0 ? '+' : ''}${Math.round(num)} dB`;
}

export function formatDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = Date.now();
  const diff = Math.max(0, now - date.getTime());
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatRelativeCount(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function fileTypeLabel(ext) {
  return String(ext || '').toUpperCase() || 'AUDIO';
}

export function extColor(ext) {
  const map = {
    wav: 'var(--cyan)', mp3: 'var(--primary-2)', flac: 'var(--green)',
    zip: 'var(--amber)', ogg: 'var(--pink)', m4a: 'var(--blue)',
  };
  return map[String(ext || '').toLowerCase()] || 'var(--primary-2)';
}

export function rangeFill(input) {
  if (!input) return;
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const value = Number(input.value || 0);
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
  input.style.setProperty('--fill', `${clamp(pct, 0, 100)}%`);
}

export function bindRange(input, output, formatter = (value) => value) {
  if (!input) return () => {};
  const update = () => {
    rangeFill(input);
    if (output) output.textContent = formatter(Number(input.value));
  };
  input.addEventListener('input', update);
  update();
  return update;
}

export function setButtonBusy(button, busy, text = 'Working…') {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.innerHTML = `<span class="spinner sm"></span><span>${escapeHtml(text)}</span>`;
  } else {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
    refreshIcons();
  }
}

export function toast(message, type = 'info', title = '') {
  const stack = document.getElementById('toasts');
  if (!stack) return;
  const iconName = type === 'success' ? 'circle-check' : type === 'error' ? 'circle-x'
    : type === 'warn' ? 'triangle-alert' : 'info';
  const node = createElement(`
    <div class="toast ${escapeAttr(type)}" role="status">
      ${icon(iconName)}
      <div>
        ${title ? `<strong style="display:block;font-size:12px;margin-bottom:1px">${escapeHtml(title)}</strong>` : ''}
        <div>${escapeHtml(message)}</div>
      </div>
      <button class="close" type="button" aria-label="Dismiss notification">${icon('x')}</button>
    </div>
  `);
  const close = () => {
    if (!node.isConnected) return;
    node.classList.add('out');
    setTimeout(() => node.remove(), 240);
  };
  node.querySelector('.close').addEventListener('click', close);
  stack.appendChild(node);
  refreshIcons();
  setTimeout(close, type === 'error' ? 8500 : 4800);
}

export function openModal({
  title, subtitle = '', body, wide = false, actions = [], dismissible = true, onClose = null,
}) {
  const root = document.getElementById('modal-root');
  const backdrop = createElement(`
    <div class="modal-backdrop" role="presentation">
      <section class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="split" style="align-items:flex-start;margin-bottom:14px">
          <div>
            <h3 id="modal-title">${escapeHtml(title)}</h3>
            ${subtitle ? `<div class="modal-sub">${escapeHtml(subtitle)}</div>` : ''}
          </div>
          ${dismissible ? `<button class="icon-btn" type="button" data-modal-close aria-label="Close dialog">${icon('x')}</button>` : ''}
        </div>
        <div class="modal-body"></div>
        <div class="modal-actions"></div>
      </section>
    </div>
  `);
  const panel = backdrop.querySelector('.modal');
  const bodyEl = backdrop.querySelector('.modal-body');
  if (body instanceof Node) bodyEl.appendChild(body);
  else bodyEl.innerHTML = body || '';
  const actionsEl = backdrop.querySelector('.modal-actions');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    document.body.style.overflow = '';
    backdrop.remove();
    if (onClose) onClose();
  };
  const onKey = (event) => {
    if (event.key === 'Escape' && dismissible) close();
  };
  document.addEventListener('keydown', onKey);
  if (dismissible) {
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close();
    });
    backdrop.querySelector('[data-modal-close]')?.addEventListener('click', close);
  }
  for (const action of actions) {
    const button = createElement(`
      <button class="btn ${escapeAttr(action.variant || 'btn-outline')}" type="button">
        ${action.icon ? icon(action.icon) : ''}<span>${escapeHtml(action.label)}</span>
      </button>
    `);
    button.addEventListener('click', async () => {
      if (!action.onClick) { close(); return; }
      try {
        const result = await action.onClick(close);
        if (result !== false && action.close !== false) close();
      } catch (error) {
        toast(error.message || 'Action failed.', 'error');
      }
    });
    actionsEl.appendChild(button);
  }
  if (!actions.length) actionsEl.remove();
  root.appendChild(backdrop);
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => {
    const focusable = panel.querySelector('input, select, textarea, button');
    (bodyEl.querySelector('input, select, textarea') || focusable)?.focus();
  });
  refreshIcons();
  return { close, element: panel };
}

export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(value);
    };
    const modal = openModal({
      title,
      body: `<p class="soft" style="font-size:13px;line-height:1.6">${escapeHtml(message)}</p>`,
      actions: [
        { label: cancelText, variant: 'btn-ghost', onClick: () => finish(false) },
        { label: confirmText, variant: danger ? 'btn-danger' : 'btn-primary', onClick: () => finish(true) },
      ],
      onClose: () => { if (!settled) { settled = true; resolve(false); } },
    });
  });
}

export function downloadFile(file) {
  if (!file) return;
  triggerDownload(file);
}

export function copyText(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(String(text));
  }
  return Promise.reject(new Error('Clipboard is not available.'));
}

export function deburrFilename(name) {
  return String(name || 'audio')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'audio';
}

export function prependNode(container, node) {
  if (!container) return;
  container.prepend(node);
}

export function highlightNav(id) {
  $$('#nav .nav-link').forEach((link) => {
    link.classList.toggle('active', link.dataset.page === id);
    if (link.dataset.page === id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

export function setPageMeta({ title, eyebrow }) {
  const titleEl = document.getElementById('page-title');
  const eyebrowEl = document.getElementById('page-eyebrow');
  if (titleEl) titleEl.textContent = title;
  if (eyebrowEl) eyebrowEl.textContent = eyebrow;
  document.title = `${title} · VocalRemover Offline`;
}

export function emptyState(iconName, title, text = '') {
  return `
    <div class="empty">
      ${icon(iconName)}
      <strong>${escapeHtml(title)}</strong>
      ${text ? `<p>${escapeHtml(text)}</p>` : ''}
    </div>
  `;
}

export function notice(type, title, text, iconName = 'info') {
  return `
    <div class="notice ${escapeAttr(type)}">
      ${icon(iconName)}
      <div>${title ? `<strong>${escapeHtml(title)}</strong> ` : ''}${text}</div>
    </div>
  `;
}

export function audioMetaLine(file) {
  const parts = [];
  if (file?.duration) parts.push(formatTime(file.duration));
  if (file?.sample_rate) parts.push(`${(file.sample_rate / 1000).toFixed(1)} kHz`);
  if (file?.channels) parts.push(file.channels === 1 ? 'Mono' : 'Stereo');
  if (file?.size) parts.push(formatBytes(file.size));
  return parts.join(' · ');
}

export function fileCard(file, { actions = '', compact = false } = {}) {
  if (!file) return '';
  return `
    <div class="file-card" ${compact ? 'style="padding:10px 12px"' : ''}>
      <div class="file-thumb">${icon('file-audio')}</div>
      <div class="file-meta">
        <div class="file-name" title="${escapeAttr(file.name)}">${escapeHtml(file.name)}</div>
        <div class="file-sub">
          <span class="badge" style="color:${extColor(file.ext)}">${escapeHtml(fileTypeLabel(file.ext))}</span>
          <span>${escapeHtml(audioMetaLine(file))}</span>
        </div>
      </div>
      ${actions ? `<div class="file-actions">${actions}</div>` : ''}
    </div>
  `;
}

export function openShortcuts() {
  openModal({
    title: 'Keyboard shortcuts',
    subtitle: 'A few shortcuts to move around faster.',
    body: `
      <div class="grid" style="gap:8px">
        ${[
          ['Space', 'Play / pause on tool pages'],
          ['S', 'Focus the source file picker'],
          ['Escape', 'Close dialogs and menus'],
          ['Shift + ?', 'Open this shortcut list'],
        ].map(([key, label]) => `
          <div class="split" style="padding:8px 10px;border:1px solid var(--line);border-radius:8px">
            <span class="muted">${escapeHtml(label)}</span>
            <span class="kbd">${escapeHtml(key)}</span>
          </div>`).join('')}
      </div>
      <div class="notice info" style="margin-top:14px">
        ${icon('shield-check')}
        <div>This app is local-only. There is no account, cloud upload, analytics or telemetry.</div>
      </div>`,
  });
}
