import { api } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatBytes, confirmDialog,
  bindRange, setButtonBusy, notice, formatTime,
} from '../ui.js';
import { appState, refreshHealth, refreshModels } from '../state.js';

export const meta = {
  id: 'settings',
  title: 'Settings',
  eyebrow: 'System',
  icon: 'settings-2',
};

const DEFAULTS = {
  threads: 0,
  segment: 7,
  overlap: 0.25,
  shifts: 0,
  max_upload_mb: 500,
  max_duration_min: 30,
  max_join_files: 30,
  mp3_bitrate: '320k',
  default_export_format: 'wav',
  keep_temp_hours: 24,
  auto_cleanup: true,
  show_estimates_warning: true,
  studio_grid: 0.5,
};

export async function render(root, ctx) {
  let settingsData = null;
  let modelsData = ctx.state.models || await refreshModels();
  let settings = null;
  let system = null;
  let disposed = false;

  try {
    settingsData = await api.getSettings();
    settings = settingsData.settings;
    system = settingsData.system;
    appState.settings = settings;
  } catch (error) {
    settings = { ...DEFAULTS };
    toast(error.message, 'error', 'Could not load settings');
  }

  const health = ctx.state.health || appState.health;
  const cpu = Number(system?.cpu_count || health?.cpu_count || 8);
  const modelOptions = (modelsData?.models || []).filter((model) => model.installed);
  const effectiveThreads = Number(system?.effective_threads || health?.threads || cpu);

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">Local configuration</span><span class="badge">CPU only</span></div>
        <h2>Settings</h2>
        <p>Tune performance, upload limits, default exports and local maintenance. Settings are stored in <span class="mono">data/settings.json</span>.</p>
      </div>
      <div class="actions"><a class="btn btn-sm btn-outline" href="#/models">${icon('brain-circuit')} Model Manager</a></div>
    </div>

    <div class="settings-layout">
      <div class="stack" style="gap:14px">
        <section class="card card-pad">
          <div class="card-head">
            <div><div class="card-title">${icon('cpu')} Performance</div><div class="card-sub">Demucs CPU inference settings. Higher quality uses more time and memory.</div></div>
            <span class="badge cyan">${effectiveThreads} active threads</span>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>CPU threads</strong>
              <span>0 = automatic (leaves one logical core for the interface).</span>
            </div>
            <div class="setting-control">
              <div class="row" style="gap:8px"><input type="range" min="0" max="${Math.min(64, Math.max(1, cpu))}" step="1" value="${Number(settings.threads)}" data-setting="threads" aria-label="CPU threads"><output data-out="threads" class="tiny mono muted" style="min-width:42px;text-align:right"></output></div>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Segment length</strong><span>Seconds per inference chunk. Shorter uses less RAM, longer can be faster.</span></div>
            <div class="setting-control">
              <div class="row" style="gap:8px"><input type="range" min="3" max="30" step="1" value="${Number(settings.segment)}" data-setting="segment" aria-label="Segment length"><output data-out="segment" class="tiny mono muted" style="min-width:42px;text-align:right"></output></div>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Overlap</strong><span>Overlap between segments. More overlap can reduce seams but costs time.</span></div>
            <div class="setting-control">
              <div class="row" style="gap:8px"><input type="range" min="0" max="0.9" step="0.05" value="${Number(settings.overlap)}" data-setting="overlap" aria-label="Segment overlap"><output data-out="overlap" class="tiny mono muted" style="min-width:42px;text-align:right"></output></div>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Shifts</strong><span>Test-time shifts for quality; 0 is fastest, more shifts are much slower.</span></div>
            <div class="setting-control">
              <div class="row" style="gap:8px"><input type="range" min="0" max="10" step="1" value="${Number(settings.shifts)}" data-setting="shifts" aria-label="Test-time shifts"><output data-out="shifts" class="tiny mono muted" style="min-width:42px;text-align:right"></output></div>
            </div>
          </div>
          <div class="notice warn" style="margin-top:12px">${icon('triangle-alert')}<div>CPU separation is real but not instant. A 4-minute track can take several minutes. A GPU is not required, and this app will not pretend to use one.</div></div>
        </section>

        <section class="card card-pad">
          <div class="card-head">
            <div><div class="card-title">${icon('sliders-horizontal')} Processing defaults</div><div class="card-sub">These apply to new jobs and exports.</div></div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Default AI model</strong><span>Used when a tool does not ask for a specific checkpoint.</span></div>
            <div class="setting-control">
              <select class="select" data-model>
                ${modelOptions.length ? modelOptions.map((model) => `<option value="${escapeHtml(model.id)}" ${model.is_default ? 'selected' : ''}>${escapeHtml(model.title)}</option>`).join('') : '<option value="">No verified model</option>'}
              </select>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Default export format</strong><span>New exports always include WAV for lossless processing.</span></div>
            <div class="setting-control">
              <select class="select" data-setting="default_export_format">
                <option value="wav" ${settings.default_export_format === 'wav' ? 'selected' : ''}>WAV</option>
                <option value="mp3" ${settings.default_export_format === 'mp3' ? 'selected' : ''}>MP3</option>
                <option value="flac" ${settings.default_export_format === 'flac' ? 'selected' : ''}>FLAC</option>
              </select>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>MP3 bitrate</strong><span>Used when MP3 export is selected.</span></div>
            <div class="setting-control">
              <select class="select" data-setting="mp3_bitrate">
                ${['128k', '192k', '256k', '320k'].map((rate) => `<option value="${rate}" ${settings.mp3_bitrate === rate ? 'selected' : ''}>${rate.replace('k', ' kbps')}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Studio grid</strong><span>Snap interval for clips in the multitrack studio.</span></div>
            <div class="setting-control">
              <select class="select" data-setting="studio_grid">
                ${[0.1, 0.25, 0.5, 1, 2].map((value) => `<option value="${value}" ${Number(settings.studio_grid) === value ? 'selected' : ''}>${value} s</option>`).join('')}
              </select>
            </div>
          </div>
        </section>

        <section class="card card-pad">
          <div class="card-head"><div><div class="card-title">${icon('file-audio')} Limits</div><div class="card-sub">Protect RAM and disk from accidental huge uploads.</div></div></div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Maximum upload size</strong><span>Applies per file. Larger files can use much more RAM during AI inference.</span></div>
            <div class="setting-control">
              <div class="row" style="gap:8px"><input type="range" min="10" max="4096" step="10" value="${Number(settings.max_upload_mb)}" data-setting="max_upload_mb" aria-label="Maximum upload size"><output data-out="max_upload_mb" class="tiny mono muted" style="min-width:58px;text-align:right"></output></div>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Maximum audio duration</strong><span>Longer files are refused before decoding to protect memory.</span></div>
            <div class="setting-control">
              <div class="row" style="gap:8px"><input type="range" min="1" max="600" step="1" value="${Number(settings.max_duration_min)}" data-setting="max_duration_min" aria-label="Maximum duration"><output data-out="max_duration_min" class="tiny mono muted" style="min-width:58px;text-align:right"></output></div>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Maximum files per join</strong><span>Audio Joiner source limit.</span></div>
            <div class="setting-control">
              <div class="row" style="gap:8px"><input type="range" min="2" max="100" step="1" value="${Number(settings.max_join_files)}" data-setting="max_join_files" aria-label="Maximum files per join"><output data-out="max_join_files" class="tiny mono muted" style="min-width:42px;text-align:right"></output></div>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Keep temporary files</strong><span>Abandoned work files older than this can be cleaned up.</span></div>
            <div class="setting-control">
              <div class="row" style="gap:8px"><input type="range" min="1" max="720" step="1" value="${Number(settings.keep_temp_hours)}" data-setting="keep_temp_hours" aria-label="Keep temporary files for hours"><output data-out="keep_temp_hours" class="tiny mono muted" style="min-width:58px;text-align:right"></output></div>
            </div>
          </div>
        </section>

        <section class="card card-pad">
          <div class="card-head"><div><div class="card-title">${icon('shield-check')} Behavior</div><div class="card-sub">Small interface preferences.</div></div></div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Automatic cleanup</strong><span>Clean abandoned temporary work files when the app starts.</span></div>
            <div class="setting-control"><label class="switch"><span class="sr-only">Automatic cleanup</span><input type="checkbox" data-check="auto_cleanup" ${settings.auto_cleanup ? 'checked' : ''}><span class="track" aria-hidden="true"></span></label></div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Show estimate warnings</strong><span>Display reminders that key and BPM results are algorithmic estimates.</span></div>
            <div class="setting-control"><label class="switch"><span class="sr-only">Show estimate warnings</span><input type="checkbox" data-check="show_estimates_warning" ${settings.show_estimates_warning ? 'checked' : ''}><span class="track" aria-hidden="true"></span></label></div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><strong>Inference device</strong><span>This build is deliberately CPU-only for broad Windows compatibility.</span></div>
            <div class="setting-control"><span class="badge cyan">CPU</span></div>
          </div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:12px">${icon('save')} Save changes</div>
          <p class="small muted">Settings are validated by the local server and applied to new jobs immediately.</p>
          <div class="row-wrap" style="margin-top:12px">
            <button class="btn btn-primary btn-block" type="button" data-save>${icon('save')} Save settings</button>
          </div>
          <div class="row-wrap" style="margin-top:6px">
            <button class="btn btn-sm btn-ghost" type="button" data-reload>${icon('refresh-cw')} Reload</button>
            <button class="btn btn-sm btn-ghost" type="button" data-reset>${icon('rotate-ccw')} Defaults</button>
          </div>
        </section>

        <section class="card card-pad">
          <div class="card-title">${icon('monitor')} System</div>
          <div class="divider"></div>
          <dl class="kv">
            <dt>App</dt><dd>v${escapeHtml(health?.version || '1.0.0')}</dd>
            <dt>Python</dt><dd>${escapeHtml(system?.python || health?.python || '—')}</dd>
            <dt>CPU cores</dt><dd>${cpu}</dd>
            <dt>Real threads</dt><dd>${effectiveThreads}</dd>
            <dt>PyTorch</dt><dd>${escapeHtml(health?.torch?.version || 'CPU build')}</dd>
            <dt>FFmpeg</dt><dd>${health?.ffmpeg?.available ? `<span class="text-green">${escapeHtml(health.ffmpeg.version || 'Ready')}</span>` : '<span class="text-red">Missing</span>'}</dd>
            <dt>FFprobe</dt><dd>${health?.ffprobe?.available ? '<span class="text-green">Ready</span>' : '<span class="text-red">Missing</span>'}</dd>
            <dt>Free disk</dt><dd>${health?.store?.free_gb != null ? `${health.store.free_gb} GB` : '—'}</dd>
            <dt>Uptime</dt><dd>${health?.uptime_seconds ? formatTime(health.uptime_seconds) : '—'}</dd>
          </dl>
        </section>

        <section class="card card-pad">
          <div class="card-title">${icon('folder')} Local folders</div>
          <div class="divider"></div>
          <dl class="kv">
            <dt>Outputs</dt><dd class="mono">output</dd>
            <dt>Uploads</dt><dd class="mono">temp/uploads</dd>
            <dt>Work</dt><dd class="mono">temp/work</dd>
            <dt>Models</dt><dd class="mono">models/demucs</dd>
            <dt>Database</dt><dd class="mono">data/library.db</dd>
          </dl>
        </section>

        <section class="card card-pad stack" style="gap:9px">
          <div class="card-title">${icon('wrench')} Maintenance</div>
          <p class="small muted">These actions never delete your uploaded source files or finished outputs.</p>
          <button class="btn btn-sm btn-outline" type="button" data-cleanup>${icon('trash-2')} Clean temporary work files</button>
          <button class="btn btn-sm btn-ghost" type="button" data-clear-history>${icon('history')} Clear activity history</button>
        </section>

        <div class="notice info">${icon('shield-check')}<div>The server binds only to <span class="mono">127.0.0.1</span>. No telemetry, accounts or cloud requests are made during normal use.</div></div>
      </aside>
    </div>
  `;

  const saveButton = root.querySelector('[data-save]');
  const modelSelect = root.querySelector('[data-model]');

  const outputs = {
    threads: (v) => Number(v) === 0 ? `Auto (${effectiveThreads})` : `${v}`,
    segment: (v) => `${v} s`,
    overlap: (v) => `${Math.round(Number(v) * 100)}%`,
    shifts: (v) => `${v}`,
    max_upload_mb: (v) => `${v} MB`,
    max_duration_min: (v) => `${v} min`,
    max_join_files: (v) => `${v}`,
    keep_temp_hours: (v) => `${v} h`,
  };
  root.querySelectorAll('[data-setting][type="range"]').forEach((input) => {
    const key = input.dataset.setting;
    bindRange(input, root.querySelector(`[data-out="${key}"]`), outputs[key] || ((v) => v));
  });

  function collectSettings() {
    const payload = {};
    root.querySelectorAll('[data-setting]').forEach((input) => {
      const key = input.dataset.setting;
      if (input.type === 'range') payload[key] = Number(input.value);
      else if (['segment', 'shifts', 'max_upload_mb', 'max_duration_min', 'max_join_files', 'keep_temp_hours'].includes(key)) payload[key] = Number(input.value);
      else payload[key] = input.value;
    });
    root.querySelectorAll('[data-check]').forEach((input) => {
      payload[input.dataset.check] = input.checked;
    });
    if (modelSelect && modelSelect.value) payload.default_model = modelSelect.value;
    payload.device = 'cpu';
    return payload;
  }

  function applyToForm(next) {
    root.querySelectorAll('[data-setting]').forEach((input) => {
      const key = input.dataset.setting;
      if (!(key in next)) return;
      input.value = String(next[key]);
      if (input.type === 'range') input.dispatchEvent(new Event('input'));
    });
    root.querySelectorAll('[data-check]').forEach((input) => {
      const key = input.dataset.check;
      if (key in next) input.checked = Boolean(next[key]);
    });
    if (modelSelect) {
      const currentDefault = next.default_model;
      if (currentDefault) modelSelect.value = currentDefault;
    }
  }

  async function save() {
    setButtonBusy(saveButton, true, 'Saving…');
    try {
      const response = await api.saveSettings(collectSettings());
      settings = response.settings;
      appState.settings = settings;
      applyToForm(settings);
      toast(response.message || 'Settings saved.', 'success');
      await refreshHealth({ quiet: true });
    } catch (error) {
      toast(error.message, 'error', 'Could not save settings');
    } finally {
      setButtonBusy(saveButton, false);
    }
  }

  async function reload() {
    try {
      const response = await api.getSettings();
      settings = response.settings;
      system = response.system;
      appState.settings = settings;
      applyToForm(settings);
      toast('Settings reloaded from disk.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  saveButton.addEventListener('click', save);
  root.querySelector('[data-reload]').addEventListener('click', reload);
  root.querySelector('[data-reset]').addEventListener('click', () => {
    applyToForm({ ...DEFAULTS, default_model: settings?.default_model || '' });
    toast('Defaults filled in. Click Save settings to apply them.', 'info');
  });

  root.querySelector('[data-cleanup]').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Clean temporary work files?',
      message: 'Files inside temp/work are removed. Uploaded sources, model files, outputs and history records remain.',
      confirmText: 'Clean files',
    });
    if (!ok) return;
    try {
      const response = await api.cleanup();
      toast(response.message, 'success');
    } catch (error) { toast(error.message, 'error'); }
  });

  root.querySelector('[data-clear-history]').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Clear activity history?',
      message: 'The history list is cleared. Audio files and generated outputs are not deleted.',
      confirmText: 'Clear history',
      danger: true,
    });
    if (!ok) return;
    try {
      const response = await api.clearHistory();
      toast(response.message, 'success');
    } catch (error) { toast(error.message, 'error'); }
  });

  refreshIcons();
  return () => { disposed = true; };
}
