// Turn a release ZIP into a validated set of extension files.

import { UpdaterError } from './feed.mjs';
import { normalizeVersion } from './version.mjs';
import { readZip } from './zip.mjs';

export const MAX_FILES = 2000;
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/**
 * Hex-encoded SHA-256 of a byte array.
 * @param {Uint8Array | ArrayBuffer} bytes
 * @returns {Promise<string>}
 */
export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Check a relative path from the archive; returns a reason string when unsafe, else null.
 * @param {string} path
 * @returns {string | null}
 */
export function unsafePathReason(path) {
  if (typeof path !== 'string' || !path) return '路径为空';
  if (path.includes('\\')) return '包含反斜杠';
  if (path.startsWith('/')) return '是绝对路径';
  if (/^[A-Za-z]:/.test(path)) return '包含盘符';
  if (/[\u0000-\u001f]/.test(path)) return '包含控制字符';
  const segments = path.split('/');
  if (segments.some((segment) => segment === '')) return '包含空的路径段';
  if (segments.some((segment) => segment === '..' || segment === '.')) return '包含 . 或 .. 路径段';
  if (segments[0].startsWith('_') && segments[0] !== '_locales') return '根目录下以 _ 开头的名称为浏览器保留';
  return null;
}

/**
 * Strip a single shared top-level folder when manifest.json lives inside it.
 * @param {string[]} names
 * @returns {string} prefix to strip ('' when none)
 */
export function detectRootPrefix(names) {
  if (names.includes('manifest.json')) return '';
  const tops = new Set(names.map((name) => (name.includes('/') ? name.slice(0, name.indexOf('/') + 1) : '')));
  if (tops.size !== 1) return '';
  const [prefix] = tops;
  return prefix && names.includes(`${prefix}manifest.json`) ? prefix : '';
}

function packageError(message) {
  return new UpdaterError('BAD_PACKAGE', message);
}

function parseManifest(bytes, expectedName) {
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''));
  } catch {
    throw packageError('安装包中的 manifest.json 无法解析。');
  }
  if (!manifest || typeof manifest !== 'object') throw packageError('安装包中的 manifest.json 格式不正确。');
  if (manifest.manifest_version !== 3) throw packageError('安装包不是 Manifest V3 扩展。');
  const version = normalizeVersion(String(manifest.version ?? ''));
  if (!version || version !== String(manifest.version)) {
    throw packageError(`安装包中的版本号无效：${manifest.version ?? '(空)'}`);
  }
  if (expectedName != null && manifest.name !== expectedName) {
    throw new UpdaterError('PACKAGE_MISMATCH', `安装包属于其他扩展（${manifest.name ?? '未知'}），与当前扩展不一致，已拒绝安装。`);
  }
  return { manifest, version };
}

/**
 * Extract and validate a release ZIP.
 * @param {Uint8Array} zipBytes
 * @param {{ expectedName?: string }} [options] require manifest `name` to equal this
 * @returns {Promise<{ manifest: object, version: string, files: Map<string, Uint8Array> }>}
 */
export async function extractRelease(zipBytes, { expectedName } = {}) {
  const entries = readZip(zipBytes);
  if (entries.length === 0) throw packageError('安装包是空的。');
  if (entries.length > MAX_FILES) throw packageError(`安装包文件过多（${entries.length} 个，上限 ${MAX_FILES}）。`);
  const prefix = detectRootPrefix(entries.map((entry) => entry.name));
  let declared = 0;
  const planned = [];
  for (const entry of entries) {
    const path = entry.name.slice(prefix.length);
    const reason = unsafePathReason(path);
    if (reason) throw packageError(`安装包包含不安全的路径「${entry.name}」：${reason}。`);
    declared += entry.size;
    if (declared > MAX_TOTAL_BYTES) throw packageError('安装包解压后超过 50 MB，已拒绝。');
    planned.push([path, entry]);
  }
  const files = new Map();
  for (const [path, entry] of planned) {
    if (files.has(path)) throw packageError(`安装包包含重复文件：${path}`);
    files.set(path, await entry.read());
  }
  const manifestBytes = files.get('manifest.json');
  if (!manifestBytes) throw packageError('安装包根目录缺少 manifest.json。');
  const { manifest, version } = parseManifest(manifestBytes, expectedName);
  return { manifest, version, files };
}
