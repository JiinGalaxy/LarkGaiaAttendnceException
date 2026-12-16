// Write release files into the unpacked extension folder through the File System Access API.
// File-system helpers only use the standard FileSystemDirectoryHandle interface, and backup
// storage is injectable, so Node tests can run them with in-memory fakes.

import { UpdaterError } from './feed.mjs';

const DB_NAME = 'aeoms-updater';
const DB_VERSION = 1;
const HANDLE_STORE = 'handles';
const BACKUP_STORE = 'backups';
const HANDLE_KEY = 'extension-dir';
export const MAX_BACKUPS = 2;

// ---------------------------------------------------------------------------
// IndexedDB plumbing
// ---------------------------------------------------------------------------

let dbPromise = null;

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDb(indexedDB = globalThis.indexedDB) {
  if (!indexedDB) return Promise.reject(new UpdaterError('UNSUPPORTED', '当前环境不支持 IndexedDB。'));
  if (!dbPromise) {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(HANDLE_STORE)) db.createObjectStore(HANDLE_STORE);
      if (!db.objectStoreNames.contains(BACKUP_STORE)) {
        db.createObjectStore(BACKUP_STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    dbPromise = requestToPromise(request).catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

async function withStore(name, mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    let result;
    Promise.resolve(run(tx.objectStore(name))).then((value) => { result = value; }, reject);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务已中止'));
  });
}

/**
 * Backup store backed by IndexedDB ('aeoms-updater' / 'backups').
 * Interface shared with test fakes: add(record) → id, list() → records, get(id), delete(id).
 */
export const idbBackupStore = Object.freeze({
  add: (record) => withStore(BACKUP_STORE, 'readwrite', (store) => requestToPromise(store.add(record))),
  list: () => withStore(BACKUP_STORE, 'readonly', (store) => requestToPromise(store.getAll())),
  get: (id) => withStore(BACKUP_STORE, 'readonly', (store) => requestToPromise(store.get(id))),
  delete: (id) => withStore(BACKUP_STORE, 'readwrite', (store) => requestToPromise(store.delete(id))),
});

/**
 * In-memory backup store with the same interface (used by tests and as a fallback).
 * @returns {{ add: Function, list: Function, get: Function, delete: Function }}
 */
export function createMemoryBackupStore() {
  const records = new Map();
  let nextId = 1;
  return {
    async add(record) {
      const id = nextId++;
      records.set(id, { ...record, id });
      return id;
    },
    async list() { return [...records.values()]; },
    async get(id) { return records.get(id); },
    async delete(id) { records.delete(id); },
  };
}

// ---------------------------------------------------------------------------
// Directory handle persistence and permission
// ---------------------------------------------------------------------------

/**
 * Load the saved extension directory handle, or null.
 * @returns {Promise<FileSystemDirectoryHandle | null>}
 */
export async function getSavedDirectory() {
  try {
    const handle = await withStore(HANDLE_STORE, 'readonly', (store) => requestToPromise(store.get(HANDLE_KEY)));
    return handle ?? null;
  } catch {
    return null;
  }
}

/**
 * Ask the user to pick the extension folder (must run inside a user gesture) and save it.
 * @returns {Promise<FileSystemDirectoryHandle>}
 */
export async function chooseDirectory() {
  if (typeof globalThis.showDirectoryPicker !== 'function') {
    throw new UpdaterError('UNSUPPORTED', '当前浏览器不支持选择文件夹（需要 Edge/Chrome 86 以上版本）。');
  }
  let handle;
  try {
    handle = await globalThis.showDirectoryPicker({ id: 'aeoms-extension', mode: 'readwrite' });
  } catch (error) {
    if (error?.name === 'AbortError') throw new UpdaterError('CANCELLED', '已取消选择文件夹。');
    throw new UpdaterError('UNSUPPORTED', `无法打开文件夹：${error?.message ?? error}`, { cause: error });
  }
  await withStore(HANDLE_STORE, 'readwrite', (store) => requestToPromise(store.put(handle, HANDLE_KEY)));
  return handle;
}

/**
 * Remove the saved directory handle.
 * @returns {Promise<void>}
 */
export async function forgetDirectory() {
  await withStore(HANDLE_STORE, 'readwrite', (store) => requestToPromise(store.delete(HANDLE_KEY)));
}

/**
 * Current read/write permission state of a handle ('granted' | 'prompt' | 'denied').
 * @param {FileSystemDirectoryHandle} handle
 * @returns {Promise<string>}
 */
export async function permissionState(handle) {
  if (!handle) return 'denied';
  if (typeof handle.queryPermission !== 'function') return 'granted';
  try {
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'prompt';
  }
}

/**
 * Make sure the handle has read/write permission; optionally prompt (needs a user gesture).
 * @param {FileSystemDirectoryHandle} handle
 * @param {{ request?: boolean }} [options]
 * @returns {Promise<boolean>} true when granted
 */
export async function ensurePermission(handle, { request = false } = {}) {
  const state = await permissionState(handle);
  if (state === 'granted') return true;
  if (!request || typeof handle?.requestPermission !== 'function') return false;
  try {
    return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// File helpers (standard FileSystemDirectoryHandle API only)
// ---------------------------------------------------------------------------

function isMissing(error) {
  return error?.name === 'NotFoundError' || error?.name === 'TypeMismatchError';
}

async function resolveParent(root, path, create) {
  const segments = path.split('/');
  const fileName = segments.pop();
  let dir = root;
  for (const segment of segments) dir = await dir.getDirectoryHandle(segment, { create });
  return { dir, fileName };
}

/**
 * Read a file relative to the root handle; null when it does not exist.
 * @param {FileSystemDirectoryHandle} root
 * @param {string} path forward-slash relative path
 * @returns {Promise<Uint8Array | null>}
 */
export async function readFileBytes(root, path) {
  try {
    const { dir, fileName } = await resolveParent(root, path, false);
    const fileHandle = await dir.getFileHandle(fileName);
    const file = await fileHandle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/**
 * Write a file relative to the root handle, creating parent folders.
 * @param {FileSystemDirectoryHandle} root
 * @param {string} path
 * @param {Uint8Array} bytes
 * @returns {Promise<void>}
 */
export async function writeFileBytes(root, path, bytes) {
  const { dir, fileName } = await resolveParent(root, path, true);
  const fileHandle = await dir.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (error) {
    if (typeof writable.abort === 'function') await writable.abort().catch(() => {});
    throw error;
  }
}

function fileError(path, error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return new UpdaterError('PERMISSION', `没有写入扩展文件夹的权限（${path}），请重新授权后再试。`, { cause: error });
  }
  return new UpdaterError('WRITE_FAILED', `写入文件失败：${path}（${error?.message ?? error}）`, { cause: error });
}

/**
 * Order paths so manifest.json is written last (a half-finished install keeps the old version).
 * @param {Iterable<string>} paths
 * @returns {string[]}
 */
export function installOrder(paths) {
  const all = [...paths];
  const list = all.filter((path) => path !== 'manifest.json').sort();
  if (all.includes('manifest.json')) list.push('manifest.json');
  return list;
}

function parseJsonBytes(bytes) {
  try {
    return JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/**
 * Confirm the folder is the running unpacked extension (same manifest name and version).
 * @param {FileSystemDirectoryHandle} handle
 * @param {{ name: string, version: string }} runningManifest
 * @returns {Promise<object>} the folder's manifest
 */
export async function verifyDirectory(handle, runningManifest) {
  const hint = '所选文件夹不是当前正在运行的扩展目录。请打开 edge://extensions，在本扩展的“详细信息”中查看“加载位置”，然后重新选择该文件夹。';
  let bytes;
  try {
    bytes = await readFileBytes(handle, 'manifest.json');
  } catch (error) {
    if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
      throw new UpdaterError('PERMISSION', '没有读取扩展文件夹的权限，请重新授权。', { cause: error });
    }
    throw error;
  }
  const manifest = bytes ? parseJsonBytes(bytes) : null;
  if (!manifest) throw new UpdaterError('DIRECTORY_MISMATCH', `${hint}（文件夹中没有有效的 manifest.json）`);
  if (manifest.name !== runningManifest?.name) {
    throw new UpdaterError('DIRECTORY_MISMATCH', `${hint}（文件夹中的扩展名称不一致）`);
  }
  if (manifest.version !== runningManifest?.version) {
    throw new UpdaterError('DIRECTORY_MISMATCH',
      `${hint}（文件夹中的版本 v${manifest.version} 与正在运行的 v${runningManifest?.version} 不一致；如果刚手动改过文件，请先在扩展页点击“重新加载”。）`);
  }
  return manifest;
}

async function pruneBackups(backupStore, keep) {
  const records = await backupStore.list();
  const sorted = records.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (b.id ?? 0) - (a.id ?? 0));
  for (const record of sorted.slice(keep)) await backupStore.delete(record.id);
}

async function writeAll(handle, files, order, onProgress, phase) {
  for (let i = 0; i < order.length; i += 1) {
    const path = order[i];
    try {
      await writeFileBytes(handle, path, files.get(path));
    } catch (error) {
      throw fileError(path, error);
    }
    onProgress?.({ phase, done: i + 1, total: order.length, path });
  }
}

/**
 * Back up the files about to be overwritten, then write the new files (manifest.json last).
 * Files absent from `files` are never deleted.
 * @param {FileSystemDirectoryHandle} handle extension root folder
 * @param {Map<string, Uint8Array>} files relative path → bytes
 * @param {{ version?: string, previousVersion?: string, onProgress?: Function,
 *   backupStore?: object, keepBackups?: number }} [options]
 * @returns {Promise<{ written: number, backupId: number | null }>}
 */
export async function installFiles(handle, files, {
  version, previousVersion, onProgress, backupStore = idbBackupStore, keepBackups = MAX_BACKUPS,
} = {}) {
  const order = installOrder(files.keys());
  const backup = [];
  for (let i = 0; i < order.length; i += 1) {
    const existing = await readFileBytes(handle, order[i]);
    if (existing) backup.push([order[i], existing]);
    onProgress?.({ phase: 'backup', done: i + 1, total: order.length, path: order[i] });
  }
  let fromVersion = previousVersion;
  if (!fromVersion) {
    const manifestEntry = backup.find(([path]) => path === 'manifest.json');
    fromVersion = manifestEntry ? parseJsonBytes(manifestEntry[1])?.version ?? null : null;
  }
  let backupId = null;
  if (backup.length) {
    backupId = await backupStore.add({ version: fromVersion ?? null, targetVersion: version ?? null, createdAt: Date.now(), files: backup });
    await pruneBackups(backupStore, keepBackups);
  }
  await writeAll(handle, files, order, onProgress, 'write');
  return { written: order.length, backupId };
}

/**
 * Backup metadata, newest first (file bytes omitted).
 * @param {{ backupStore?: object }} [options]
 * @returns {Promise<Array<{ id: number, version: string|null, targetVersion: string|null,
 *   createdAt: number, fileCount: number, bytes: number }>>}
 */
export async function listBackups({ backupStore = idbBackupStore } = {}) {
  const records = await backupStore.list();
  return records
    .map((record) => ({
      id: record.id,
      version: record.version ?? null,
      targetVersion: record.targetVersion ?? null,
      createdAt: record.createdAt,
      fileCount: record.files?.length ?? 0,
      bytes: (record.files ?? []).reduce((sum, [, data]) => sum + (data?.length ?? 0), 0),
    }))
    .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}

/**
 * Write a backup's files back into the folder (manifest.json last).
 * @param {FileSystemDirectoryHandle} handle
 * @param {number} id backup id
 * @param {Function | { onProgress?: Function, backupStore?: object }} [options]
 * @returns {Promise<{ version: string|null, written: number }>}
 */
export async function restoreBackup(handle, id, options = {}) {
  const { onProgress, backupStore = idbBackupStore } = typeof options === 'function' ? { onProgress: options } : options;
  const record = await backupStore.get(id);
  if (!record) throw new UpdaterError('NO_BACKUP', '找不到该备份，可能已被清理。');
  const files = new Map(record.files);
  const order = installOrder(files.keys());
  await writeAll(handle, files, order, onProgress, 'restore');
  return { version: record.version ?? null, written: order.length };
}
