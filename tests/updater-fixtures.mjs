// Shared fakes for updater tests: ZIP writer, in-memory directory handle, fake chrome.

import zlib from 'node:zlib';
import { crc32 } from '../src/updater/zip.mjs';

const encoder = new TextEncoder();
export const bytes = (value) => (typeof value === 'string' ? encoder.encode(value) : new Uint8Array(value));
export const text = (data) => new TextDecoder().decode(data);

/**
 * Build a ZIP. entries: [{ name, data, method?: 0|8, crc?: number, flags?: number }]
 * Names ending with "/" become directory entries.
 */
export function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(bytes(entry.data ?? ''));
    const method = entry.method ?? 8;
    const body = method === 8 ? zlib.deflateRawSync(data) : data;
    const crc = entry.crc ?? crc32(data);
    const flags = (entry.flags ?? 0) | 0x0800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

export const EXT_NAME = 'AEOMS 测试扩展';

export function manifestJson(version, extra = {}) {
  return JSON.stringify({ manifest_version: 3, name: EXT_NAME, version, ...extra });
}

function domError(name) {
  const error = new Error(name);
  error.name = name;
  return error;
}

class FakeFileHandle {
  constructor(name, data, log, path) {
    this.kind = 'file';
    this.name = name;
    this.data = data;
    this.log = log;
    this.path = path;
  }

  async getFile() {
    const data = this.data;
    return { name: this.name, size: data.length, arrayBuffer: async () => data.slice().buffer };
  }

  async createWritable() {
    const chunks = [];
    return {
      write: async (chunk) => { chunks.push(bytes(chunk)); },
      close: async () => {
        if (this.log.failOn === this.path) throw domError('NotAllowedError');
        this.data = new Uint8Array(Buffer.concat(chunks));
        this.log.writes.push(this.path);
      },
      abort: async () => {},
    };
  }
}

/** In-memory FileSystemDirectoryHandle. */
export class FakeDirectoryHandle {
  constructor(name = 'ext', log = { writes: [], failOn: null }, path = '') {
    this.kind = 'directory';
    this.name = name;
    this.children = new Map();
    this.log = log;
    this.path = path;
    this.permission = 'granted';
    this.permissionRequests = 0;
  }

  async getDirectoryHandle(name, { create = false } = {}) {
    const existing = this.children.get(name);
    if (existing) {
      if (existing.kind !== 'directory') throw domError('TypeMismatchError');
      return existing;
    }
    if (!create) throw domError('NotFoundError');
    const dir = new FakeDirectoryHandle(name, this.log, this.path ? `${this.path}/${name}` : name);
    this.children.set(name, dir);
    return dir;
  }

  async getFileHandle(name, { create = false } = {}) {
    const existing = this.children.get(name);
    if (existing) {
      if (existing.kind !== 'file') throw domError('TypeMismatchError');
      return existing;
    }
    if (!create) throw domError('NotFoundError');
    const file = new FakeFileHandle(name, new Uint8Array(), this.log, this.path ? `${this.path}/${name}` : name);
    this.children.set(name, file);
    return file;
  }

  async queryPermission() { return this.permission; }

  async requestPermission() {
    this.permissionRequests += 1;
    if (this.grantOnRequest !== false) this.permission = 'granted';
    return this.permission;
  }

  /** Seed a file directly (not logged). */
  seed(path, data) {
    const segments = path.split('/');
    const fileName = segments.pop();
    let dir = this;
    for (const segment of segments) {
      if (!dir.children.has(segment)) {
        dir.children.set(segment, new FakeDirectoryHandle(segment, this.log, dir.path ? `${dir.path}/${segment}` : segment));
      }
      dir = dir.children.get(segment);
    }
    dir.children.set(fileName, new FakeFileHandle(fileName, bytes(data), this.log, path));
    return this;
  }

  /** Read a file synchronously as text, or undefined. */
  readText(path) {
    let node = this;
    for (const segment of path.split('/')) {
      node = node?.children?.get(segment);
    }
    return node?.kind === 'file' ? text(node.data) : undefined;
  }
}

function createEvent() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    hasListeners: () => listeners.size > 0,
    emit: (...args) => [...listeners].map((fn) => fn(...args)),
  };
}

/** Fake chrome namespace for storage/permissions/runtime/action/alarms. */
export function createFakeChrome({ manifest = { manifest_version: 3, name: EXT_NAME, version: '1.0.0' }, granted = false, grantOnRequest = true, alarms = true } = {}) {
  const data = new Map();
  const onChanged = createEvent();
  const grantedOrigins = new Set();
  const chrome = {
    calls: { reload: 0, permissionRequests: [], badge: [], title: [], color: [], alarms: [] },
    storage: {
      onChanged,
      local: {
        async get(key) {
          if (key == null) return Object.fromEntries(data);
          const keys = Array.isArray(key) ? key : [key];
          return Object.fromEntries(keys.filter((k) => data.has(k)).map((k) => [k, structuredClone(data.get(k))]));
        },
        async set(items) {
          const changes = {};
          for (const [key, value] of Object.entries(items)) {
            changes[key] = { oldValue: data.get(key), newValue: structuredClone(value) };
            data.set(key, structuredClone(value));
          }
          onChanged.emit(changes, 'local');
        },
        async remove(key) {
          const keys = Array.isArray(key) ? key : [key];
          const changes = {};
          for (const k of keys) {
            changes[k] = { oldValue: data.get(k) };
            data.delete(k);
          }
          onChanged.emit(changes, 'local');
        },
      },
    },
    permissions: {
      async contains({ origins }) { return granted || origins.every((origin) => grantedOrigins.has(origin)); },
      async request({ origins }) {
        chrome.calls.permissionRequests.push(origins);
        if (grantOnRequest) origins.forEach((origin) => grantedOrigins.add(origin));
        return grantOnRequest;
      },
    },
    runtime: {
      getManifest: () => structuredClone(manifest),
      reload: () => { chrome.calls.reload += 1; },
      onInstalled: createEvent(),
      onStartup: createEvent(),
      onMessage: createEvent(),
    },
    action: {
      async setBadgeText({ text: value }) { chrome.calls.badge.push(value); },
      async setBadgeBackgroundColor({ color }) { chrome.calls.color.push(color); },
      async setTitle({ title }) { chrome.calls.title.push(title); },
    },
    _data: data,
    _setManifest(next) { manifest = next; },
  };
  if (alarms) {
    chrome.alarms = {
      onAlarm: createEvent(),
      async create(name, info) { chrome.calls.alarms.push(['create', name, info]); },
      async clear(name) { chrome.calls.alarms.push(['clear', name]); return true; },
    };
  }
  return chrome;
}

/** Fake fetch serving a route table: { url: { status?, json?, body?: Uint8Array, headers? } }. */
export function createFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const route = routes[String(url)];
    if (!route) return new Response('not found', { status: 404 });
    if (route.error) throw route.error;
    const body = route.json !== undefined ? JSON.stringify(route.json) : route.body;
    const headers = { ...(route.headers ?? {}) };
    if (route.body && !headers['content-length']) headers['content-length'] = String(route.body.length);
    return new Response(body, { status: route.status ?? 200, headers });
  };
  fetch.calls = calls;
  return fetch;
}
