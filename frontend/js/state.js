/* Shared client state and small cross-page helpers. */
import { api } from './api.js';
import { toast, refreshIcons } from './ui.js';

export const appState = {
  health: null,
  models: null,
  settings: null,
  recent: [],
  lastError: null,
};

export function setPendingFile(file) {
  try {
    sessionStorage.setItem('vocalremover.pendingFile', JSON.stringify(file));
  } catch { /* storage can be unavailable */ }
}

export function takePendingFile() {
  try {
    const raw = sessionStorage.getItem('vocalremover.pendingFile');
    if (!raw) return null;
    sessionStorage.removeItem('vocalremover.pendingFile');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function clearPendingFile() {
  try { sessionStorage.removeItem('vocalremover.pendingFile'); } catch { /* noop */ }
}

export function navigateWithFile(page, file) {
  if (file) setPendingFile(file);
  window.location.hash = `#/${page}`;
}

export async function resolveInitialFile(query = {}) {
  if (query.file) {
    try {
      const data = await api.getFile(query.file);
      return data.file;
    } catch (error) {
      toast(error.message, 'error', 'Could not open file');
    }
  }
  return takePendingFile();
}

export async function refreshHealth({ quiet = true } = {}) {
  try {
    const health = await api.health();
    appState.health = health;
    updateHealthUI(health);
    return health;
  } catch (error) {
    appState.lastError = error;
    updateHealthUI(null);
    if (!quiet) toast(error.message, 'error', 'Server unavailable');
    return null;
  }
}

export function updateHealthUI(health) {
  const sidebarStatus = document.getElementById('sidebar-status');
  if (sidebarStatus) {
    if (!health) {
      sidebarStatus.innerHTML = '<span class="status-dot bad"></span><span>Local server offline</span>';
    } else {
      sidebarStatus.innerHTML = `<span class="status-dot ${health.ai_ready ? '' : 'warn'}"></span><span>${health.ai_ready ? 'AI ready' : 'Model needed'} · ${health.threads} CPU threads</span>`;
    }
  }
  const pill = document.getElementById('ai-pill');
  const pillText = document.getElementById('ai-pill-text');
  if (pill && pillText) {
    pill.classList.remove('good', 'warn', 'bad');
    if (!health) {
      pill.classList.add('bad');
      pillText.textContent = 'Server offline';
    } else if (health.ai_ready) {
      pill.classList.add('good');
      pillText.textContent = 'AI ready · CPU';
    } else {
      pill.classList.add('warn');
      pillText.textContent = 'Model needed';
    }
    pill.title = !health
      ? 'The local server is not responding.'
      : health.ai_ready
        ? `Local AI ready (${health.models.installed_count} model${health.models.installed_count === 1 ? '' : 's'} installed)`
        : 'Open Model Manager to install a local AI model.';
  }
  const foot = document.getElementById('foot-status');
  if (foot && health) {
    foot.textContent = health.ffmpeg.available
      ? `Local server · FFmpeg ready · ${health.models.installed_count} model${health.models.installed_count === 1 ? '' : 's'}`
      : 'Local server · FFmpeg missing (run install.bat)';
  }
}

export async function refreshModels({ quiet = true } = {}) {
  try {
    const data = await api.getModels();
    appState.models = data;
    return data;
  } catch (error) {
    if (!quiet) toast(error.message, 'error', 'Could not load models');
    return appState.models;
  }
}

export async function refreshSettings() {
  try {
    const data = await api.getSettings();
    appState.settings = data.settings;
    return data;
  } catch {
    return null;
  }
}

export function goToModels() {
  window.location.hash = '#/models';
}

export function openFileInTool(file, page = 'vocal-remover') {
  navigateWithFile(page, file);
}

export async function loadRecent(limit = 16) {
  try {
    const data = await api.recent(limit);
    appState.recent = data.files || [];
    return appState.recent;
  } catch {
    appState.recent = [];
    return [];
  }
}

export function refreshTopbar() {
  refreshIcons();
}
