import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { extractZip } from './archive.mjs';
import { assertSafeProjectId, ensureSyncDirs, projectDir, recordSyncedProject, resolveSyncContext } from './paths.mjs';
import { WordPressProjectClient } from './wordpress-client.mjs';

export async function importProject(options = {}) {
  const context = resolveSyncContext(options);
  await ensureSyncDirs(context);

  const wpProjectUuid = String(options.wpProjectUuid || '').trim();
  if (!/^[a-f0-9-]{36}$/i.test(wpProjectUuid)) {
    throw new Error('A WordPress project UUID is required.');
  }

  const client = new WordPressProjectClient({
    restBaseUrl: options.restBaseUrl,
    nonce: options.nonce,
    token: options.token,
  });

  const detail = await client.requestJson(client.url(`projects/${encodeURIComponent(wpProjectUuid)}`), { method: 'GET' });
  const project = detail.project || {};
  const version = Number(options.versionNumber || project?.latestVersion?.versionNumber || 0);
  if (!Number.isSafeInteger(version) || version <= 0) throw new Error('The WordPress project does not have a downloadable version.');

  const localProjectId = assertSafeProjectId(String(options.projectId || project.slug || wpProjectUuid));
  const destination = projectDir(context, localProjectId);
  if (existsSync(destination) && options.overwrite !== true) {
    throw new Error(`Local project already exists: ${localProjectId}`);
  }

  // An exclusive sibling keeps all renames on one volume. A previous project stays
  // recoverable here even if the process is interrupted while replacing it.
  const staging = path.join(context.projectsRoot, `.pixflow-import~${localProjectId}`);
  try {
    await fs.mkdir(staging, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`An import is active or awaiting recovery in ${staging}.`);
  }
  const incoming = path.join(staging, 'incoming');
  const previous = path.join(staging, 'previous');
  let savedPrevious = false;
  let installed = false;
  let cleanup = true;
  try {
    const archive = path.join(staging, 'download.zip');
    await client.downloadVersion(wpProjectUuid, version, archive);
    await extractZip(archive, incoming);
    projectDir(context, localProjectId);
    if (existsSync(destination)) {
      if (options.overwrite !== true) throw new Error(`Local project already exists: ${localProjectId}`);
      await fs.rename(destination, previous);
      savedPrevious = true;
    }
    await fs.rename(incoming, destination);
    installed = true;
    await recordSyncedProject(context, {
      localProjectId,
      wpProjectUuid,
      title: String(project.title || localProjectId),
      latestVersion: version,
      lastSyncedHash: String(project?.latestVersion?.fileHash || ''),
      lastSyncedAt: new Date().toISOString(),
      restBaseUrl: options.restBaseUrl || '',
    });
  } catch (error) {
    try {
      if (installed) await fs.rename(destination, incoming);
      if (savedPrevious) await fs.rename(previous, destination);
    } catch (restoreError) {
      cleanup = false;
      throw new Error(`Project recovery files were preserved in ${staging}.`, { cause: restoreError });
    }
    throw error;
  } finally {
    if (cleanup) await fs.rm(staging, { recursive: true, force: true });
  }

  return {
    ok: true,
    localProjectId,
    wpProjectUuid,
    version,
    path: destination,
  };
}
