// Resolve the latest release from a GitHub repository or a custom JSON manifest.

import { normalizeVersion } from './version.mjs';

/** Error type used across the updater; `code` is stable, `message` is Chinese. */
export class UpdaterError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'UpdaterError';
    this.code = code;
  }

  /** @returns {{ code: string, message: string }} */
  toJSON() {
    return { code: this.code, message: this.message };
  }
}

export const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA256_DIGEST = /^sha256:([0-9a-f]{64})$/i;
const SHA256_IN_BODY = /sha256[:：\s]+([0-9a-f]{64})/i;

export const GITHUB_ORIGINS = Object.freeze([
  'https://api.github.com/*',
  'https://github.com/*',
  'https://objects.githubusercontent.com/*',
  'https://release-assets.githubusercontent.com/*',
]);

/**
 * Parse an https URL; throws UpdaterError otherwise.
 * @param {string} value
 * @param {string} [base]
 * @param {string} [code]
 * @returns {URL}
 */
export function requireHttpsUrl(value, base, code = 'BAD_FEED') {
  let url;
  try {
    url = new URL(String(value ?? ''), base);
  } catch {
    throw new UpdaterError(code, `地址无效：${value}`);
  }
  if (url.protocol !== 'https:') throw new UpdaterError(code, `仅支持 https 地址：${url.href}`);
  return url;
}

/**
 * Validate an update source and return a normalized copy.
 * @param {unknown} source
 * @returns {{ type: 'github', repository: string } | { type: 'manifest', url: string }}
 */
export function validateSource(source) {
  if (!source || typeof source !== 'object') throw new UpdaterError('NOT_CONFIGURED', '尚未配置更新源。');
  if (source.type === 'github') {
    const repository = String(source.repository ?? '').trim();
    if (!repository) throw new UpdaterError('NOT_CONFIGURED', '尚未配置 GitHub 仓库（格式 owner/repo）。');
    if (!REPOSITORY_PATTERN.test(repository)) {
      throw new UpdaterError('NOT_CONFIGURED', `GitHub 仓库格式不正确：${repository}（应为 owner/repo）。`);
    }
    return { type: 'github', repository };
  }
  if (source.type === 'manifest') {
    const raw = String(source.url ?? '').trim();
    if (!raw) throw new UpdaterError('NOT_CONFIGURED', '尚未配置更新清单 URL。');
    return { type: 'manifest', url: requireHttpsUrl(raw, undefined, 'NOT_CONFIGURED').href };
  }
  throw new UpdaterError('NOT_CONFIGURED', '未知的更新源类型。');
}

async function fetchJson(url, { fetch, signal, headers }) {
  if (typeof fetch !== 'function') throw new UpdaterError('NETWORK', '当前环境不支持网络请求。');
  let response;
  try {
    response = await fetch(url, { headers, credentials: 'omit', cache: 'no-store', signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new UpdaterError('NETWORK', `无法连接更新服务器：${error?.message ?? error}`, { cause: error });
  }
  return response;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch (error) {
    throw new UpdaterError('BAD_FEED', '更新信息不是有效的 JSON。', { cause: error });
  }
}

/**
 * Pick the release ZIP asset: first `.zip` whose name does not contain "updater".
 * @param {Array<{ name?: string }>} assets
 */
export function pickZipAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return assets.find((asset) => {
    const name = String(asset?.name ?? '').toLowerCase();
    return name.endsWith('.zip') && !name.includes('updater');
  }) ?? null;
}

/**
 * Find the sha256 for a GitHub asset: `digest` field first, then release body.
 * @param {{ digest?: string }} asset
 * @param {string} body
 * @returns {string | null}
 */
export function findSha256(asset, body) {
  const digest = SHA256_DIGEST.exec(String(asset?.digest ?? '').trim());
  if (digest) return digest[1].toLowerCase();
  const inBody = SHA256_IN_BODY.exec(String(body ?? ''));
  return inBody ? inBody[1].toLowerCase() : null;
}

async function resolveGithub(repository, options) {
  const url = `https://api.github.com/repos/${repository}/releases/latest`;
  const response = await fetchJson(url, { ...options, headers: { Accept: 'application/vnd.github+json' } });
  if (response.status === 404) throw new UpdaterError('NO_RELEASE', `仓库 ${repository} 还没有发布正式版本（或仓库不存在/不公开）。`);
  if (!response.ok) throw new UpdaterError('NETWORK', `GitHub 返回错误：HTTP ${response.status}`);
  const release = await readJson(response);
  const version = normalizeVersion(String(release?.tag_name ?? ''));
  if (!version) throw new UpdaterError('BAD_FEED', `发布标签不是有效的版本号：${release?.tag_name ?? '(空)'}`);
  const asset = pickZipAsset(release.assets);
  if (!asset) throw new UpdaterError('NO_ASSET', `版本 v${version} 没有附带扩展 ZIP 安装包。`);
  const downloadUrl = requireHttpsUrl(asset.browser_download_url).href;
  const notes = release.body ?? '';
  return {
    version,
    name: release.name ?? `v${version}`,
    notes,
    publishedAt: release.published_at ?? null,
    htmlUrl: release.html_url ?? null,
    downloadUrl,
    sha256: findSha256(asset, notes),
    size: Number.isFinite(asset.size) ? asset.size : null,
  };
}

async function resolveManifest(manifestUrl, options) {
  const response = await fetchJson(manifestUrl, { ...options, headers: { Accept: 'application/json' } });
  if (response.status === 404) throw new UpdaterError('NO_RELEASE', '更新清单不存在（HTTP 404）。');
  if (!response.ok) throw new UpdaterError('NETWORK', `更新清单请求失败：HTTP ${response.status}`);
  const data = await readJson(response);
  if (!data || typeof data !== 'object') throw new UpdaterError('BAD_FEED', '更新清单格式不正确。');
  const version = normalizeVersion(String(data.version ?? ''));
  if (!version) throw new UpdaterError('BAD_FEED', `更新清单中的版本号无效：${data.version ?? '(空)'}`);
  const rawUrl = data.url ?? data.downloadUrl;
  if (!rawUrl) throw new UpdaterError('NO_ASSET', '更新清单没有提供下载地址。');
  const downloadUrl = requireHttpsUrl(rawUrl, manifestUrl).href;
  let sha256 = null;
  if (data.sha256 != null && data.sha256 !== '') {
    const text = String(data.sha256).trim().toLowerCase().replace(/^sha256:/, '');
    if (!/^[0-9a-f]{64}$/.test(text)) throw new UpdaterError('BAD_FEED', '更新清单中的 sha256 格式不正确。');
    sha256 = text;
  }
  return {
    version,
    name: data.name ?? `v${version}`,
    notes: typeof data.notes === 'string' ? data.notes : '',
    publishedAt: data.publishedAt ?? null,
    htmlUrl: data.htmlUrl ?? null,
    downloadUrl,
    sha256,
    size: Number.isFinite(data.size) ? data.size : null,
  };
}

/**
 * Resolve the latest release for an update source.
 * @param {{ type: 'github', repository: string } | { type: 'manifest', url: string }} source
 * @param {{ fetch?: typeof fetch, signal?: AbortSignal }} [options]
 * @returns {Promise<{ version: string, name: string, notes: string, publishedAt: string|null,
 *   htmlUrl: string|null, downloadUrl: string, sha256: string|null, size: number|null }>}
 */
export async function resolveLatestRelease(source, { fetch = globalThis.fetch, signal } = {}) {
  const normalized = validateSource(source);
  const options = { fetch, signal };
  return normalized.type === 'github'
    ? resolveGithub(normalized.repository, options)
    : resolveManifest(normalized.url, options);
}

/**
 * Host permission patterns needed to check for and download updates.
 * @param {object} source
 * @param {{ downloadUrl?: string }} [release] known release, adds its download origin
 * @returns {string[]}
 */
export function requiredOrigins(source, release) {
  let normalized;
  try {
    normalized = validateSource(source);
  } catch {
    return [];
  }
  const origins = normalized.type === 'github' ? [...GITHUB_ORIGINS] : [`${new URL(normalized.url).origin}/*`];
  if (release?.downloadUrl) {
    try {
      const url = new URL(release.downloadUrl);
      if (url.protocol === 'https:') origins.push(`${url.origin}/*`);
    } catch { /* ignore invalid */ }
  }
  return [...new Set(origins)];
}
