import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMemoryBackupStore, ensurePermission, installFiles, installOrder, listBackups, readFileBytes,
  restoreBackup, verifyDirectory,
} from '../src/updater/installer.mjs';
import { EXT_NAME, FakeDirectoryHandle, bytes, manifestJson } from './updater-fixtures.mjs';

const running = { name: EXT_NAME, version: '1.0.0' };

function seededFolder() {
  return new FakeDirectoryHandle('aeoms')
    .seed('manifest.json', manifestJson('1.0.0'))
    .seed('app.mjs', 'old app')
    .seed('src/keep.mjs', 'untouched');
}

function newFiles(version = '1.1.0') {
  return new Map([
    ['manifest.json', bytes(manifestJson(version))],
    ['app.mjs', bytes('new app')],
    ['src/updater/new.mjs', bytes('brand new')],
    ['icons/a.png', bytes([1, 2, 3])],
  ]);
}

test('installOrder puts manifest.json last', () => {
  assert.deepEqual(installOrder(['manifest.json', 'b.mjs', 'a/c.mjs']), ['a/c.mjs', 'b.mjs', 'manifest.json']);
  assert.deepEqual(installOrder(['b', 'a']), ['a', 'b']);
});

test('verifyDirectory accepts the running folder and rejects others', async () => {
  const folder = seededFolder();
  assert.equal((await verifyDirectory(folder, running)).version, '1.0.0');
  const empty = new FakeDirectoryHandle('Downloads');
  await assert.rejects(verifyDirectory(empty, running), (e) => e.code === 'DIRECTORY_MISMATCH' && e.message.includes('所选文件夹不是当前正在运行的扩展目录'));
  const other = new FakeDirectoryHandle('x').seed('manifest.json', JSON.stringify({ manifest_version: 3, name: 'Other', version: '1.0.0' }));
  await assert.rejects(verifyDirectory(other, running), (e) => e.code === 'DIRECTORY_MISMATCH' && /名称/.test(e.message));
  const stale = new FakeDirectoryHandle('x').seed('manifest.json', manifestJson('0.9.0'));
  await assert.rejects(verifyDirectory(stale, running), (e) => e.code === 'DIRECTORY_MISMATCH' && /v0\.9\.0/.test(e.message));
});

test('installFiles backs up overwritten files, writes new ones, manifest last, deletes nothing', async () => {
  const folder = seededFolder();
  const backupStore = createMemoryBackupStore();
  const events = [];
  const result = await installFiles(folder, newFiles(), { version: '1.1.0', backupStore, onProgress: (e) => events.push(e.phase) });
  assert.equal(result.written, 4);
  assert.equal(folder.log.writes.at(-1), 'manifest.json');
  assert.deepEqual([...folder.log.writes].sort(), ['app.mjs', 'icons/a.png', 'manifest.json', 'src/updater/new.mjs']);
  assert.equal(folder.readText('app.mjs'), 'new app');
  assert.equal(folder.readText('src/updater/new.mjs'), 'brand new');
  assert.equal(folder.readText('src/keep.mjs'), 'untouched');
  assert.equal(JSON.parse(folder.readText('manifest.json')).version, '1.1.0');
  assert.ok(events.includes('backup') && events.includes('write'));

  const backups = await listBackups({ backupStore });
  assert.equal(backups.length, 1);
  assert.equal(backups[0].version, '1.0.0');
  assert.equal(backups[0].fileCount, 2);
  const record = await backupStore.get(backups[0].id);
  assert.deepEqual(record.files.map(([path]) => path).sort(), ['app.mjs', 'manifest.json']);
});

test('keeps only the latest 2 backups', async () => {
  const folder = seededFolder();
  const backupStore = createMemoryBackupStore();
  for (const version of ['1.1.0', '1.2.0', '1.3.0']) {
    await installFiles(folder, newFiles(version), { version, backupStore });
  }
  const backups = await listBackups({ backupStore });
  assert.deepEqual(backups.map((b) => b.version), ['1.2.0', '1.1.0']);
});

test('restoreBackup writes old bytes back, manifest last', async () => {
  const folder = seededFolder();
  const backupStore = createMemoryBackupStore();
  const { backupId } = await installFiles(folder, newFiles(), { version: '1.1.0', backupStore });
  folder.log.writes.length = 0;
  const progress = [];
  const result = await restoreBackup(folder, backupId, { backupStore, onProgress: (e) => progress.push(e) });
  assert.equal(result.version, '1.0.0');
  assert.deepEqual(folder.log.writes, ['app.mjs', 'manifest.json']);
  assert.equal(folder.readText('app.mjs'), 'old app');
  assert.equal(JSON.parse(folder.readText('manifest.json')).version, '1.0.0');
  assert.equal(progress.at(-1).phase, 'restore');
  await assert.rejects(restoreBackup(folder, 999, { backupStore }), (e) => e.code === 'NO_BACKUP');
});

test('a failed write leaves the old manifest in place', async () => {
  const folder = seededFolder();
  folder.log.failOn = 'icons/a.png';
  await assert.rejects(
    installFiles(folder, newFiles(), { version: '1.1.0', backupStore: createMemoryBackupStore() }),
    (e) => e.code === 'PERMISSION',
  );
  assert.equal(JSON.parse(folder.readText('manifest.json')).version, '1.0.0');
});

test('ensurePermission queries then requests only when asked', async () => {
  const folder = seededFolder();
  folder.permission = 'prompt';
  assert.equal(await ensurePermission(folder), false);
  assert.equal(folder.permissionRequests, 0);
  assert.equal(await ensurePermission(folder, { request: true }), true);
  assert.equal(folder.permissionRequests, 1);
  folder.permission = 'prompt';
  folder.grantOnRequest = false;
  assert.equal(await ensurePermission(folder, { request: true }), false);
});

test('readFileBytes returns null for missing files', async () => {
  const folder = seededFolder();
  assert.equal(await readFileBytes(folder, 'nope/x.mjs'), null);
  assert.equal(await readFileBytes(folder, 'src/keep.mjs/x'), null);
});
