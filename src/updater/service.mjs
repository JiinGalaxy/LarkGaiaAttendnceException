// Updater service: settings, update checks and the install pipeline.
// All chrome.* / network / file-system access goes through an injectable `env`.

import { UpdaterError, REPOSITORY_PATTERN, requireHttpsUrl, requiredOrigins, resolveLatestRelease } from './feed.mjs';
import { extractRelease, sha256Hex } from './package.mjs';
import {
  ensurePermission, getSavedDirectory, chooseDirectory, idbBackupStore, installFiles,
  listBackups, permissionState, restoreBackup, verifyDirectory,
} from './installer.mjs';
import { compareVersions, isNewer } from './version.mjs';

export const SETTINGS_KEY = 'updater:settings';
export const STATE_KEY = 'updater:state';
export const RECEIPT_KEY = 'updater:receipt';
export const INTERVAL_CHOICES = Object.freeze([1, 3, 6, 12, 24]);

/** @returns {{ source: object, autoCheck: boolean, intervalHours: number, autoInstall: boolean }} */
export function defaultSettings() {
  return { source: { type: 'github', repository: '' }, autoCheck: true, intervalHours: 6, autoInstall: false };
}

/**
 * Validate and normalize an update source for storage. Empty repository/url is allowed
 * (means "not configured").
 * @param {unknown} source
 * @returns {{ type: 'github', repository: string } | { type: 'manifest', url: string }}
 */
export function normalizeSourceSetting(source) {
  if (!source || typeof source !== 'object') throw new UpdaterError('BAD_SETTINGS', '更新源设置无效。');
  if (source.type === 'github') {
    const repository = String(source.repository ?? '').trim();
    if (repository && !REPOSITORY_PATTERN.test(repository)) {
      throw new UpdaterError('BAD_SETTINGS', 'GitHub 仓库格式应为 owner/repo。');
    }
    return { type: 'github', repository };
  }
  if (source.type === 'manifest') {
    const url = String(source.url ?? '').trim();
    if (!url) return { type: 'manifest', url: '' };
    return { type: 'manifest', url: requireHttpsUrl(url, undefined, 'BAD_SETTINGS').href };
  }
  throw new UpdaterError('BAD_SETTINGS', '未知的更新源类型。');
}

function mergeSettings(current, partial = {}) {
  const next = { ...current };
  if ('source' in partial) next.source = normalizeSourceSetting(partial.source);
  if ('autoCheck' in partial) next.autoCheck = Boolean(partial.autoCheck);
  if ('autoInstall' in partial) next.autoInstall = Boolean(partial.autoInstall);
  if ('intervalHours' in partial) {
    const hours = Number(partial.intervalHours);
    if (!INTERVAL_CHOICES.includes(hours)) throw new UpdaterError('BAD_SETTINGS', '检查间隔只能是 1/3/6/12/24 小时。');
    next.intervalHours = hours;
  }
  return next;
}

/**
 * Serialize any error into `{ code, message }` for storage/UI.
 * @param {unknown} error
 * @returns {{ code: string, message: string }}
 */
export function toErrorInfo(error) {
  if (error instanceof UpdaterError) return { code: error.code, message: error.message };
  if (error?.name === 'AbortError') return { code: 'CANCELLED', message: '操作已取消。' };
  return { code: 'UNKNOWN', message: `发生未知错误：${error?.message ?? error}` };
}

function defaultEnv() {
  const chrome = globalThis.chrome;
  return {
    chrome,
    fetch: globalThis.fetch?.bind(globalThis),
    reload: () => chrome?.runtime?.reload(),
    getDirectory: getSavedDirectory,
    chooseDirectory,
    ensurePermission,
    permissionState,
    verifyDirectory,
    backupStore: idbBackupStore,
    now: () => Date.now(),
  };
}

async function readBody(response, onProgress) {
  const total = Number(response.headers?.get?.('content-length')) || 0;
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    onProgress?.({ phase: 'download', done: bytes.length, total: total || bytes.length });
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.({ phase: 'download', done: received, total });
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * Create an updater service bound to an environment (tests pass fakes).
 * @param {Partial<ReturnType<typeof defaultEnv>>} [overrides]
 */
export function createUpdaterService(overrides = {}) {
  const env = { ...defaultEnv(), ...overrides };
  if (!('reload' in overrides) && overrides.chrome) env.reload = () => overrides.chrome.runtime.reload();
  const storage = () => {
    const area = env.chrome?.storage?.local;
    if (!area) throw new UpdaterError('UNSUPPORTED', '当前环境无法访问扩展存储。');
    return area;
  };
  const runningManifest = () => env.chrome.runtime.getManifest();

  async function readKey(key) {
    const result = await storage().get(key);
    return result?.[key];
  }

  async function writeKey(key, value) {
    await storage().set({ [key]: value });
  }

  /** @returns {Promise<{ source: object, autoCheck: boolean, intervalHours: number, autoInstall: boolean }>} */
  async function getSettings() {
    const stored = await readKey(SETTINGS_KEY);
    const base = defaultSettings();
    if (!stored || typeof stored !== 'object') return base;
    try {
      return mergeSettings(base, stored);
    } catch {
      return base;
    }
  }

  /**
   * @param {object} partial
   * @returns {Promise<object>} the saved settings
   */
  async function saveSettings(partial) {
    const next = mergeSettings(await getSettings(), partial);
    await writeKey(SETTINGS_KEY, next);
    return next;
  }

  /** @returns {Promise<{ checkedAt: number|null, latest: object|null, error: object|null, installed: string, available: boolean }>} */
  async function getState() {
    const installed = runningManifest().version;
    const stored = (await readKey(STATE_KEY)) ?? {};
    const latest = stored.latest ?? null;
    return {
      checkedAt: stored.checkedAt ?? null,
      latest,
      error: stored.error ?? null,
      installed,
      available: Boolean(latest && isNewer(latest.version, installed)),
    };
  }

  /**
   * Check the configured source now and store the resulting state.
   * @param {{ fetch?: typeof fetch, signal?: AbortSignal }} [options]
   */
  async function checkNow({ fetch = env.fetch, signal } = {}) {
    const settings = await getSettings();
    const previous = await getState();
    const installed = runningManifest().version;
    let latest = previous.latest;
    let error = null;
    try {
      latest = await resolveLatestRelease(settings.source, { fetch, signal });
    } catch (caught) {
      error = toErrorInfo(caught);
      if (caught?.code === 'NOT_CONFIGURED') latest = null;
    }
    const state = {
      checkedAt: env.now(),
      latest,
      error,
      installed,
      available: Boolean(latest && isNewer(latest.version, installed)),
    };
    await writeKey(STATE_KEY, state);
    return state;
  }

  /**
   * Ensure host permissions for the update source (prompts when `request`; needs a user gesture).
   * @param {{ request?: boolean, release?: object }} [options]
   * @returns {Promise<boolean>}
   */
  async function ensureHostPermissions({ request = true, release } = {}) {
    const permissions = env.chrome?.permissions;
    const settings = await getSettings();
    const origins = requiredOrigins(settings.source, release ?? (await getState()).latest);
    if (!permissions || origins.length === 0) return true;
    if (await permissions.contains({ origins })) return true;
    if (!request) return false;
    try {
      return Boolean(await permissions.request({ origins }));
    } catch (error) {
      throw new UpdaterError('HOST_PERMISSION', `无法申请访问更新服务器的权限：${error?.message ?? error}`, { cause: error });
    }
  }

  async function requireDirectory() {
    const handle = await env.getDirectory();
    if (!handle) throw new UpdaterError('NO_DIRECTORY', '尚未绑定扩展目录，请先点击“选择扩展目录”。');
    if (!(await env.ensurePermission(handle, { request: true }))) {
      throw new UpdaterError('PERMISSION', '未获得扩展文件夹的读写权限，请点击按钮后在浏览器弹窗中选择“允许”。');
    }
    return handle;
  }

  /**
   * Bound folder status for the UI.
   * @returns {Promise<{ bound: boolean, name: string|null, permission: string }>}
   */
  async function getDirectoryStatus() {
    const handle = await env.getDirectory();
    if (!handle) return { bound: false, name: null, permission: 'none' };
    return { bound: true, name: handle.name ?? null, permission: await env.permissionState(handle) };
  }

  /**
   * Pick and verify the extension folder (call from a click). Requests host permissions first,
   * because the folder picker consumes the user gesture.
   */
  async function bindDirectory() {
    await ensureHostPermissions({ request: true }).catch(() => false);
    const handle = await env.chooseDirectory();
    await env.verifyDirectory(handle, runningManifest());
    return { bound: true, name: handle.name ?? null, permission: await env.permissionState(handle) };
  }

  /** Re-request folder permission (call from a click). */
  async function authorizeDirectory() {
    await requireDirectory();
    return getDirectoryStatus();
  }

  async function download(release, onProgress) {
    let response;
    try {
      response = await env.fetch(release.downloadUrl, { credentials: 'omit', cache: 'no-store' });
    } catch (error) {
      throw new UpdaterError('NETWORK', `下载安装包失败：${error?.message ?? error}`, { cause: error });
    }
    if (!response.ok) throw new UpdaterError('NETWORK', `下载安装包失败：HTTP ${response.status}`);
    return readBody(response, onProgress);
  }

  async function installPackage(bytes, { onProgress, expectedVersion, allowSame }) {
    const manifest = runningManifest();
    onProgress?.({ phase: 'verify' });
    const release = await extractRelease(bytes, { expectedName: manifest.name });
    if (expectedVersion && release.version !== expectedVersion) {
      throw new UpdaterError('PACKAGE_MISMATCH', `安装包版本 v${release.version} 与发布版本 v${expectedVersion} 不一致。`);
    }
    const order = compareVersions(release.version, manifest.version);
    if (order < 0 || (order === 0 && !allowSame)) {
      throw new UpdaterError('NOT_NEWER', `安装包版本 v${release.version} 不高于当前版本 v${manifest.version}。`);
    }
    const handle = await requireDirectory();
    await env.verifyDirectory(handle, manifest);
    await installFiles(handle, release.files, {
      version: release.version, previousVersion: manifest.version, onProgress, backupStore: env.backupStore,
    });
    await writeKey(RECEIPT_KEY, { from: manifest.version, to: release.version, at: env.now() });
    onProgress?.({ phase: 'reload' });
    env.reload();
    return { from: manifest.version, to: release.version };
  }

  /**
   * Download, verify and install the latest release, then reload the extension.
   * Must be called from a click handler (permission prompts need a user gesture).
   * @param {{ onProgress?: (event: object) => void }} [options]
   */
  async function installLatest({ onProgress } = {}) {
    // Host permission first: the folder permission prompt may consume the user gesture.
    if (!(await ensureHostPermissions({ request: true }))) {
      throw new UpdaterError('HOST_PERMISSION', '未获得访问更新服务器的权限，无法下载更新。');
    }
    await requireDirectory();
    onProgress?.({ phase: 'check' });
    const state = await checkNow();
    if (state.error) throw new UpdaterError(state.error.code, state.error.message);
    if (!state.available) throw new UpdaterError('UP_TO_DATE', `当前已是最新版本 v${state.installed}。`);
    const release = state.latest;
    if (!(await ensureHostPermissions({ request: true, release }))) {
      throw new UpdaterError('HOST_PERMISSION', '未获得访问下载地址的权限，无法下载更新。');
    }
    const bytes = await download(release, onProgress);
    if (release.size && bytes.length !== release.size) {
      throw new UpdaterError('CHECKSUM', `下载的文件大小（${bytes.length}）与发布信息（${release.size}）不一致。`);
    }
    if (release.sha256) {
      const actual = await sha256Hex(bytes);
      if (actual !== release.sha256) throw new UpdaterError('CHECKSUM', '安装包 SHA-256 校验失败，文件可能被篡改或下载不完整。');
    }
    return installPackage(bytes, { onProgress, expectedVersion: release.version, allowSame: false });
  }

  /**
   * Install a user-picked local ZIP (same version allowed for reinstall). Call from a click.
   * @param {Blob | { arrayBuffer: () => Promise<ArrayBuffer> }} file
   * @param {{ onProgress?: Function }} [options]
   */
  async function installFromFile(file, { onProgress } = {}) {
    if (!file || typeof file.arrayBuffer !== 'function') throw new UpdaterError('BAD_PACKAGE', '请选择一个 ZIP 安装包。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    return installPackage(bytes, { onProgress, allowSame: true });
  }

  /** @returns {Promise<Array<object>>} backup metadata, newest first */
  async function getBackups() {
    return listBackups({ backupStore: env.backupStore });
  }

  /**
   * Restore a backup into the bound folder and reload. Call from a click.
   * @param {number} id
   * @param {{ onProgress?: Function }} [options]
   */
  async function rollback(id, { onProgress } = {}) {
    const handle = await requireDirectory();
    const manifest = runningManifest();
    await env.verifyDirectory(handle, manifest);
    const result = await restoreBackup(handle, id, { onProgress, backupStore: env.backupStore });
    await writeKey(RECEIPT_KEY, { from: manifest.version, to: result.version, at: env.now(), rollback: true });
    onProgress?.({ phase: 'reload' });
    env.reload();
    return result;
  }

  /** @returns {Promise<{ from: string, to: string, at: number } | null>} receipt, then cleared */
  async function consumeReceipt() {
    const receipt = (await readKey(RECEIPT_KEY)) ?? null;
    if (receipt) await storage().remove(RECEIPT_KEY);
    return receipt;
  }

  return {
    env,
    getSettings,
    saveSettings,
    getState,
    checkNow,
    ensureHostPermissions,
    getDirectoryStatus,
    bindDirectory,
    authorizeDirectory,
    installLatest,
    installFromFile,
    getBackups,
    rollback,
    consumeReceipt,
  };
}

let defaultService = null;
const service = () => (defaultService ??= createUpdaterService());

/** @returns {Promise<object>} */
export const getSettings = () => service().getSettings();
/** @param {object} partial */
export const saveSettings = (partial) => service().saveSettings(partial);
/** @returns {Promise<object>} */
export const getState = () => service().getState();
/** @param {{ fetch?: typeof fetch, signal?: AbortSignal }} [options] */
export const checkNow = (options) => service().checkNow(options);
/** @param {{ request?: boolean, release?: object }} [options] */
export const ensureHostPermissions = (options) => service().ensureHostPermissions(options);
/** @returns {Promise<{ bound: boolean, name: string|null, permission: string }>} */
export const getDirectoryStatus = () => service().getDirectoryStatus();
/** Call from a click handler. */
export const bindDirectory = () => service().bindDirectory();
/** Call from a click handler. */
export const authorizeDirectory = () => service().authorizeDirectory();
/** Lazily created service bound to the real browser environment. */
export const getDefaultService = () => service();
/** @param {{ onProgress?: Function }} [options] */
export const installLatest = (options) => service().installLatest(options);
/** @param {Blob} file @param {{ onProgress?: Function }} [options] */
export const installFromFile = (file, options) => service().installFromFile(file, options);
/** @returns {Promise<Array<object>>} */
export const getBackups = () => service().getBackups();
/** @param {number} id @param {{ onProgress?: Function }} [options] */
export const rollback = (id, options) => service().rollback(id, options);
/** @returns {Promise<object|null>} */
export const consumeReceipt = () => service().consumeReceipt();
