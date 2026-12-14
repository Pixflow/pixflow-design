import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { extractZip } from '../sync/archive.mjs';
import { projectDir, projectPreviewPath, readSyncState, recordSyncedProject } from '../sync/paths.mjs';
import { importProject } from '../sync/project-import.mjs';
import { WordPressProjectClient } from '../sync/wordpress-client.mjs';

const roots: string[] = [];
async function tempRoot() {
  const root = await mkdtemp(path.join(tmpdir(), 'pixflow-sync-test-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it('accepts a named project directory and rejects ambiguous filesystem identities', async () => {
  const projectsRoot = await tempRoot();
  expect(projectDir({ projectsRoot }, 'my-project.v2')).toBe(path.join(projectsRoot, 'my-project.v2'));
  for (const id of ['.', '..', '...', 'report.', 'CON', 'nul.txt']) {
    expect(() => projectDir({ projectsRoot }, id)).toThrow();
  }
  const other = await tempRoot();
  await symlink(other, path.join(projectsRoot, 'alias'), 'junction');
  expect(() => projectDir({ projectsRoot }, 'alias')).toThrow();
});

it('only accepts project-owned regular preview files', async () => {
  const root = await tempRoot();
  const project = path.join(root, 'sample');
  await mkdir(project);
  await writeFile(path.join(project, 'preview.png'), 'preview');
  expect(await projectPreviewPath(project, 'preview.png')).toBe(await realpath(path.join(project, 'preview.png')));
  await writeFile(path.join(root, 'unrelated.txt'), 'unrelated');
  await expect(projectPreviewPath(project, path.join(root, 'unrelated.txt'))).rejects.toThrow();
});

it('enforces archive limits on small synthetic files and accepts a normal nested project', async () => {
  const root = await tempRoot();
  const zip = new JSZip();
  zip.file('assets/title.txt', 'hello');
  zip.file('about.txt', 'world');
  const archive = path.join(root, 'input.zip');
  await writeFile(archive, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  const extract = (label: string, limits: Record<string, number>) => extractZip(archive, path.join(root, label), limits);
  await expect(extract('few', { entries: 1 })).rejects.toThrow();
  await expect(extract('per-file', { fileBytes: 3 })).rejects.toThrow();
  await expect(extract('total', { totalBytes: 7 })).rejects.toThrow();
  await expect(extract('normal', {})).resolves.toMatchObject({ entries: 3 });
  expect(await readFile(path.join(root, 'normal/assets/title.txt'), 'utf8')).toBe('hello');
});

it('streams downloads within the configured limit even without a content-length header', async () => {
  const root = await tempRoot();
  const client = new WordPressProjectClient({ restBaseUrl: 'https://wp.example/?rest_route=/pixflow-design/v1', fetchImpl: async () => new Response('document') });
  expect(new URL(client.url('projects', { limit: 2 })).searchParams.get('rest_route')).toBe('/pixflow-design/v1/projects');
  await expect(client.downloadVersion('sample', 1, path.join(root, 'small.zip'), 2)).rejects.toThrow();
  await expect(client.downloadVersion('sample', 1, path.join(root, 'ok.zip'), 16)).resolves.toMatchObject({ bytes: 8 });
});

it('preserves the previous project when staging fails and replaces it after a complete download', async () => {
  const root = await tempRoot();
  const project = path.join(root, 'od/projects/example');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, 'content.txt'), 'original');
  const opts = { wpProjectUuid: '12345678-1234-1234-1234-123456789abc', projectId: 'example', dataDir: root, odDataDir: path.join(root,'od'), syncRoot: path.join(root,'sync'), restBaseUrl: 'https://wp.example/wp-json/pixflow-design/v1', overwrite: true };
  let content = Buffer.from('invalid');
  vi.stubGlobal('fetch', async (url: string | URL) => String(url).includes('/download')
    ? new Response(new Uint8Array(content))
    : Response.json({ project: { slug: 'example', latestVersion: { versionNumber: 1 } } }));
  await expect(importProject(opts)).rejects.toThrow();
  expect(await readFile(path.join(project, 'content.txt'), 'utf8')).toBe('original');
  const zip = new JSZip();
  zip.file('content.txt', 'updated');
  content = await zip.generateAsync({ type: 'nodebuffer' });
  const stateFile = path.join(root, 'sync/projects.json');
  await writeFile(stateFile, 'invalid state');
  await expect(importProject(opts)).rejects.toThrow();
  expect(await readFile(path.join(project, 'content.txt'), 'utf8')).toBe('original');
  expect(await readFile(stateFile, 'utf8')).toBe('invalid state');
  await rm(stateFile);
  await expect(importProject(opts)).resolves.toMatchObject({ ok: true });
  expect(await readFile(path.join(project, 'content.txt'), 'utf8')).toBe('updated');
});

it('retains distinct project records during overlapping state updates', async () => {
  const context = { statePath: path.join(await tempRoot(), 'projects.json') };
  await Promise.all(['one', 'two'].map(localProjectId => recordSyncedProject(context, { localProjectId })));
  expect(Object.keys((await readSyncState(context)).projects).sort()).toEqual(['one', 'two']);
});
