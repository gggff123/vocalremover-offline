import * as home from './pages/home.js';
import * as vocalRemover from './pages/vocal-remover.js';
import * as stems from './pages/stems.js';
import * as pitch from './pages/pitch.js';
import * as speed from './pages/speed.js';
import * as analyze from './pages/analyze.js';
import * as cutter from './pages/cutter.js';
import * as joiner from './pages/joiner.js';
import * as recorder from './pages/recorder.js';
import * as karaoke from './pages/karaoke.js';
import * as studio from './pages/studio.js';
import * as effects from './pages/effects.js';
import * as models from './pages/models.js';
import * as settings from './pages/settings.js';

import {
  icon, refreshIcons, openModal, openShortcuts, toast, $, $$,
} from './ui.js';
import {
  appState, refreshHealth, refreshModels, updateHealthUI, clearPendingFile,
} from './state.js';

const PAGES = {
  home, 'vocal-remover': vocalRemover, stems, pitch, speed, analyze, cutter,
  joiner, recorder, karaoke, studio, effects, models, settings,
};

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [['home', 'Home']],
  },
  {
    label: 'AI separation',
    items: [
      ['vocal-remover', 'Vocal Remover'],
      ['stems', 'Stem Splitter'],
    ],
  },
  {
    label: 'Audio tools',
    items: [
      ['pitch', 'Pitch Changer'],
      ['speed', 'Speed Changer'],
      ['analyze', 'Key & BPM Finder'],
      ['cutter', 'Audio Cutter'],
      ['joiner', 'Audio Joiner'],
      ['effects', 'Audio Effects'],
    ],
  },
  {
    label: 'Recording',
    items: [
      ['recorder', 'Voice Recorder'],
      ['karaoke', 'Karaoke Recorder'],
    ],
  },
  {
    label: 'Create',
    items: [['studio', 'Audio Studio']],
  },
  {
    label: 'System',
    items: [
      ['models', 'Model Manager'],
      ['settings', 'Settings'],
    ],
  },
];

const pageRoot = document.getElementById('page');
const navRoot = document.getElementById('nav');
const sidebar = document.getElementById('sidebar');
const scrim = document.getElementById('sidebar-scrim');
const menuButton = document.getElementById('menu-btn');
let cleanupCurrent = null;
let navToken = 0;
let healthTimer = null;
let ready = false;

function buildNav() {
  navRoot.innerHTML = NAV_GROUPS.map((group) => `
    <div class="nav-group">
      <div class="nav-label">${group.label}</div>
      ${group.items.map(([id, label]) => {
        const meta = PAGES[id]?.meta || { icon: 'circle' };
        return `
          <a class="nav-link" href="#/${id === 'home' ? '' : id}" data-page="${id}">
            ${icon(meta.icon)}
            <span>${label}</span>
          </a>
        `;
      }).join('')}
    </div>
  `).join('');
  refreshIcons();
}

function parseRoute() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const pageId = (pathPart || 'home').replace(/\/+$/, '') || 'home';
  const query = {};
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    params.forEach((value, key) => { query[key] = value; });
  }
  return { pageId, query };
}

function setActiveNav(pageId) {
  $$('.nav-link', navRoot).forEach((link) => {
    const active = link.dataset.page === pageId;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function setPageMeta(meta) {
  const title = meta?.title || 'Home';
  const eyebrow = meta?.eyebrow || 'Workspace';
  const titleEl = document.getElementById('page-title');
  const eyebrowEl = document.getElementById('page-eyebrow');
  if (titleEl) titleEl.textContent = title;
  if (eyebrowEl) eyebrowEl.textContent = eyebrow.toUpperCase();
  document.title = `${title} · VocalRemover Offline`;
}

function openDrawer() {
  sidebar.classList.add('open');
  scrim.hidden = false;
  menuButton.setAttribute('aria-expanded', 'true');
  document.body.style.overflow = 'hidden';
}

function closeDrawer() {
  sidebar.classList.remove('open');
  scrim.hidden = true;
  menuButton.setAttribute('aria-expanded', 'false');
  document.body.style.overflow = '';
}

function loadingMarkup() {
  return `
    <div class="page-loading">
      <div class="spinner"></div>
      <p>Loading workspace…</p>
    </div>
  `;
}

function errorMarkup(error, pageId) {
  return `
    <div class="card card-pad" style="max-width:680px;margin:40px auto;text-align:center">
      <div style="display:grid;place-items:center;width:54px;height:54px;margin:0 auto 14px;border-radius:14px;background:rgba(248,113,113,.12);color:var(--red)">
        ${icon('triangle-alert')}
      </div>
      <h2 style="font-size:20px">This page could not load</h2>
      <p class="muted" style="margin-top:8px;font-size:13px">${escapeHtml(error?.message || 'Unknown frontend error.')}</p>
      <div class="row" style="justify-content:center;margin-top:16px">
        <button class="btn btn-primary" type="button" data-retry>${icon('refresh-cw')} Retry</button>
        <button class="btn btn-outline" type="button" data-home>${icon('home')} Go home</button>
      </div>
      <div class="hint-text" style="margin-top:14px">Open the browser console for the technical details. The local server may still be running.</div>
    </div>
  `;
}

async function renderRoute() {
  const token = ++navToken;
  const { pageId, query } = parseRoute();
  const page = PAGES[pageId] || PAGES.home;
  const effectiveId = PAGES[pageId] ? pageId : 'home';
  if (!PAGES[pageId] && pageId !== 'home') {
    window.location.replace('#/');
    return;
  }

  if (cleanupCurrent) {
    try { cleanupCurrent(); } catch (error) { console.warn('Page cleanup failed', error); }
    cleanupCurrent = null;
  }
  setPageMeta(page.meta);
  setActiveNav(effectiveId);
  closeDrawer();
  pageRoot.innerHTML = loadingMarkup();
  pageRoot.setAttribute('aria-busy', 'true');
  window.scrollTo({ top: 0, behavior: 'instant' });

  const ctx = {
    query,
    state: appState,
    navigate: (id) => { window.location.hash = `#/${id === 'home' ? '' : id}`; },
    refreshHealth: (options) => refreshHealth(options),
    refreshModels: (options) => refreshModels(options),
  };

  try {
    const dispose = await page.render(pageRoot, ctx);
    if (token !== navToken) {
      if (typeof dispose === 'function') dispose();
      return;
    }
    cleanupCurrent = typeof dispose === 'function' ? dispose : null;
    pageRoot.removeAttribute('aria-busy');
    refreshIcons();
  } catch (error) {
    console.error(`Page "${effectiveId}" failed:`, error);
    if (token !== navToken) return;
    pageRoot.innerHTML = errorMarkup(error, effectiveId);
    pageRoot.removeAttribute('aria-busy');
    pageRoot.querySelector('[data-retry]')?.addEventListener('click', () => renderRoute());
    pageRoot.querySelector('[data-home]')?.addEventListener('click', () => { window.location.hash = '#/'; });
    refreshIcons();
  }
}

function showAbout() {
  const modal = openModal({
    title: 'VocalRemover Offline',
    subtitle: `Version ${appState.health?.version || '1.0.0'} · local studio for Windows`,
    wide: true,
    body: `
      <div class="grid grid-2" style="gap:14px;align-items:start">
        <div class="stack" style="gap:10px">
          <div class="panel-soft">
            <strong class="small">${icon('shield-check')} Private by design</strong>
            <p class="tiny muted" style="margin-top:4px;line-height:1.6">No accounts, no cloud processing, no analytics and no telemetry. The server binds only to 127.0.0.1. Your source files and outputs live on this PC.</p>
          </div>
          <div class="panel-soft">
            <strong class="small">${icon('cpu')} Real local processing</strong>
            <p class="tiny muted" style="margin-top:4px;line-height:1.6">AI separation uses Demucs on the CPU. DSP tools use Web Audio for previews and NumPy/SciPy/Librosa on the server. If something cannot run, the app says so instead of faking a result.</p>
          </div>
          <div class="panel-soft">
            <strong class="small">${icon('scale')} Model licenses</strong>
            <p class="tiny muted" style="margin-top:4px;line-height:1.6">Demucs code is MIT licensed. Pretrained weights have unclear upstream licensing due to training-data restrictions; treat them as research-use unless you have verified otherwise.</p>
          </div>
        </div>
        <div class="stack" style="gap:8px">
          <div class="split" style="padding:9px 10px;border:1px solid var(--line);border-radius:8px"><span class="muted">Server</span><span class="badge cyan">127.0.0.1</span></div>
          <div class="split" style="padding:9px 10px;border:1px solid var(--line);border-radius:8px"><span class="muted">AI status</span><span class="badge ${appState.health?.ai_ready ? 'green' : 'amber'}">${appState.health?.ai_ready ? 'Ready' : 'Model needed'}</span></div>
          <div class="split" style="padding:9px 10px;border:1px solid var(--line);border-radius:8px"><span class="muted">FFmpeg</span><span class="badge ${appState.health?.ffmpeg?.available ? 'green' : 'red'}">${appState.health?.ffmpeg?.available ? 'Ready' : 'Missing'}</span></div>
          <div class="split" style="padding:9px 10px;border:1px solid var(--line);border-radius:8px"><span class="muted">CPU threads</span><span class="mono">${appState.health?.threads ?? '—'}</span></div>
          <a class="btn btn-sm btn-outline" href="#/models" data-close-link>${icon('brain-circuit')} Model Manager</a>
          <a class="btn btn-sm btn-outline" href="#/settings" data-close-link>${icon('settings-2')} Settings</a>
          <button class="btn btn-sm btn-ghost" type="button" data-shortcuts>${icon('keyboard')} Keyboard shortcuts</button>
        </div>
      </div>
    `,
    actions: [{ label: 'Close', variant: 'btn-ghost' }],
  });
  modal.element.querySelectorAll('[data-close-link]').forEach((link) => {
    link.addEventListener('click', () => modal.close());
  });
  modal.element.querySelector('[data-shortcuts]').addEventListener('click', () => {
    modal.close();
    openShortcuts();
  });
  refreshIcons();
}

function bindChrome() {
  menuButton.addEventListener('click', () => {
    if (sidebar.classList.contains('open')) closeDrawer();
    else openDrawer();
  });
  scrim.addEventListener('click', closeDrawer);
  navRoot.addEventListener('click', (event) => {
    if (event.target.closest('.nav-link')) closeDrawer();
  });
  document.getElementById('help-btn').addEventListener('click', showAbout);
  document.getElementById('ai-pill').addEventListener('click', () => {
    window.location.hash = '#/models';
  });
  document.addEventListener('keydown', (event) => {
    const tag = document.activeElement?.tagName;
    const editing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || document.activeElement?.isContentEditable;
    if (event.key === 'Escape') {
      closeDrawer();
      return;
    }
    if (!editing && event.key === '?' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      openShortcuts();
    }
  });
  window.addEventListener('hashchange', () => {
    renderRoute();
  });
  window.addEventListener('beforeunload', () => {
    if (cleanupCurrent) {
      try { cleanupCurrent(); } catch { /* noop */ }
    }
  });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function boot() {
  buildNav();
  bindChrome();
  clearPendingFile();
  // Fetch health and models in parallel; the UI remains usable if either fails.
  const [health] = await Promise.all([
    refreshHealth({ quiet: true }),
    refreshModels({ quiet: true }),
  ]);
  if (health) updateHealthUI(health);
  else toast('The local server did not answer. Start run.bat and reload this page.', 'error', 'Server unavailable');
  await renderRoute();
  ready = true;
  healthTimer = setInterval(() => {
    if (!document.hidden) refreshHealth({ quiet: true });
  }, 45_000);
}

boot().catch((error) => {
  console.error('App boot failed', error);
  pageRoot.innerHTML = errorMarkup(error, 'home');
  refreshIcons();
});
