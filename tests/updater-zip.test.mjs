import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, readZip } from '../src/updater/zip.mjs';
import { detectRootPrefix, extractRelease, sha256Hex, unsafePathReason } from '../src/updater/package.mjs';
import { EXT_NAME, bytes, makeZip, manifestJson, text } from './updater-fixtures.mjs';

test('crc32 matches the IEEE check value', () => {
  assert.equal(crc32(bytes('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test('readZip reads stored and deflated entries and skips directories', async () => {
  const big = 'hello world '.repeat(500);
  const zip = makeZip([
    { name: 'dir/', data: '', method: 0 },
    { name: 'a.txt', data: 'stored text', method: 0 },
    { name: 'dir/b.txt', data: big, method: 8 },
  ]);
  const entries = readZip(zip);
  assert.deepEqual(entries.map((e) => e.name), ['a.txt', 'dir/b.txt']);
  assert.equal(entries[0].method, 0);
  assert.equal(entries[1].method, 8);
  assert.ok(entries[1].compressedSize < entries[1].size);
  assert.equal(text(await entries[0].read()), 'stored text');
  assert.equal(text(await entries[1].read()), big);
});

test('readZip detects CRC mismatch on read', async () => {
  const zip = makeZip([{ name: 'a.txt', data: 'abc', method: 0, crc: 1234 }]);
  const [entry] = readZip(zip);
  await assert.rejects(entry.read(), (error) => error.code === 'BAD_ZIP' && /CRC/.test(error.message));
});

test('readZip rejects encrypted entries, garbage and truncated archives', () => {
  assert.throws(() => readZip(makeZip([{ name: 'a', data: 'x', flags: 1 }])), /加密/);
  assert.throws(() => readZip(bytes('not a zip at all, definitely not')), (error) => error.code === 'BAD_ZIP');
  const zip = makeZip([{ name: 'a', data: 'x' }]);
  assert.throws(() => readZip(zip.subarray(0, 10)), (error) => error.code === 'BAD_ZIP');
});

test('sha256Hex hashes bytes', async () => {
  assert.equal(await sha256Hex(bytes('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('extractRelease returns manifest, version and files', async () => {
  const zip = makeZip([
    { name: 'manifest.json', data: manifestJson('1.2.0') },
    { name: 'src/app.mjs', data: 'export {}' },
    { name: '_locales/zh_CN/messages.json', data: '{}' },
  ]);
  const release = await extractRelease(zip, { expectedName: EXT_NAME });
  assert.equal(release.version, '1.2.0');
  assert.equal(release.manifest.name, EXT_NAME);
  assert.deepEqual([...release.files.keys()].sort(), ['_locales/zh_CN/messages.json', 'manifest.json', 'src/app.mjs']);
  assert.equal(text(release.files.get('src/app.mjs')), 'export {}');
});

test('extractRelease strips a single top-level folder containing manifest.json', async () => {
  const zip = makeZip([
    { name: 'AEOMS-v1.2.0/', data: '', method: 0 },
    { name: 'AEOMS-v1.2.0/manifest.json', data: manifestJson('1.2.0') },
    { name: 'AEOMS-v1.2.0/icons/a.png', data: 'png' },
  ]);
  const release = await extractRelease(zip);
  assert.deepEqual([...release.files.keys()].sort(), ['icons/a.png', 'manifest.json']);
  assert.equal(detectRootPrefix(['x/manifest.json', 'y/a']), '');
  assert.equal(detectRootPrefix(['x/a', 'x/b']), '');
});

test('unsafe paths are rejected', async () => {
  const cases = ['/etc/passwd', 'C:/x.txt', 'a\\b.txt', '../evil.mjs', 'a/../../b', 'a//b', './a', '_metadata/verified_contents.json'];
  for (const name of cases) {
    assert.ok(unsafePathReason(name), name);
    const zip = makeZip([{ name: 'manifest.json', data: manifestJson('1.0.1') }, { name, data: 'x' }]);
    await assert.rejects(extractRelease(zip), (error) => error.code === 'BAD_PACKAGE', name);
  }
  assert.equal(unsafePathReason('_locales/en/messages.json'), null);
  assert.equal(unsafePathReason('src/_private.mjs'), null);
});

test('manifest problems are reported', async () => {
  const noManifest = makeZip([{ name: 'a.mjs', data: '' }]);
  await assert.rejects(extractRelease(noManifest), /manifest\.json/);
  const mv2 = makeZip([{ name: 'manifest.json', data: JSON.stringify({ manifest_version: 2, name: EXT_NAME, version: '1.0' }) }]);
  await assert.rejects(extractRelease(mv2), /Manifest V3/);
  const badVersion = makeZip([{ name: 'manifest.json', data: manifestJson('1.0.x') }]);
  await assert.rejects(extractRelease(badVersion), /版本号/);
  const broken = makeZip([{ name: 'manifest.json', data: '{not json' }]);
  await assert.rejects(extractRelease(broken), /无法解析/);
});

test('name mismatch throws PACKAGE_MISMATCH', async () => {
  const zip = makeZip([{ name: 'manifest.json', data: JSON.stringify({ manifest_version: 3, name: 'Other', version: '9.0' }) }]);
  await assert.rejects(extractRelease(zip, { expectedName: EXT_NAME }), (error) => error.code === 'PACKAGE_MISMATCH');
});

test('too many files are rejected', async () => {
  const entries = [{ name: 'manifest.json', data: manifestJson('1.0'), method: 0 }];
  for (let i = 0; i < 2000; i += 1) entries.push({ name: `f/${i}.txt`, data: '', method: 0 });
  await assert.rejects(extractRelease(makeZip(entries)), /文件过多/);
});
