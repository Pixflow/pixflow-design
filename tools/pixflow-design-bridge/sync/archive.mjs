import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import JSZip from 'jszip';
import { isWindowsDeviceName } from './paths.mjs';

export const PROJECT_ARCHIVE_LIMITS = Object.freeze({
  archiveBytes: 128 * 1024 * 1024,
  fileBytes: 128 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
  entries: 10000,
});

const IGNORED_DIRS = new Set(['node_modules', '.git', '.od-skills']);
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db']);

export async function zipDirectory(sourceDir, zipPath, options = {}) {
  if (!existsSync(sourceDir)) {
    throw new Error(`Project folder does not exist: ${sourceDir}`);
  }

  const zip = new JSZip();
  const files = [];
  const budget = { entries: 0, bytes: 0 };
  await addDir(zip, sourceDir, '', files, budget);

  if (options.manifest) {
    const body = `${JSON.stringify(options.manifest, null, 2)}\n`;
    checkExportBudget(budget, Buffer.byteLength(body));
    zip.file('pixflow-project-manifest.json', body);
  }

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  if (buffer.length > PROJECT_ARCHIVE_LIMITS.archiveBytes) throw new Error('Project exceeds the archive size limit.');
  await fs.mkdir(path.dirname(zipPath), { recursive: true });
  await fs.writeFile(zipPath, buffer);

  return {
    path: zipPath,
    bytes: buffer.length,
    sha256: sha256(buffer),
    files,
  };
}

export async function extractZip(zipPath, destination, options = {}) {
  const limits = { ...PROJECT_ARCHIVE_LIMITS, ...options };
  if ((await fs.stat(zipPath)).size > limits.archiveBytes) throw new Error('Project archive exceeds the download size limit.');
  const data = await fs.readFile(zipPath);
  checkCentralDirectory(data, limits.entries);
  const zip = await JSZip.loadAsync(data);
  const root = path.resolve(destination);
  await fs.mkdir(path.dirname(root), { recursive: true });
  await fs.mkdir(root, { mode: 0o700 });

  const entries = Object.values(zip.files);
  let totalBytes = 0;
  if (entries.length > limits.entries) throw new Error('Project archive has too many entries.');
  for (const entry of entries) {
    const name = entry.unsafeOriginalName ?? entry.name;
    const normalized = name.replace(/\/$/u, '');
    if (!normalized || normalized.length > 4096 || normalized.split('/').some(part =>
      !part || part === '.' || part === '..' || /[\\:\x00-\x1f]|[. ]$/u.test(part) || isWindowsDeviceName(part))) {
      throw new Error('Invalid project archive entry.');
    }
    const target = path.resolve(root, normalized);
    if (!target.startsWith(root + path.sep) && target !== root) {
      throw new Error(`Unsafe zip entry: ${entry.name}`);
    }
    if (entry.dir) {
      await fs.mkdir(target, { recursive: true });
      continue;
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    let fileBytes = 0;
    const budget = new Transform({
      transform(chunk, _encoding, callback) {
        fileBytes += chunk.length;
        totalBytes += chunk.length;
        if (fileBytes > limits.fileBytes || totalBytes > limits.totalBytes) {
          callback(new Error('Project archive exceeds the extracted size limit.'));
          return;
        }
        callback(null, chunk);
      },
    });
    await pipeline(entry.nodeStream('nodebuffer'), budget, createWriteStream(target, { flags: 'wx' }));
  }

  return { path: root, entries: entries.length };
}

// JSZip eagerly builds an object for every central record. Count the actual records
// before handing it a bounded, single-volume archive, including duplicate names.
function checkCentralDirectory(data, maxEntries) {
  // Match JSZip's choice of the final end signature, even when a ZIP has a comment.
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > data.length || end + 22 + data.readUInt16LE(end + 20) !== data.length ||
      data.readUInt32LE(end + 4) !== 0) throw new Error('Invalid single-volume project archive.');
  const declared = data.readUInt16LE(end + 10);
  const size = data.readUInt32LE(end + 12);
  let offset = data.readUInt32LE(end + 16);
  if (declared > maxEntries || data.readUInt16LE(end + 8) !== declared || offset + size !== end) {
    throw new Error('Invalid or oversized project archive directory.');
  }
  let count = 0;
  while (offset < end) {
    if (++count > maxEntries || offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Invalid or oversized project archive directory.');
    }
    offset += 46 + data.readUInt16LE(offset + 28) + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
  }
  if (offset !== end || count !== declared) throw new Error('Invalid project archive directory.');
}

function checkExportBudget(budget, bytes) {
  budget.entries++;
  budget.bytes += bytes;
  if (budget.entries > PROJECT_ARCHIVE_LIMITS.entries || bytes > PROJECT_ARCHIVE_LIMITS.fileBytes ||
      budget.bytes > PROJECT_ARCHIVE_LIMITS.totalBytes) throw new Error('Project exceeds the archive entry or content size limit.');
}

async function addDir(zip, root, relativeDir, files, budget) {
  const absDir = path.join(root, relativeDir);
  const entries = await fs.readdir(absDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_FILES.has(entry.name)) continue;
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
    const relativePath = normalizeZipPath(path.join(relativeDir, entry.name));
    if (!relativePath) continue;
    const absPath = path.join(root, relativePath);
    if (entry.isDirectory()) {
      checkExportBudget(budget, 0);
      await addDir(zip, root, relativePath, files, budget);
      continue;
    }
    if (!entry.isFile()) continue;
    checkExportBudget(budget, (await fs.stat(absPath)).size);
    const data = await fs.readFile(absPath);
    zip.file(relativePath, data);
    files.push({
      path: relativePath,
      bytes: data.length,
      sha256: sha256(data),
    });
  }
}

function normalizeZipPath(value) {
  const normalized = String(value || '').replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0') || normalized.split('/').includes('..')) {
    return '';
  }
  return normalized;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}
