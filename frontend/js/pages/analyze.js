import { api, runJob, ApiError } from '../api.js';
import {
  icon, escapeHtml, refreshIcons, toast, formatTime, setButtonBusy, notice,
  audioMetaLine, clamp,
} from '../ui.js';
import {
  createUploadZone, sourceFileCard, JobPanel, createPlayerSection, createTrackRow,
} from '../components.js';
import { AudioEngine } from '../player.js';
import { resolveInitialFile, navigateWithFile } from '../state.js';

export const meta = {
  id: 'analyze',
  title: 'Key & BPM Finder',
  eyebrow: 'Audio Tools',
  icon: 'activity',
};

export async function render(root, ctx) {
  let file = null;
  let result = null;
  let engine = null;
  let trackRow = null;
  let jobController = null;
  let currentJobId = null;
  let disposed = false;
  let tapTimes = [];
  let manualBpm = null;

  root.innerHTML = `
    <div class="page-head">
      <div class="titles">
        <div class="row" style="gap:8px;margin-bottom:4px"><span class="badge primary">Analysis</span><span class="badge">Estimated</span></div>
        <h2>Key & BPM Finder</h2>
        <p>Estimate the musical key, tempo and beat grid of a track. Results are algorithmic estimates, not ground truth.</p>
      </div>
      <div class="actions"><button class="btn btn-sm btn-outline" type="button" data-scroll-manual>${icon('activity')} Tap along manually</button></div>
    </div>

    <div class="tool-layout">
      <div class="tool-main">
        <section class="card card-pad stack" style="gap:12px">
          <div class="card-head" style="margin:0">
            <div><div class="card-title">${icon('file-audio')} Source audio</div><div class="card-sub">Choose a track to analyse locally.</div></div>
            <span class="badge">STEP 1</span>
          </div>
          <div data-source></div>
        </section>
        <div data-job></div>

        <section class="stack hidden" data-results style="gap:14px">
          <div class="section-head" style="margin:0">
            <h3>${icon('activity')} Analysis</h3>
            <span class="badge amber">Estimated</span>
            <span class="muted" data-result-meta></span>
          </div>

          <div class="analysis-grid">
            <div class="analysis-big">
              <div class="label">${icon('key-round')} Musical key</div>
              <div class="value" data-key>—</div>
              <div class="sub" data-key-sub>Waiting for analysis</div>
            </div>
            <div class="analysis-big">
              <div class="label">${icon('activity')} Tempo</div>
              <div class="value"><span data-bpm>—</span> <small>BPM</small></div>
              <div class="sub" data-bpm-sub>Waiting for analysis</div>
            </div>
          </div>

          <div class="card card-pad stack" style="gap:10px">
            <div class="split">
              <div>
                <div class="card-title">${icon('list-music')} Beat grid</div>
                <div class="card-sub" data-beat-sub>Detected beats will be marked on the waveform.</div>
              </div>
              <div class="chip-row" data-candidates></div>
            </div>
            <div data-player></div>
          </div>

          <div class="grid grid-2" style="align-items:start">
            <div class="card card-pad">
              <div class="card-title">${icon('activity')} Manual tempo</div>
              <div class="card-sub">Tap the beat or type a value. Manual tempo only changes the label; it does not rewrite the analysis.</div>
              <div class="row" style="margin-top:12px">
                <input class="input" type="number" min="30" max="300" step="0.1" data-bpm-input style="max-width:120px" aria-label="Manual BPM">
                <button class="btn btn-sm btn-outline" type="button" data-bpm-set>Set</button>
                <button class="btn btn-sm btn-cyan" type="button" data-tap>${icon('hand')} Tap tempo</button>
                <span class="badge" data-manual-badge hidden>Manual</span>
              </div>
              <div class="hint-text" data-tap-hint style="margin-top:7px">Tap at a steady pace at least three times.</div>
            </div>
            <div class="card card-pad">
              <div class="card-title">${icon('folder-output')} Use this track</div>
              <div class="card-sub">Send the analysed file to another local tool without uploading it again.</div>
              <div class="row-wrap" style="margin-top:12px">
                <button class="btn btn-sm btn-outline" type="button" data-open="vocal-remover">${icon('mic-vocal')} Vocal remover</button>
                <button class="btn btn-sm btn-outline" type="button" data-open="cutter">${icon('scissors')} Cutter</button>
                <button class="btn btn-sm btn-outline" type="button" data-open="studio">${icon('audio-lines')} Studio</button>
              </div>
            </div>
          </div>

          <div data-warning></div>
        </section>
      </div>

      <aside class="tool-side">
        <section class="card control-panel">
          <div class="card-title" style="margin-bottom:12px">${icon('info')} How it works</div>
          <div class="stack" style="gap:11px">
            <div class="panel-soft">
              <div class="small"><strong>Key</strong></div>
              <div class="tiny muted" style="margin-top:2px">Chroma features matched against Krumhansl-Kessler major and minor profiles. The runner-up separation is reported, not a fake confidence score.</div>
            </div>
            <div class="panel-soft">
              <div class="small"><strong>Tempo & beats</strong></div>
              <div class="tiny muted" style="margin-top:2px">Librosa beat tracking finds the pulse and each beat position. Sparse or rubato music may confuse it.</div>
            </div>
            <div class="panel-soft">
              <div class="small"><strong>Half / double time</strong></div>
              <div class="tiny muted" style="margin-top:2px">The same groove can be counted at half or double tempo. Use the candidate buttons to compare.</div>
            </div>
          </div>
          <div class="divider"></div>
          <button class="btn btn-primary btn-lg btn-block" type="button" data-analyze disabled>${icon('scan-line')} <span>Analyse audio</span></button>
          <div class="action-hint">No files are generated; analysis runs on a temporary decode.</div>
        </section>
        <div class="notice warn">${icon('triangle-alert')}<div><strong>Estimates only.</strong> Key and tempo detection can be wrong, especially for live drums, classical music and unusual modulations.</div></div>
      </aside>
    </div>
  `;

  const sourceSlot = root.querySelector('[data-source]');
  const analyzeButton = root.querySelector('[data-analyze]');
  const jobSlot = root.querySelector('[data-job]');
  const results = root.querySelector('[data-results]');
  const playerSlot = root.querySelector('[data-player]');
  const resultMeta = root.querySelector('[data-result-meta]');
  const keyEl = root.querySelector('[data-key]');
  const keySub = root.querySelector('[data-key-sub]');
  const bpmEl = root.querySelector('[data-bpm]');
  const bpmSub = root.querySelector('[data-bpm-sub]');
  const beatSub = root.querySelector('[data-beat-sub]');
  const candidatesEl = root.querySelector('[data-candidates]');
  const warningEl = root.querySelector('[data-warning]');
  const bpmInput = root.querySelector('[data-bpm-input]');
  const manualBadge = root.querySelector('[data-manual-badge]');
  const tapHint = root.querySelector('[data-tap-hint]');

  const jobPanel = new JobPanel({
    onCancel: async () => { if (currentJobId) { try { await api.cancelJob(currentJobId); } catch (error) { toast(error.message, 'error'); } } },
  });
  jobSlot.appendChild(jobPanel.element);

  function setSource(nextFile) {
    file = nextFile;
    sourceSlot.innerHTML = '';
    if (file) sourceSlot.appendChild(sourceFileCard(file, { onClear: () => setSource(null), onReplace: showUploader }));
    else showUploader();
    analyzeButton.disabled = !file;
    results.classList.add('hidden');
    cleanupPlayer();
  }
  function showUploader() {
    file = null;
    sourceSlot.innerHTML = '';
    const zone = createUploadZone({
      label: 'Drop a song to analyse',
      hint: 'or click to choose an audio file',
      onFile: setSource,
    });
    sourceSlot.appendChild(zone.element);
    analyzeButton.disabled = true;
  }

  function cleanupPlayer() {
    trackRow?.destroy(); trackRow = null;
    if (engine) { engine.destroy(); engine = null; }
    playerSlot.innerHTML = '';
  }

  async function analyze() {
    if (!file) return;
    results.classList.add('hidden');
    cleanupPlayer();
    setButtonBusy(analyzeButton, true, 'Analysing…');
    jobPanel.show('Analysing key and tempo');
    jobController?.abort();
    jobController = new AbortController();
    try {
      const job = await runJob(
        () => api.analyze({ file_id: file.id }),
        {
          signal: jobController.signal,
          onUpdate: (update) => { currentJobId = update.id; jobPanel.update(update); },
        },
      );
      if (disposed) return;
      result = job.result;
      manualBpm = null;
      jobPanel.done('Analysis complete.');
      results.classList.remove('hidden');
      renderAnalysis(result);
      await buildPlayer();
      results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      if (error instanceof ApiError && error.code === 'cancelled') {
        jobPanel.hide(); toast('Analysis cancelled.', 'info');
      } else {
        jobPanel.error(error.message);
        toast(error.message, 'error', 'Analysis failed');
      }
    } finally {
      currentJobId = null;
      if (!disposed) setButtonBusy(analyzeButton, false);
    }
  }

  function renderAnalysis(data) {
    const key = data.key || {};
    const rhythm = data.rhythm || {};
    keyEl.textContent = key.label || 'Unknown';
    keyEl.style.fontSize = String(key.label || '').length > 9 ? '34px' : '44px';
    const sep = Number(key.separation);
    keySub.textContent = Number.isFinite(sep)
      ? `${key.method || 'Chroma profile'} · runner-up separation ${(sep * 100).toFixed(1)}%`
      : (key.error || 'Key estimate unavailable');
    bpmEl.textContent = rhythm.bpm_display ?? rhythm.bpm ?? '—';
    bpmSub.textContent = rhythm.error
      ? rhythm.error
      : `${rhythm.beat_count ?? 0} beats detected · ${rhythm.method || 'Beat tracker'}`;
    beatSub.textContent = `${rhythm.beat_count ?? 0} detected beats are drawn as cyan markers on the waveform.`;
    resultMeta.textContent = `${formatTime(data.duration)} · ${data.original_sample_rate ? `${(data.original_sample_rate / 1000).toFixed(1)} kHz` : ''}`;
    candidatesEl.innerHTML = '';
    for (const candidate of rhythm.candidates || []) {
      const button = document.createElement('button');
      button.className = 'chip';
      button.type = 'button';
      button.textContent = `${candidate} BPM`;
      button.addEventListener('click', () => setManualBpm(candidate));
      candidatesEl.appendChild(button);
    }
    if (rhythm.bpm) {
      bpmInput.value = String(rhythm.bpm);
      setManualBpm(rhythm.bpm, { silent: true, reset: true });
    }
    warningEl.innerHTML = notice(
      'warn', 'Treat this as a starting point.',
      'Key and BPM are estimates. Check the beat grid by ear, compare half/double tempo candidates, and adjust the tempo manually if needed.',
      'triangle-alert',
    );
    refreshIcons();
  }

  function setManualBpm(value, { silent = false, reset = false } = {}) {
    const bpm = clamp(Number(value), 30, 300);
    if (!Number.isFinite(bpm)) return;
    manualBpm = bpm;
    bpmEl.textContent = Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
    bpmInput.value = String(Number(bpm.toFixed(1)));
    manualBadge.hidden = Boolean(reset);
    if (!silent && result?.rhythm) {
      bpmSub.textContent = `Manual override · original estimate ${result.rhythm.bpm_display ?? result.rhythm.bpm} BPM`;
      toast(`Tempo set to ${Number(bpm.toFixed(1))} BPM (manual).`, 'info');
    }
    if (!silent) refreshIcons();
  }

  async function buildPlayer() {
    if (!file) return;
    playerSlot.innerHTML = '<div class="skeleton" style="height:100px"></div>';
    try {
      engine = new AudioEngine();
      await engine.load([{ id: file.id, url: file.media_url, name: file.name }]);
      if (disposed) return;
      const section = createPlayerSection({ engine, title: 'Beat grid preview', subtitle: 'Cyan markers show the detected beat positions.' });
      playerSlot.replaceChildren(section.element);
      trackRow = createTrackRow({
        file, label: file.name.replace(/\.[^.]+$/, ''), color: 'var(--cyan)', engine, showMix: false,
      });
      section.tracksContainer.appendChild(trackRow.element);
      const beats = result?.rhythm?.beats || [];
      const wrap = trackRow.element.querySelector('.wave-wrap');
      if (wrap && file.duration) {
        for (const beat of beats) {
          const marker = document.createElement('span');
          marker.className = 'beat-marker';
          marker.style.left = `${(beat / file.duration) * 100}%`;
          marker.title = `${beat.toFixed(2)}s`;
          wrap.appendChild(marker);
        }
      }
    } catch (error) {
      playerSlot.innerHTML = notice('warn', 'Preview unavailable', escapeHtml(error.message));
      refreshIcons();
    }
  }

  analyzeButton.addEventListener('click', analyze);
  root.querySelector('[data-scroll-manual]').addEventListener('click', () => {
    if (results.classList.contains('hidden')) {
      toast('Analyse a track first to unlock the manual tempo controls.', 'info');
      return;
    }
    root.querySelector('[data-tap]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  root.querySelector('[data-bpm-set]').addEventListener('click', () => setManualBpm(bpmInput.value));
  bpmInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') setManualBpm(bpmInput.value);
  });
  root.querySelector('[data-tap]').addEventListener('click', () => {
    const now = performance.now();
    if (tapTimes.length && now - tapTimes[tapTimes.length - 1] > 2500) tapTimes = [];
    tapTimes.push(now);
    if (tapTimes.length > 8) tapTimes.shift();
    if (tapTimes.length < 2) {
      tapHint.textContent = 'Keep tapping…';
      return;
    }
    const intervals = tapTimes.slice(1).map((time, index) => time - tapTimes[index]);
    const average = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
    if (average > 250 && average < 2000) {
      const bpm = 60000 / average;
      setManualBpm(bpm);
      tapHint.textContent = `Tap average: ${bpm.toFixed(1)} BPM (${tapTimes.length} taps). Click Tap again to reset after 2.5s.`;
    } else {
      tapHint.textContent = 'Taps were too slow or too fast. Try a steady pulse.';
    }
  });
  root.querySelectorAll('[data-open]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!file) return;
      navigateWithFile(button.dataset.open, file);
    });
  });

  const initial = await resolveInitialFile(ctx.query || {});
  if (initial) {
    setSource(initial);
    analyze();
  } else showUploader();
  refreshIcons();

  return () => {
    disposed = true;
    jobController?.abort();
    cleanupPlayer();
  };
}
