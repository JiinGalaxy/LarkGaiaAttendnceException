// Minimal ZIP reader: stored + deflate entries, CRC32 verified, no zip64/encryption.

import { UpdaterError } from './feed.mjs';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_SIZE = 22;
const MAX_COMMENT = 0xffff;

let crcTable = null;

function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  return crcTable;
}

/**
 * Compute the CRC-32 (IEEE) of a byte array.
 * @param {Uint8Array} bytes
 * @returns {number} unsigned 32-bit CRC
 */
export function crc32(bytes) {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipError(message) {
  return new UpdaterError('BAD_ZIP', `安装包损坏或格式不支持：${message}`);
}

function findEndOfCentralDirectory(view) {
  const last = view.byteLength - EOCD_MIN_SIZE;
  const first = Math.max(0, last - MAX_COMMENT);
  for (let offset = last; offset >= first; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) return offset;
  }
  throw zipError('找不到 ZIP 目录结尾');
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readCentralEntry(bytes, view, offset, decoder) {
  if (offset + 46 > bytes.length || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
    throw zipError('中央目录记录无效');
  }
  const flags = view.getUint16(offset + 8, true);
  const method = view.getUint16(offset + 10, true);
  const crc = view.getUint32(offset + 16, true);
  const compressedSize = view.getUint32(offset + 20, true);
  const size = view.getUint32(offset + 24, true);
  const nameLength = view.getUint16(offset + 28, true);
  const extraLength = view.getUint16(offset + 30, true);
  const commentLength = view.getUint16(offset + 32, true);
  const localOffset = view.getUint32(offset + 42, true);
  if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
    throw zipError('不支持 ZIP64');
  }
  const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
  const name = decoder.decode(nameBytes);
  return {
    entry: { name, flags, method, crc32: crc, compressedSize, size, localOffset },
    next: offset + 46 + nameLength + extraLength + commentLength,
  };
}

function entryData(bytes, view, entry) {
  const at = entry.localOffset;
  if (at + 30 > bytes.length || view.getUint32(at, true) !== LOCAL_SIGNATURE) {
    throw zipError(`本地文件头无效：${entry.name}`);
  }
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  const end = start + entry.compressedSize;
  if (end > bytes.length) throw zipError(`数据被截断：${entry.name}`);
  return bytes.subarray(start, end);
}

function makeReader(bytes, view, entry) {
  return async () => {
    const raw = entryData(bytes, view, entry);
    let data;
    if (entry.method === 0) data = raw.slice();
    else if (entry.method === 8) {
      try {
        data = await inflateRaw(raw);
      } catch (error) {
        throw zipError(`解压失败：${entry.name}（${error?.message ?? error}）`);
      }
    } else throw zipError(`不支持的压缩方式 ${entry.method}：${entry.name}`);
    if (data.length !== entry.size) throw zipError(`文件大小不符：${entry.name}`);
    if (crc32(data) !== entry.crc32) throw zipError(`CRC 校验失败：${entry.name}`);
    return data;
  };
}

/**
 * Read the entries of a ZIP archive held in memory. Directory entries are skipped.
 * @param {Uint8Array} bytes
 * @returns {Array<{ name: string, size: number, compressedSize: number, method: number,
 *   crc32: number, read: () => Promise<Uint8Array> }>}
 */
export function readZip(bytes) {
  if (!(bytes instanceof Uint8Array)) throw zipError('输入不是字节数组');
  if (bytes.length < EOCD_MIN_SIZE) throw zipError('文件过小');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEndOfCentralDirectory(view);
  const count = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || directoryOffset === 0xffffffff) throw zipError('不支持 ZIP64');
  if (directoryOffset + directorySize > eocd) throw zipError('中央目录越界');
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries = [];
  let offset = directoryOffset;
  for (let i = 0; i < count; i += 1) {
    const { entry, next } = readCentralEntry(bytes, view, offset, decoder);
    offset = next;
    if (entry.name.endsWith('/')) continue;
    if (entry.flags & 0x1) throw zipError(`不支持加密文件：${entry.name}`);
    entries.push({
      name: entry.name,
      size: entry.size,
      compressedSize: entry.compressedSize,
      method: entry.method,
      crc32: entry.crc32,
      read: makeReader(bytes, view, entry),
    });
  }
  return entries;
}
