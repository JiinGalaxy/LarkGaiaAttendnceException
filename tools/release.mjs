#!/usr/bin/env node
// Build a release ZIP of the runtime extension files plus dist/version.json.
// Usage: node tools/release.mjs [--out dist] [--notes "..."]

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const ROOT_FILE_PATTERN = /^(manifest\.json|[^/]+\.(mjs|html|css))$/;
const INCLUDED_DIRS = ['icons', 'assets', 'src', 'app', '_locales'];
const EXCLUDED_DIRS = new Set(['tests', 'tools', 'docs', 'dist', '.git', 'releases', 'node_modules']);
const EXCLUDED_FILE_PATTERN = /\.(md|py)$/i;
// Fixed timestamp (2020-01-01 00:00) so identical inputs produce identical ZIPs.
const DOS_TIME = 0;
const DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1;

let crcTable = null;

/**
 * CRC-32 (IEEE) of a buffer.
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Is a forward-slash relative path part of the runtime extension?
 * @param {string} relative
 * @returns {boolean}
 */
export function isRuntimeFile(relative) {
  const segments = relative.split('/');
  if (segments.some((segment) => EXCLUDED_DIRS.has(segment))) return false;
  if (EXCLUDED_FILE_PATTERN.test(relative)) return false;
  if (segments.length === 1) return ROOT_FILE_PATTERN.test(relative);
  return INCLUDED_DIRS.includes(segments[0]);
}

async function walk(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      if (!prefix && !INCLUDED_DIRS.includes(entry.name)) continue;
      files.push(...await walk(path.join(dir, entry.name), relative));
    } else if (entry.isFile() && isRuntimeFile(relative)) {
      files.push(relative);
    }
  }
  return files;
}

/**
 * List runtime extension files under `root` (sorted, forward slashes).
 * @param {string} root
 * @returns {Promise<string[]>}
 */
export async function collectReleaseFiles(root) {
  return (await walk(root)).sort();
}

/**
 * Build a ZIP archive (deflate) from in-memory entries, all at the archive root.
 * @param {Array<{ name: string, data: Uint8Array }>} entries
 * @returns {Buffer}
 */
export function createZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : Buffer.from(data);
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/**
 * Zip the runtime files of an extension folder.
 * @param {string} root extension folder
 * @returns {Promise<{ zip: Buffer, files: string[] }>}
 */
export async function zipExtension(root) {
  const files = await collectReleaseFiles(root);
  if (!files.includes('manifest.json')) throw new Error(`${root} 中没有 manifest.json`);
  const entries = [];
  for (const name of files) entries.push({ name, data: await readFile(path.join(root, ...name.split('/'))) });
  return { zip: createZip(entries), files };
}

/**
 * Build dist/AEOMS-v<version>.zip and dist/version.json.
 * @param {{ root?: string, out?: string, notes?: string, now?: Date }} [options]
 * @returns {Promise<{ zipPath: string, versionPath: string, sha256: string, version: string, files: string[] }>}
 */
export async function buildRelease({ root = process.cwd(), out = 'dist', notes = '', now = new Date() } = {}) {
  const manifest = JSON.parse((await readFile(path.join(root, 'manifest.json'), 'utf8')).replace(/^\uFEFF/, ''));
  const { version } = manifest;
  const { zip, files } = await zipExtension(root);
  const outDir = path.resolve(root, out);
  await mkdir(outDir, { recursive: true });
  const zipName = `AEOMS-v${version}.zip`;
  const zipPath = path.join(outDir, zipName);
  await writeFile(zipPath, zip);
  const sha256 = createHash('sha256').update(zip).digest('hex');
  const info = {
    version,
    version_name: manifest.version_name ?? version,
    url: zipName,
    sha256,
    notes,
    publishedAt: now.toISOString(),
  };
  const versionPath = path.join(outDir, 'version.json');
  await writeFile(versionPath, `${JSON.stringify(info, null, 2)}\n`);
  return { zipPath, versionPath, sha256, version, files };
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') options.out = argv[++i];
    else if (arg === '--notes') options.notes = argv[++i] ?? '';
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('用法：node tools/release.mjs [--out dist] [--notes "更新说明"]');
    return;
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = await buildRelease({ root, out: options.out ?? 'dist', notes: options.notes ?? '' });
  console.log(`已生成 ${result.zipPath}（${result.files.length} 个文件）`);
  console.log(`已生成 ${result.versionPath}`);
  console.log('请将下面一行粘贴到 GitHub Release 说明中：');
  console.log(`sha256: ${result.sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message ?? error);
    process.exitCode = 1;
  });
}
