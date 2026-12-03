/* Local API client. Everything talks to 127.0.0.1 only. */

export class ApiError extends Error {
  constructor(message, { code = 'error', status = 0, job = null } = {}) {
    super(message || 'Something went wrong.');
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.job = job;
  }
}

async function parseResponse(response) {
  let data = null;
  const text = await response.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!response.ok) {
    const info = data && data.error ? data.error : null;
    throw new ApiError(
      info?.message || `Request failed (${response.status}).`,
      { code: info?.code || 'http_error', status: response.status },
    );
  }
  return data;
}

async function request(path, { method = 'GET', body = null, signal = null } = {}) {
  const options = {
    method,
    headers: { Accept: 'application/json' },
    signal,
    cache: 'no-store',
  };
  if (body !== null) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(
      'The local server is not responding. Make sure run.bat is still open.',
      { code: 'server_unreachable' },
    );
  }
  return parseResponse(response);
}

export const api = {
  request,
  health: () => request('/api/health'),
  getSettings: () => request('/api/settings'),
  saveSettings: (settings) => request('/api/settings', { method: 'POST', body: settings }),
  getModels: () => request('/api/models'),
  getRegistry: () => request('/api/models/registry'),
  installModel: (modelId, reinstall = false) =>
    request('/api/models/install', { method: 'POST', body: { model_id: modelId, reinstall } }),
  setDefaultModel: (modelId) =>
    request('/api/models/default', { method: 'POST', body: { model_id: modelId } }),
  verifyModel: (modelId) =>
    request(`/api/models/${encodeURIComponent(modelId)}/verify`, { method: 'POST' }),
  deleteModel: (modelId) =>
    request(`/api/models/${encodeURIComponent(modelId)}`, { method: 'DELETE' }),
  getFile: (fileId) => request(`/api/file/${encodeURIComponent(fileId)}`),
  deleteFile: (fileId) => request(`/api/file/${encodeURIComponent(fileId)}`, { method: 'DELETE' }),
  recent: (limit = 24) => request(`/api/recent?limit=${limit}`),
  history: (limit = 30) => request(`/api/history?limit=${limit}`),
  jobs: (limit = 20) => request(`/api/jobs?limit=${limit}`),
  getJob: (jobId) => request(`/api/jobs/${encodeURIComponent(jobId)}`),
  cancelJob: (jobId) =>
    request(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),
  cleanup: () => request('/api/system/cleanup', { method: 'POST' }),
  clearHistory: () => request('/api/system/clear-history', { method: 'POST' }),

  vocalRemove: (payload) => request('/api/vocal/remove', { method: 'POST', body: payload }),
  splitStems: (payload) => request('/api/stems/split', { method: 'POST', body: payload }),
  pitch: (payload) => request('/api/audio/pitch', { method: 'POST', body: payload }),
  speed: (payload) => request('/api/audio/speed', { method: 'POST', body: payload }),
  analyze: (payload) => request('/api/audio/analyze', { method: 'POST', body: payload }),
  cut: (payload) => request('/api/audio/cut', { method: 'POST', body: payload }),
  join: (payload) => request('/api/audio/join', { method: 'POST', body: payload }),
  effect: (payload) => request('/api/audio/effect', { method: 'POST', body: payload }),
  convert: (payload) => request('/api/audio/convert', { method: 'POST', body: payload }),
  karaokeMix: (payload) => request('/api/karaoke/mix', { method: 'POST', body: payload }),
  studioMix: (payload) => request('/api/studio/mix', { method: 'POST', body: payload }),
};

/** Upload with real progress through XHR (fetch has no upload progress). */
export function uploadFile(file, { onProgress = null, field = 'file', endpoint = '/api/upload', extra = {} } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint);
    xhr.responseType = 'text';
    xhr.timeout = 0;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(event.loaded / event.total, event.loaded, event.total);
      }
    };
    xhr.onload = () => {
      let data = null;
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { data = null; }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data?.file ?? data);
        return;
      }
      const info = data && data.error ? data.error : null;
      reject(new ApiError(
        info?.message || `Upload failed (${xhr.status}).`,
        { code: info?.code || 'upload_failed', status: xhr.status },
      ));
    };
    xhr.onerror = () => reject(new ApiError(
      'Could not upload the file to the local server.', { code: 'upload_failed' },
    ));
    xhr.ontimeout = () => reject(new ApiError('The upload timed out.', { code: 'upload_timeout' }));
    const form = new FormData();
    form.append(field, file, file.name || 'audio');
    Object.entries(extra).forEach(([key, value]) => form.append(key, value));
    xhr.send(form);
  });
}

/** Convert a browser recording (WebM/OGG) into a normal local file. */
export function uploadRecording(blob, filename, format = 'wav', onProgress = null) {
  return uploadFile(
    new File([blob], filename, { type: blob.type || 'audio/webm' }),
    { onProgress, endpoint: '/api/recording/convert', extra: { format } },
  );
}

export function uploadModelFiles(modelId, files, onProgress = null) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/models/import');
    xhr.responseType = 'text';
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      let data = null;
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { data = null; }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
      const info = data && data.error ? data.error : null;
      reject(new ApiError(info?.message || 'Model import failed.', {
        code: info?.code || 'import_failed', status: xhr.status,
      }));
    };
    xhr.onerror = () => reject(new ApiError('Could not upload the model files.', { code: 'import_failed' }));
    const form = new FormData();
    form.append('model_id', modelId);
    for (const file of files) form.append('files', file, file.name);
    xhr.send(form);
  });
}

const delay = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(new DOMException('Aborted', 'AbortError'));
    return;
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    reject(new DOMException('Aborted', 'AbortError'));
  };
  signal?.addEventListener('abort', onAbort, { once: true });
});

/**
 * Poll a background job until it finishes. Progress is delivered through
 * onUpdate. On failure an ApiError carrying the job is thrown.
 */
export async function waitForJob(jobId, { onUpdate = null, signal = null, interval = 550 } = {}) {
  let last = null;
  for (;;) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    let job;
    try {
      const data = await api.getJob(jobId);
      job = data.job;
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      throw error;
    }
    if (job) {
      last = job;
      if (onUpdate) onUpdate(job);
      if (job.status === 'succeeded') return job;
      if (job.status === 'failed' || job.status === 'cancelled') {
        const message = job.status === 'cancelled'
          ? 'The job was cancelled. No files were created.'
          : (job.error || 'Processing failed.');
        throw new ApiError(message, {
          code: job.status === 'cancelled' ? 'cancelled' : 'job_failed',
          job,
        });
      }
    }
    await delay(interval, signal);
  }
}

/** Start a processing job and wait for it, with optional progress hook. */
export async function runJob(start, { onUpdate = null, signal = null } = {}) {
  const data = await start();
  const job = data.job;
  if (!job) throw new ApiError('The server did not create a job.', { code: 'no_job' });
  if (onUpdate) onUpdate(job);
  return waitForJob(job.id, { onUpdate, signal });
}

export async function fetchAudioBuffer(url, audioContext) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new ApiError('Could not load the audio preview.', { code: 'audio_load_failed' });
  const data = await response.arrayBuffer();
  try {
    return await audioContext.decodeAudioData(data);
  } catch {
    throw new ApiError(
      'This audio format cannot be previewed in the browser. Download it instead.',
      { code: 'decode_failed' },
    );
  }
}

export function mediaUrl(file) { return file?.media_url || ''; }
export function downloadUrl(file) { return file?.download_url || ''; }

export function triggerDownload(file) {
  if (!file?.download_url) return;
  const anchor = document.createElement('a');
  anchor.href = file.download_url;
  anchor.download = file.name || 'audio';
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
