import { api } from '../api.js';
import {
  $, escapeHtml, icon, refreshIcons, formatTime, formatDate, toast, openModal,
  emptyState, fileTypeLabel, extColor, audioMetaLine, formatBytes,
} from '../ui.js';
import {
  createUploadZone, createRecentFilePicker, isAudioFile,
} from '../components.js';
import { navigateWithFile, appState, loadRecent } from '../state.js';

export const meta = {
  id: 'home',
  title: 'Home',
  eyebrow: 'Workspace',
  icon: 'home',
};

const TOOLS = [
  { id: 'vocal-remover', label: 'Remove vocals', desc: 'Vocals + instrumental', icon: 'mic-vocal', tone: '' },
  { id: 'stems', label: 'Split stems', desc: 'Drums, bass, other…', icon: 'git-merge', tone: 'cyan' },
  { id: 'pitch', label: 'Change pitch', desc: 'Shift key ±12 semitones', icon: 'music-2', tone: 'green' },
  { id: 'speed', label: 'Change speed', desc: '0.5× – 2.0×', icon: 'rabbit', tone: 'amber' },
  { id: 'analyze', label: 'Find key & BPM', desc: 'Key, tempo and beats', icon: 'activity', tone: 'pink' },
  { id: 'cutter', label: 'Cut audio', desc: 'Trim with a waveform', icon: 'scissors', tone: 'cyan' },
  { id: 'effects', label: 'Audio effects', desc: 'EQ, fades, normalize', icon: 'sliders-horizontal', tone: 'green' },
  { id: 'studio', label: 'Open studio', desc: 'Multitrack mixing', icon: 'audio-lines', tone: 'amber' },
];

export async function render(root, ctx) {
  const health = ctx.state.health || appState.health;
  const models = ctx.state.models;
  root.innerHTML = `
    <div class="hero reveal">
      <div class="hero-inner">
        <div class="hero-copy">
          <div class="hero-kicker">${icon('sparkles')} Private, offline audio studio</div>
          <h2>Remove vocals. Split stems.<br><span class="grad">Make it sound like yours.</span></h2>
          <p>A complete local studio powered by real AI source separation. No uploads, no accounts and no cloud. Your music never leaves this computer.</p>
          <div class="hero-stats">
            <div class="hero-stat"><strong>${health?.ai_ready ? `${health.models.installed_count} model${health.models.installed_count === 1 ? '' : 's'}` : 'Setup needed'}</strong><span>Local AI models</span></div>
            <div class="hero-stat"><strong>${health?.threads ?? '—'} threads</strong><span>CPU processing</span></div>
            <div class="hero-stat"><strong>100%</strong><span>On this device</span></div>
          </div>
        </div>
        <div class="hero-visual">
          <div class="vinyl-glow"></div>
          <div class="vinyl" aria-hidden="true"></div>
        </div>
      </div>
    </div>

    <section class="card card-pad reveal" style="margin-bottom:20px;border-color:rgba(139,92,246,.22)">
      <div class="card-head">
        <div>
          <div class="card-title">${icon('upload-cloud')} Start with a song</div>
          <div class="card-sub">Upload once, then choose any tool. The original file is always preserved.</div>
        </div>
        <span class="badge cyan">NO CLOUD</span>
      </div>
      <div data-upload></div>
      <div class="row-wrap" style="margin-top:12px">
        <span class="tiny muted">${icon('shield-check')} Files are stored in <span class="mono">temp/uploads</span> on this PC.</span>
        <span class="grow"></span>
        <button class="btn btn-sm btn-outline" type="button" data-recent-pick>${icon('history')} Pick a recent file</button>
      </div>
    </section>

    <section class="section reveal">
      <div class="section-head">
        <h3>${icon('layout-grid')} Quick tools</h3>
        <span class="muted">Everything runs locally</span>
      </div>
      <div class="quick-grid">
        ${TOOLS.map((tool) => `
          <button class="quick" type="button" data-tool="${tool.id}">
            <span class="quick-icon ${tool.tone}">${icon(tool.icon)}</span>
            <span><strong>${escapeHtml(tool.label)}</strong><span>${escapeHtml(tool.desc)}</span></span>
          </button>
        `).join('')}
      </div>
    </section>

    <div class="grid grid-3" style="align-items:start">
      <section class="card card-pad reveal" style="grid-column:span 2">
        <div class="card-head">
          <div>
            <div class="card-title">${icon('clock')} Recent activity</div>
            <div class="card-sub">Your files and finished jobs, newest first.</div>
          </div>
          <div class="actions"><a class="btn btn-xs btn-ghost" href="#/studio">Open studio ${icon('arrow-right')}</a></div>
        </div>
        <div data-recent><div class="skeleton" style="height:64px"></div><div class="skeleton" style="height:64px;margin-top:8px"></div></div>
      </section>
      <aside class="stack reveal">
        <div class="card card-pad">
          <div class="card-title">${icon('cpu')} System status</div>
          <div class="divider"></div>
          <dl class="kv">
            <dt>AI engine</dt><dd>${health?.ai_ready ? '<span class="text-green">Ready</span>' : '<span class="text-amber">Model needed</span>'}</dd>
            <dt>CPU threads</dt><dd>${health?.threads ?? '—'}</dd>
            <dt>FFmpeg</dt><dd>${health?.ffmpeg?.available ? '<span class="text-green">Ready</span>' : '<span class="text-red">Missing</span>'}</dd>
            <dt>Storage free</dt><dd>${health?.store?.free_gb != null ? `${health.store.free_gb} GB` : '—'}</dd>
            <dt>Network</dt><dd>Local only</dd>
          </dl>
          ${health?.ai_ready ? '' : `
            <div class="notice warn" style="margin-top:12px">
              ${icon('brain-circuit')}
              <div><strong>One-time model download</strong><div style="margin-top:3px">Install a separation model to unlock AI tools. After that, everything works offline.</div>
              <a href="#/models" style="display:inline-block;margin-top:5px">Open Model Manager →</a></div>
            </div>`}
        </div>
        <div class="card card-pad">
          <div class="card-title">${icon('shield-check')} Privacy</div>
          <p class="small muted" style="margin-top:7px;line-height:1.6">No telemetry, no accounts, no remote processing. The server binds to <span class="mono">127.0.0.1</span> and refuses non-local connections.</p>
        </div>
      </aside>
    </div>
  `;

  const upload = createUploadZone({
    label: 'Drop your song here',
    hint: 'or click to choose an audio file',
    onFile: (file) => chooseTool(file, ctx),
  });
  root.querySelector('[data-upload]').appendChild(upload.element);
  root.querySelector('[data-recent-pick]').addEventListener('click', async () => {
    const files = await loadRecent(20);
    if (!files.length) {
      toast('No recent files yet. Upload one above.', 'info');
      return;
    }
    openRecentPicker(files, ctx);
  });

  root.querySelectorAll('[data-tool]').forEach((button) => {
    button.addEventListener('click', () => {
      window.location.hash = `#/${button.dataset.tool}`;
    });
  });

  // Load secondary data without blocking first paint.
  Promise.all([loadRecent(12), api.jobs(6)]).then(([files, jobsData]) => {
    const recentEl = root.querySelector('[data-recent]');
    if (recentEl) recentEl.replaceChildren(buildRecentList(files, ctx, jobsData.jobs || []));
  }).catch(() => {
    const recentEl = root.querySelector('[data-recent]');
    if (recentEl) recentEl.innerHTML = emptyState('inbox', 'Nothing here yet', 'Upload a song above to begin.');
  });

  refreshIcons();
  return () => {};
}

function buildRecentList(files, ctx, jobs) {
  const wrapper = document.createElement('div');
  wrapper.className = 'stack';
  wrapper.style.gap = '7px';
  if (!files.length) {
    wrapper.innerHTML = emptyState('inbox', 'Nothing here yet', 'Upload a song above to begin. Everything stays on this computer.');
    return wrapper;
  }
  for (const file of files.slice(0, 7)) {
    const row = document.createElement('div');
    row.className = 'split';
    row.style.cssText = 'gap:10px;padding:8px 10px;border:1px solid var(--line);border-radius:9px';
    row.innerHTML = `
      <div style="min-width:0;display:flex;align-items:center;gap:9px;flex:1">
        <span class="badge" style="color:${extColor(file.ext)}">${escapeHtml(fileTypeLabel(file.ext))}</span>
        <div style="min-width:0">
          <div class="small" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(file.name)}</div>
          <div class="tiny muted">${escapeHtml(audioMetaLine(file))} · ${escapeHtml(formatDate(file.created_at))}</div>
        </div>
      </div>
      <div class="row" style="gap:4px">
        <button class="icon-btn" type="button" data-use title="Open in a tool" aria-label="Open file in a tool">${icon('arrow-up-right')}</button>
        <a class="icon-btn" href="${escapeHtml(file.download_url)}" download title="Download" aria-label="Download">${icon('download')}</a>
      </div>
    `;
    row.querySelector('[data-use]').addEventListener('click', () => chooseTool(file, ctx));
    wrapper.appendChild(row);
  }
  if (jobs.length) {
    const done = jobs.filter((job) => ['succeeded', 'failed', 'running'].includes(job.status)).slice(0, 2);
    if (done.length) {
      const jobLine = document.createElement('div');
      jobLine.className = 'row-wrap';
      jobLine.style.cssText = 'margin-top:4px;padding-top:8px;border-top:1px solid var(--line)';
      jobLine.innerHTML = done.map((job) => `
        <span class="badge ${job.status === 'succeeded' ? 'green' : job.status === 'running' ? 'cyan' : 'red'}">
          ${escapeHtml(job.kind.replaceAll('_', ' '))} · ${escapeHtml(job.status)}
        </span>
      `).join('');
      wrapper.appendChild(jobLine);
    }
  }
  refreshIcons();
  return wrapper;
}

function openRecentPicker(files, ctx) {
  const modal = openModal({
    title: 'Choose a recent file',
    subtitle: 'Files are local to this computer.',
    wide: true,
    body: '<div class="stack" data-picker></div>',
  });
  const list = modal.element.querySelector('[data-picker]');
  for (const file of files) {
    const row = document.createElement('button');
    row.className = 'file-card';
    row.type = 'button';
    row.style.cssText = 'text-align:left;width:100%;cursor:pointer';
    row.innerHTML = `
      <div class="file-thumb">${icon('file-audio')}</div>
      <div class="file-meta">
        <div class="file-name">${escapeHtml(file.name)}</div>
        <div class="file-sub"><span class="badge" style="color:${extColor(file.ext)}">${escapeHtml(fileTypeLabel(file.ext))}</span><span>${escapeHtml(audioMetaLine(file))}</span></div>
      </div>
      <span class="btn btn-xs btn-outline">Choose</span>
    `;
    row.addEventListener('click', () => {
      modal.close();
      chooseTool(file, ctx);
    });
    list.appendChild(row);
  }
  refreshIcons();
}

function chooseTool(file, ctx) {
  const modal = openModal({
    title: 'What do you want to do?',
    subtitle: file.name,
    wide: true,
    body: `
      <div class="grid grid-2" style="gap:8px" data-tools>
        ${TOOLS.concat([{ id: 'karaoke', label: 'Karaoke recorder', desc: 'Sing over the instrumental', icon: 'mic', tone: 'pink' }]).map((tool) => `
          <button class="quick" type="button" data-pick="${tool.id}" style="width:100%">
            <span class="quick-icon ${tool.tone}">${icon(tool.icon)}</span>
            <span><strong>${escapeHtml(tool.label)}</strong><span>${escapeHtml(tool.desc)}</span></span>
          </button>
        `).join('')}
      </div>
      <div class="notice info" style="margin-top:12px">${icon('shield-check')}<div>The original file stays untouched. Outputs are written to the local <span class="mono">output</span> folder.</div></div>
    `,
  });
  modal.element.querySelectorAll('[data-pick]').forEach((button) => {
    button.addEventListener('click', () => {
      const tool = button.dataset.pick;
      modal.close();
      navigateWithFile(tool, file);
    });
  });
  refreshIcons();
}
