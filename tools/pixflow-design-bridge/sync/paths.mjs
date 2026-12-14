import fs from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveSiteContext } from '../site-context.mjs';

export function defaultInstallRoot() {
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || os.homedir(), 'Pixflow Design Bridge');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Pixflow Design Bridge');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'pixflow-design-bridge');
}

export function resolveSyncContext(options = {}) {
  const installRoot = path.resolve(String(options.installRoot || process.env.PIXFLOW_DESIGN_BRIDGE_INSTALL_ROOT || defaultInstallRoot()));
  const dataDir = path.resolve(String(options.dataDir || process.env.PIXFLOW_DESIGN_BRIDGE_DATA_DIR || path.join(installRoot, 'data')));
  // Pixflow-owned: sync state and local projects are site-scoped when the
  // bridge is running for a specific WordPress installation.
  const siteContext = resolveSiteContext({
    dataDir,
    flags: {
      'site-key': options.siteKey,
      'site-data-dir': options.siteDataDir,
      'site-origin': options.siteOrigin,
      'site-url': options.siteUrl,
      'site-label': options.siteLabel,
    },
  });
  const odDataDir = path.resolve(String(options.odDataDir || process.env.PIXFLOW_DESIGN_OD_DATA_DIR || siteContext?.odDataDir || path.join(dataDir, 'od')));
  const projectsRoot = path.join(odDataDir, 'projects');
  const syncRoot = path.resolve(String(options.syncRoot || process.env.PIXFLOW_DESIGN_SYNC_ROOT || siteContext?.syncRoot || path.join(dataDir, 'sync')));

  return {
    installRoot,
    dataDir,
    odDataDir,
    site: siteContext,
    projectsRoot,
    syncRoot,
    queueRoot: path.join(syncRoot, 'queue'),
    cacheRoot: path.join(syncRoot, 'cache'),
    statePath: path.join(syncRoot, 'projects.json'),
  };
}

export function assertSafeProjectId(projectId) {
  const value = String(projectId || '').trim();
  if (!/^[a-zA-Z0-9._-]{1,160}$/.test(value) || value.endsWith('.') || isWindowsDeviceName(value)) {
    throw new Error('Invalid Pixflow project id.');
  }
  return value;
}

export function projectDir(context, projectId) {
  const target = path.join(context.projectsRoot, assertSafeProjectId(projectId));
  for (const dir of [context.projectsRoot, target]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error('Project path must be a regular directory.');
  }
  return target;
}

export function isWindowsDeviceName(name) {
  return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name);
}

export async function projectPreviewPath(projectPath, previewPath) {
  if (!previewPath) return '';
  const root = await fs.realpath(projectPath);
  const fromCwd = path.resolve(previewPath);
  const candidate = isChildPath(root, fromCwd) ? fromCwd : path.resolve(root, previewPath);
  const actual = await fs.realpath(candidate);
  if (!isChildPath(root, actual) || !(await fs.stat(actual)).isFile()) {
    throw new Error('The preview must be a file inside the selected project.');
  }
  return actual;
}

function isChildPath(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export async function ensureSyncDirs(context) {
  await fs.mkdir(context.projectsRoot, { recursive: true });
  await fs.mkdir(context.queueRoot, { recursive: true });
  await fs.mkdir(context.cacheRoot, { recursive: true });
}

export async function readSyncState(context) {
  try {
    const decoded = JSON.parse(await fs.readFile(context.statePath, 'utf8'));
    return decoded && typeof decoded === 'object' && !Array.isArray(decoded)
      ? decoded
      : { schema: 1, projects: {} };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { schema: 1, projects: {} };
  }
}

export async function writeSyncState(context, state) {
  await fs.mkdir(path.dirname(context.statePath), { recursive: true });
  const temporary = context.statePath + '.' + randomUUID() + '.tmp';
  const json = JSON.stringify({
    schema: 1,
    projects: state.projects && typeof state.projects === 'object' ? state.projects : {},
    updatedAt: new Date().toISOString(),
  }, null, 2);
  try {
    await fs.writeFile(temporary, json + '\n', { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, context.statePath);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** Serialize the short state update shared by the CLI and daemon after remote I/O. */
export async function recordSyncedProject(context, project) {
  const lock = context.statePath + '.lock';
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      await fs.mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST' || Date.now() >= deadline) throw error;
      await delay(25);
    }
  }
  try {
    const state = await readSyncState(context);
    state.projects = { ...state.projects, [project.localProjectId]: project };
    await writeSyncState(context, state);
  } finally {
    await fs.rmdir(lock);
  }
}
