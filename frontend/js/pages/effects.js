import { api, runJob, ApiError } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatTime, setButtonBusy,
  notice, bindRange, rangeFill, clamp,
} from '../ui.js';
import {
  createUploadZone, sourceFileCard, JobPanel, createDownloadSection,
  createPlayerSection, createTrackRow,
} from '../components.js';
import { AudioEngine } from '../player.js';
import { resolveInitialFile } from '../state.js';

export const meta = {
  id: 'effects',
  title: 'Audio Effects',
  eyebrow: 'Audio Tools',
  icon: 'sliders-horizontal',
};

const EFFECTS = {
  normalize: {
    title: 'Normalize', icon: 'activity', desc: 'Raise or lower the whole file to a target level.',
    params: [
      { key: 'target_db', label: 'Target', type: 'range', min: -20, max: 0, step: 0.5, value: -1, format: (v) => `${v} dB` },
      { key: 'mode', label: 'Mode', type: 'select', options: [['peak', 'Peak'], ['rms', 'RMS loudness']], value: 'peak' },
    ],
  },
  gain: {
    title: 'Volume gain', icon: 'volume-2', desc: 'Simple gain in decibels.',
    params: [{ key: 'db', label: 'Gain', type: 'range', min: -24, max: 24, step: 0.5, value: 0, format: (v) => `${v > 0 ? '+' : ''}${v} dB` }],
  },
  fade_in: {
    title: 'Fade in', icon: 'arrow-up-right', desc: 'Smoothly bring the start of the file up.',
    params: [{ key: 'seconds', label: 'Length', type: 'range', min: 0, max: 10, step: 0.1, value: 1, format: (v) => `${Number(v).toFixed(1)} s` }],
  },
  fade_out: {
    title: 'Fade out', icon: 'arrow-down-right', desc: 'Smoothly fade the end of the file down.',
    params: [{ key: 'seconds', label: 'Length', type: 'range', min: 0, max: 10, step: 0.1, value: 1, format: (v) => `${Number(v).toFixed(1)} s` }],
  },
  equalizer: {
    title: 'Three-band EQ', icon: 'sliders-horizontal', desc: 'Shape lows, mids and highs with real filters.',
    params: [
      { key: 'low_db', label: 'Low', type: 'range', min: -18, max: 18, step: 0.5, value: 0, format: (v) => `${v > 0 ? '+' : ''}${v} dB` },
      { key: 'mid_db', label: 'Mid', type: 'range', min: -18, max: 18, step: 0.5, value: 0, format: (v) => `${v > 0 ? '+' : ''}${v} dB` },
      { key: 'high_db', label: 'High', type: 'range', min: -18, max: 18, step: 0.5, value: 0, format: (v) => `${v > 0 ? '+' : ''}${v} dB` },
    ],
  },
  bass_boost: {
    title: 'Bass boost', icon: 'speaker', desc: 'Lift the low end with a filtered gain stage.',
    params: [{ key: 'amount_db', label: 'Amount', type: 'range', min: 0, max: 18, step: 0.5, value: 5, format: (v) => `+${v} dB` }],
  },
  remove_silence: {
    title: 'Remove silence', icon: 'scissors', desc: 'Trim and collapse quiet sections.',
    params: [
      { key: 'threshold_db', label: 'Threshold', type: 'range', min: -70, max: -20, step: 1, value: -45, format: (v) => `${v} dB` },
      { key: 'min_silence', label: 'Min silence', type: 'range', min: 0.1, max: 3, step: 0.05, value: 0.35, format: (v) => `${Number(v).toFixed(2)} s` },
    ],
  },
  mono: { title: 'Mono', icon: 'circle', desc: 'Sum both channels to mono.', params: [] },
  stereo: { title: 'Stereo', icon: 'circle-dot', desc: 'Force the output to two channels.', params: [] },
  reverse: { title: 'Reverse', icon: 'repeat', desc: 'Play the whole file backwards.', params: [] },
};

const PRESETS = {
  polish: {
    label: 'Polish a song',
    chain: [
      { type: 'equalizer', params: { low_db: -1, mid_db: 0, high_db: 1.5 } },
      { type: 'normalize', params: { target_db: -1, mode: 'peak' } },
    ],
  },
  bass: {
    label: 'Warm bass',
    chain: [
      { type: 'bass_boost', params: { amount_db: 4 } },
      { type: 'normalize', params: { target_db: -1, mode: 'peak' } },
    ],
  },
  voice: {
    label: 'Voice cleanup',
    chain: [
      { type: 'remove_silence', params: { threshold_db: -48, min_silence: 0.45, keep_silence: 0.08 } },
      { type: 'equalizer', params: { low_db: -3, mid_db: 1.5, high_db: 0.5 } },
      { type: 'normalize', params: { target_db: -1, mode: 'peak' } },
    ],
  },
  lofi: {
    label: 'Lo-fi mono',
    chain: [
      { type: 'mono', params: {} },
      { type: 'equalizer', params: { low_db: 1, mid_db: -1, high_db: -5 } },
      { type: 'fade_in', params: { seconds: 0.5 } },
      { type: 'fade_out', params: { seconds: 0.8 } },
      { type: 'normalize', params: { target_db: -2, mode: 'peak' } },
    ],
  },
};

export async function render(root, ctx) {
  let file = null;
  let chain = [];
  let engine = null;
  let trackRow = null;
  let jobController = null;
  let currentJobId = null;
  let disposed = false;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">DSP rack</span><span class="badge">Non-destructive</span></div>
        <h2>Audio Effects</h2>
        <p>Build a real processing chain: EQ, fades, normalization, silence removal and more. The source file is never modified.</p>
      </div>
      <div class="actions"><a class="btn btn-sm btn-outline" href="#/studio">${icon('audio-lines')} Mix in Studio</a></div>
    </div>

    <div class="tool-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('file-audio')} Source audio</div><div class="card-sub">Choose a song, stem or recording to process.</div></div>
            <span class="badge">STEP 1</span>
          </div>
          <div data-source></div>
        </section>

        <section class="card card-pad stack" style="gap:12px">
          <div class="split">
            <div>
              <div class="card-title">${icon('sliders-horizontal')} Effect chain</div>
              <div class="card-sub">Effects run from top to bottom in real audio processing.</div>
            </div>
            <div class="row-wrap">
              <select class="select" data-add-select style="min-width:180px" aria-label="Choose effect"></select>
              <button class="btn btn-sm btn-outline" type="button" data-add>${icon('plus')} Add</button>
            </div>
          </div>
          <div class="chip-row" data-presets></div>
          <div class="stack" style="gap:8px" data-chain></div>
        </section>

        <div data-job></div>

        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('sliders-horizontal')} Processed audio</h3>
            <span class="badge green">Ready</span>
            <span class="muted" data-result-meta></span>
          </div>
          <div data-player></div>
          <div data-downloads></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:14px">${icon('download')} Export</div>
          <div class="control">
            <span class="control-label">Formats</span>
            <div class="chip-row" data-formats>
              <button class="chip active" type="button" data-format="wav">${icon('check')} WAV</button>
              <button class="chip active" type="button" data-format="mp3">${icon('check')} MP3</button>
              <button class="chip" type="button" data-format="flac">${icon('circle')} FLAC</button>
            </div>
          </div>
          <div class="notice warn" style="margin-bottom:14px">${icon('triangle-alert')}<div>Effects are destructive to the output only. Keep the original safe; it stays in your library.</div></div>
          <button class="btn btn-primary btn-lg btn-block primary-action" type="button" data-process disabled>
            ${icon('wand-sparkles')} <span>Apply effect chain</span>
          </button>
          <div class="action-hint">Long chains and silence removal can take a little longer.</div>
        </section>
        <div class="notice info">${icon('info')}<div>Presets are starting points. Open a row to edit its actual parameters; nothing is hidden or simulated.</div></div>
      </aside>
    </div>
  `;

  const sourceSlot = root.querySelector('[data-source]');
  const chainSlot = root.querySelector('[data-chain]');
  const addSelect = root.querySelector('[data-add-select]');
  const presetsSlot = root.querySelector('[data-presets]');
  const processButton = root.querySelector('[data-process]');
  const jobSlot = root.querySelector('[data-job]');
  const results = root.querySelector('[data-results]');
  const playerSlot = root.querySelector('[data-player]');
  const downloadsSlot = root.querySelector('[data-downloads]');
  const resultMeta = root.querySelector('[data-result-meta]');
  const formats = new Set(['wav', 'mp3']);

  const jobPanel = new JobPanel({
    onCancel: async () => { if (currentJobId) { try { await api.cancelJob(currentJobId); } catch (error) { toast(error.message, 'error'); } } },
  });
  jobSlot.appendChild(jobPanel.element);

  addSelect.innerHTML = Object.entries(EFFECTS).map(([id, effect]) =>
    `<option value="${id}">${escapeHtml(effect.title)}</option>`).join('');

  Object.entries(PRESETS).forEach(([id, preset]) => {
    const button = document.createElement('button');
    button.className = 'chip';
    button.type = 'button';
    button.textContent = preset.label;
    button.addEventListener('click', () => {
      chain = preset.chain.map((item) => ({
        type: item.type,
        params: { ...defaultParams(item.type), ...item.params },
      }));
      renderChain();
      toast(`Loaded the "${preset.label}" chain.`, 'info');
    });
    presetsSlot.appendChild(button);
  });

  root.querySelectorAll('[data-format]').forEach((button) => {
    button.addEventListener('click', () => {
      const format = button.dataset.format;
      if (formats.has(format) && formats.size > 1) formats.delete(format);
      else formats.add(format);
      if (format === 'wav') formats.add('wav');
      button.classList.toggle('active', formats.has(format));
      button.querySelector('i')?.setAttribute('data-lucide', formats.has(format) ? 'check' : 'circle');
      refreshIcons();
    });
  });

  function defaultParams(type) {
    const definition = EFFECTS[type];
    if (!definition) return {};
    return Object.fromEntries(definition.params.map((param) => [param.key, param.value]));
  }

  function setSource(nextFile) {
    file = nextFile;
    sourceSlot.innerHTML = '';
    if (file) sourceSlot.appendChild(sourceFileCard(file, { onClear: () => setSource(null), onReplace: showUploader }));
    else showUploader();
    updateState();
  }
  function showUploader() {
    file = null;
    sourceSlot.innerHTML = '';
    const zone = createUploadZone({
      label: 'Drop audio to process',
      hint: 'or click to choose a file',
      onFile: setSource,
    });
    sourceSlot.appendChild(zone.element);
    updateState();
  }

  function addEffect(type) {
    if (chain.length >= 12) {
      toast('A chain can contain at most 12 effects.', 'warn');
      return;
    }
    const definition = EFFECTS[type];
    if (!definition) return;
    chain.push({ type, params: defaultParams(type) });
    renderChain();
    toast(`${definition.title} added to the chain.`, 'success');
  }

  function renderChain() {
    chainSlot.innerHTML = '';
    if (!chain.length) {
      chainSlot.innerHTML = notice('info', 'The chain is empty.', 'Add an effect or choose a preset to begin. An empty chain will not run.');
      refreshIcons();
      updateState();
      return;
    }
    chain.forEach((item, index) => {
      const definition = EFFECTS[item.type];
      if (!definition) return;
      const card = document.createElement('div');
      card.className = 'effect-card';
      card.innerHTML = `
        <div class="effect-head">
          <span class="effect-index mono">${index + 1}</span>
          <span class="effect-icon">${icon(definition.icon)}</span>
          <div class="effect-title">
            <strong>${escapeHtml(definition.title)}</strong>
            <span>${escapeHtml(definition.desc)}</span>
          </div>
          <div class="effect-actions">
            <button class="icon-btn" type="button" data-up ${index === 0 ? 'disabled' : ''} title="Move up" aria-label="Move effect up">${icon('arrow-up')}</button>
            <button class="icon-btn" type="button" data-down ${index === chain.length - 1 ? 'disabled' : ''} title="Move down" aria-label="Move effect down">${icon('arrow-down')}</button>
            <button class="icon-btn" type="button" data-remove title="Remove effect" aria-label="Remove effect">${icon('trash-2')}</button>
          </div>
        </div>
        <div class="effect-body" data-body>${renderParams(item, definition)}</div>
      `;
      card.querySelector('[data-up]')?.addEventListener('click', () => {
        if (index === 0) return;
        [chain[index - 1], chain[index]] = [chain[index], chain[index - 1]];
        renderChain();
      });
      card.querySelector('[data-down]')?.addEventListener('click', () => {
        if (index === chain.length - 1) return;
        [chain[index + 1], chain[index]] = [chain[index], chain[index + 1]];
        renderChain();
      });
      card.querySelector('[data-remove]').addEventListener('click', () => {
        chain.splice(index, 1);
        renderChain();
      });
      bindParams(card, item);
      chainSlot.appendChild(card);
    });
    refreshIcons();
    updateState();
  }

  function renderParams(item, definition) {
    if (!definition.params.length) {
      return '<div class="hint-text" style="padding:2px 0">This effect has no parameters.</div>';
    }
    return definition.params.map((param) => {
      const value = item.params[param.key] ?? param.value;
      if (param.type === 'select') {
        return `
          <label class="effect-param">
            <span class="control-label">${escapeHtml(param.label)}</span>
            <select class="select" data-param="${escapeHtml(param.key)}">
              ${param.options.map(([optionValue, label]) => `<option value="${escapeHtml(optionValue)}" ${optionValue === value ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
            </select>
          </label>
        `;
      }
      return `
        <label class="effect-param">
          <span class="control-label"><span>${escapeHtml(param.label)}</span><output data-out="${escapeHtml(param.key)}">${escapeHtml(param.format(Number(value)))}</output></span>
          <input type="range" data-param="${escapeHtml(param.key)}" min="${param.min}" max="${param.max}" step="${param.step}" value="${value}">
        </label>
      `;
    }).join('');
  }

  function bindParams(card, item) {
    const definition = EFFECTS[item.type];
    card.querySelectorAll('[data-param]').forEach((input) => {
      const key = input.dataset.param;
      const param = definition.params.find((entry) => entry.key === key);
      if (!param) return;
      if (input.tagName === 'SELECT') {
        input.addEventListener('change', () => { item.params[key] = input.value; });
      } else {
        rangeFill(input);
        const output = card.querySelector(`[data-out="${key}"]`);
        input.addEventListener('input', () => {
          const value = Number(input.value);
          item.params[key] = value;
          if (output) output.textContent = param.format(value);
          rangeFill(input);
        });
      }
    });
  }

  function updateState() {
    processButton.disabled = !file || !chain.length;
  }

  function cleanupPlayer() {
    trackRow?.destroy(); trackRow = null;
    if (engine) { engine.destroy(); engine = null; }
    playerSlot.innerHTML = '';
  }

  async function process() {
    if (!file || !chain.length) return;
    cleanupPlayer();
    results.classList.add('hidden');
    setButtonBusy(processButton, true, 'Processing effects…');
    jobPanel.show('Applying the effect chain');
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.effect({
          file_id: file.id,
          effects: chain.map((item) => ({ type: item.type, params: item.params })),
          formats: Array.from(formats),
        }),
        {
          signal: jobController.signal,
          onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
        },
      );
      if (disposed) return;
      jobPanel.done('The processed audio is ready.');
      await showResult(job.result);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide(); toast('Effect processing cancelled.', 'info');
      } else {
        jobPanel.error(error.message); toast(error.message, 'error', 'Processing failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(processButton, false);
    }
  }

  async function showResult(result) {
    results.classList.remove('hidden');
    const names = chain.map((item) => EFFECTS[item.type]?.title || item.type).join(' → ');
    resultMeta.textContent = `${chain.length} effect${chain.length === 1 ? '' : 's'} · ${formatTime(result.duration)}`;
    const files = result.files || [];
    const preview = files.find((f) => f.ext === 'wav') || files.find((f) => f.ext === 'mp3') || files[0];
    playerSlot.innerHTML = '<div class="skeleton" style="height:160px"></div>';
    downloadsSlot.innerHTML = '';
    if (preview) {
      try {
        engine = new AudioEngine();
        await engine.load([{ id: preview.id, url: preview.media_url, name: preview.name }]);
        if (disposed) return;
        const section = createPlayerSection({ engine, title: 'Processed preview', subtitle: names });
        playerSlot.replaceChildren(section.element);
        trackRow = createTrackRow({ file: preview, label: 'Effect chain output', color: 'var(--green)', engine, showMix: false });
        section.tracksContainer.appendChild(trackRow.element);
      } catch (error) {
        playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message));
        refreshIcons();
      }
    }
    downloadsSlot.appendChild(createDownloadSection(files, null, { title: 'Download processed audio' }));
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Effect chain applied.', 'success');
  }

  root.querySelector('[data-add]').addEventListener('click', () => addEffect(addSelect.value));
  processButton.addEventListener('click', process);

  const initial = await resolveInitialFile(ctx.query || {});
  if (initial) setSource(initial);
  else showUploader();
  renderChain();
  refreshIcons();

  return () => {
    disposed = true;
    jobController?.abort();
    cleanupPlayer();
  };
}
