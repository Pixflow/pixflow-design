import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Only the native host can record a new installation. Browsers restore an exact saved address. */
export async function allowInstallation(namespace: string, key: string, address: string, approve: boolean): Promise<boolean> {
  const normalized = new URL(address).href;
  if (createHash('sha256').update(normalized.replace(/\/+$/, '')).digest('hex') !== key) return false;
  const directory = join(namespace, 'approved-wordpress-sites');
  const file = join(directory, key);
  if (await readFile(file, 'utf8').catch(() => '') === normalized) return true;
  if (!approve) return false;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(file, normalized, { mode: 0o600 });
  return true;
}
