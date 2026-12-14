import fs from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_ARCHIVE_LIMITS } from './archive.mjs';

export class WordPressProjectClient {
  constructor({ restBaseUrl, nonce, token, fetchImpl = fetch }) {
    this.restBaseUrl = String(restBaseUrl || '').replace(/\/+$/, '');
    this.nonce = String(nonce || '');
    this.token = String(token || '');
    this.fetchImpl = fetchImpl;

    if (!this.restBaseUrl) {
      throw new Error('WordPress REST base URL is required.');
    }
  }

  async listProjects(params = {}) {
    return this.requestJson(this.url('projects', params), { method: 'GET' });
  }

  async createProject(payload) {
    return this.requestJson(this.url('projects'), {
      method: 'POST',
      body: JSON.stringify(payload || {}),
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async uploadVersion(uuid, {
    archivePath,
    manifest,
    previewPath = '',
    summary = '',
    metadata = {},
    versionNumber = null,
    expectedVersionNumber = null,
    expectedFileHash = '',
    lockSessionId = '',
    saveAsNewVersion = false,
  }) {
    const form = new FormData();
    const archiveBuffer = await fs.readFile(archivePath);
    form.set('archive', new Blob([archiveBuffer], { type: 'application/zip' }), path.basename(archivePath));
    form.set('manifest', JSON.stringify(manifest || {}));
    form.set('summary', summary);
    form.set('metadata', JSON.stringify(metadata || {}));
    if (versionNumber !== null) form.set('versionNumber', String(versionNumber));
    if (expectedVersionNumber !== null) form.set('expectedVersionNumber', String(expectedVersionNumber));
    if (expectedFileHash) form.set('expectedFileHash', String(expectedFileHash));
    if (lockSessionId) form.set('lockSessionId', String(lockSessionId));
    if (saveAsNewVersion) form.set('saveAsNewVersion', '1');

    if (previewPath) {
      const previewBuffer = await fs.readFile(previewPath).catch(() => null);
      if (previewBuffer) {
        const type = contentTypeFor(previewPath);
        form.set('preview', new Blob([previewBuffer], { type }), path.basename(previewPath));
      }
    }

    return this.requestJson(this.url(`projects/${encodeURIComponent(uuid)}/versions`), {
      method: 'POST',
      body: form,
    });
  }

  async downloadVersion(uuid, versionNumber, destination, maxBytes = PROJECT_ARCHIVE_LIMITS.archiveBytes) {
    const response = await this.request(this.url(`projects/${encodeURIComponent(uuid)}/versions/${Number(versionNumber || 0)}/download`), {
      method: 'GET',
    });
    if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel();
      throw new Error('Project archive is missing or exceeds the download size limit.');
    }
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const file = await fs.open(destination, 'wx', 0o600);
    let bytes = 0;
    let complete = false;
    try {
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw new Error('Project archive exceeds the download size limit.');
        await file.writeFile(chunk);
      }
      complete = true;
    } finally {
      await file.close();
      if (!complete) await fs.rm(destination, { force: true });
    }
    return { path: destination, bytes };
  }

  async requestJson(url, init = {}) {
    const response = await this.fetchWithHeaders(url, init);
    const text = await readResponseText(response, 8 * 1024 * 1024);
    const decoded = text ? JSON.parse(text) : {};
    if (!response.ok || decoded?.ok === false) {
      throw new WordPressProjectClientError(
        decoded?.message || `${url} returned HTTP ${response.status}`,
        {
          status: response.status,
          code: decoded?.code || '',
          body: decoded,
        },
      );
    }
    return decoded;
  }

  async request(url, init = {}) {
    const response = await this.fetchWithHeaders(url, init);
    if (!response.ok) {
      const text = await readResponseText(response, 8192).catch(() => '');
      throw new WordPressProjectClientError(text || `${url} returned HTTP ${response.status}`, {
        status: response.status,
        code: '',
        body: text,
      });
    }
    return response;
  }

  async fetchWithHeaders(url, init = {}) {
    const siteOrigin = new URL(this.restBaseUrl).origin;
    if (new URL(url).origin !== siteOrigin) throw new Error('Project requests must stay on the connected WordPress origin.');
    const headers = new Headers(init.headers || {});
    headers.set('Accept', headers.get('Accept') || 'application/json');
    if (String(init.method || 'GET').toUpperCase() === 'POST') headers.set('Origin', siteOrigin);
    if (this.nonce) headers.set('X-WP-Nonce', this.nonce);
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);

    return await this.fetchImpl(url, { ...init, headers, redirect: 'error' });
  }

  url(pathname, params = {}) {
    const url = new URL(this.restBaseUrl);
    const suffix = String(pathname).replace(/^\/+/, '');
    const route = url.searchParams.get('rest_route');
    if (route === null) url.pathname = url.pathname.replace(/\/+$/, '') + '/' + suffix;
    else url.searchParams.set('rest_route', route.replace(/\/+$/, '') + '/' + suffix);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }
}

async function readResponseText(response, maxBytes) {
  if (!response.body) return '';
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error('WordPress project response exceeded the size limit.');
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks, bytes));
}

export class WordPressProjectClientError extends Error {
  constructor(message, { status = 0, code = '', body = null } = {}) {
    super(message);
    this.name = 'WordPressProjectClientError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.webp') return 'image/webp';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'application/octet-stream';
}
