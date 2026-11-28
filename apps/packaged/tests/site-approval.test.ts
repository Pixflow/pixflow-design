import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { allowInstallation } from '../src/site-approval.js';

it('requires one extension decision and restores that installation after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pixflow-installation-'));
  const site = 'https://shop.example.test';
  const key = createHash('sha256').update(site).digest('hex');
  try {
    expect(await allowInstallation(directory, key, site, false)).toBe(false);
    expect(await allowInstallation(directory, key, site, true)).toBe(true);
    expect(await allowInstallation(directory, key, site, false)).toBe(true);
    expect(await allowInstallation(directory, key, site + '/other', false)).toBe(false);
    await rm(join(directory, 'approved-wordpress-sites', key));
    expect(await allowInstallation(directory, key, site, false)).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
