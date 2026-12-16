import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createUpdaterService, RECEIPT_KEY, SETTINGS_KEY, STATE_KEY } from '../src/updater/service.mjs';
import { registerUpdater, ALARM_NAME } from '../src/updater/background.mjs';
import { createMemoryBackupStore } from '../src/updater/installer.mjs';
import { EXT_NAME, FakeDirectoryHandle, createFakeChrome, createFakeFetch, makeZip, manifestJson } from './updater-fixtures.mjs';

const API = 'https://api.github.com/repos/me/aeoms/releases/latest';
const ZIP_URL = 'https://github.com/me/aeoms/releases/download/v1.1.0/AEOMS-v1.1.0.zip';

function releaseZip(version = '1.1.0', name = EXT_NAME) {
  return makeZip([
    { name: 'manifest.json', data: JSON.stringify({ manifest_version: 3, name, version }) },
    { name: 'app.mjs', data: `// v${version}` },
    { name: 'src/updater/ui.mjs', data: 'export {}' },
  ]);
}

function setup({ zip = releaseZip(), sha256, folder, granted = false, fetchRoutes } = {}) {
  const chrome = createFakeChrome({ granted });
  const digest = sha256 === undefined ? `sha256:${createHash('sha256').update(zip).digest('hex')}` : sha256;
  const routes = fetchRoutes ?? {
    [API]: {
      json: {
        tag_name: 'v1.1.0', name: '1.1.0', body: '第一行\n第二行', published_at: '2026-12-10T00:00:00Z',
        html_url: 'https://github.com/me/aeoms/releases/tag/v1.1.0',
        assets: [{ name: 'AEOMS-v1.1.0.zip', browser_download_url: ZIP_URL, size: zip.length, digest }],
      },
    },
    [ZIP_URL]: { body: zip },
  };
  const fetch = createFakeFetch(routes);
  const dir = folder ?? new FakeDirectoryHandle('aeoms')
    .seed('manifest.json', manifestJson('1.0.0'))
    .seed('app.mjs', '// v1.0.0');
  let reloads = 0;
  const service = createUpdaterService({
    chrome,
    fetch,
    reload: () => { reloads += 1; },
    getDirectory: async () => dir,
    backupStore: createMemoryBackupStore(),
    now: () => 1_700_000_000_000,
  });
  return { chrome, fetch, dir, service, reloads: () => reloads };
}

test('settings defaults, merge and validation', async () => {
  const { service, chrome } = setup();
  assert.deepEqual(await service.getSettings(), {
    source: { type: 'github', repository: '' }, autoCheck: true, intervalHours: 6, autoInstall: false,
  });
  const saved = await service.saveSettings({ source: { type: 'github', repository: ' me/aeoms ' }, intervalHours: 12 });
  assert.equal(saved.source.repository, 'me/aeoms');
  assert.equal(chrome._data.get(SETTINGS_KEY).intervalHours, 12);
  await assert.rejects(service.saveSettings({ intervalHours: 5 }), (e) => e.code === 'BAD_SETTINGS');
  await assert.rejects(service.saveSettings({ source: { type: 'github', repository: 'bad repo' } }), (e) => e.code === 'BAD_SETTINGS');
  await assert.rejects(service.saveSettings({ source: { type: 'manifest', url: 'http://x.example.com/v.json' } }), (e) => e.code === 'BAD_SETTINGS');
  const manifest = await service.saveSettings({ source: { type: 'manifest', url: 'https://x.example.com/v.json' } });
  assert.deepEqual(manifest.source, { type: 'manifest', url: 'https://x.example.com/v.json' });
});

test('checkNow reports not configured, then availability', async () => {
  const { service, chrome } = setup();
  let state = await service.checkNow();
  assert.equal(state.error.code, 'NOT_CONFIGURED');
  assert.equal(state.available, false);
  await service.saveSettings({ source: { type: 'github', repository: 'me/aeoms' } });
  state = await service.checkNow();
  assert.equal(state.error, null);
  assert.equal(state.installed, '1.0.0');
  assert.equal(state.latest.version, '1.1.0');
  assert.equal(state.available, true);
  assert.equal(state.checkedAt, 1_700_000_000_000);
  assert.deepEqual(chrome._data.get(STATE_KEY), state);
  assert.deepEqual(await service.getState(), state);
});

test('installLatest downloads, verifies, backs up, writes manifest last, then reloads', async () => {
  const { service, chrome, dir, reloads, fetch } = setup();
  await service.saveSettings({ source: { type: 'github', repository: 'me/aeoms' } });
  dir.permission = 'prompt';
  const phases = [];
  const result = await service.installLatest({ onProgress: (e) => phases.push(e.phase) });
  assert.deepEqual(result, { from: '1.0.0', to: '1.1.0' });
  assert.equal(reloads(), 1);
  assert.equal(dir.permissionRequests, 1);
  assert.equal(chrome.calls.permissionRequests.length, 1);
  assert.ok(chrome.calls.permissionRequests[0].includes('https://release-assets.githubusercontent.com/*'));
  assert.equal(dir.log.writes.at(-1), 'manifest.json');
  assert.equal(JSON.parse(dir.readText('manifest.json')).version, '1.1.0');
  assert.equal(dir.readText('app.mjs'), '// v1.1.0');
  assert.equal(dir.readText('src/updater/ui.mjs'), 'export {}');
  for (const phase of ['check', 'download', 'verify', 'backup', 'write', 'reload']) assert.ok(phases.includes(phase), phase);
  assert.equal(fetch.calls.find((c) => c.url === ZIP_URL).init.credentials, 'omit');
  assert.deepEqual(chrome._data.get(RECEIPT_KEY), { from: '1.0.0', to: '1.1.0', at: 1_700_000_000_000 });
  const backups = await service.getBackups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].version, '1.0.0');

  assert.deepEqual(await service.consumeReceipt(), { from: '1.0.0', to: '1.1.0', at: 1_700_000_000_000 });
  assert.equal(await service.consumeReceipt(), null);
});

test('installLatest rejects a checksum mismatch without writing', async () => {
  const { service, dir, reloads } = setup({ sha256: `sha256:${'0'.repeat(64)}` });
  await service.saveSettings({ source: { type: 'github', repository: 'me/aeoms' } });
  await assert.rejects(service.installLatest(), (e) => e.code === 'CHECKSUM');
  assert.equal(dir.log.writes.length, 0);
  assert.equal(reloads(), 0);
});

test('installLatest rejects packages for another extension', async () => {
  const { service, dir } = setup({ zip: releaseZip('1.1.0', 'Other') });
  await service.saveSettings({ source: { type: 'github', repository: 'me/aeoms' } });
  await assert.rejects(service.installLatest(), (e) => e.code === 'PACKAGE_MISMATCH');
  assert.equal(dir.log.writes.length, 0);
});

test('installLatest requires a bound folder that matches the running extension', async () => {
  const wrong = new FakeDirectoryHandle('Downloads');
  const { service, reloads } = setup({ folder: wrong });
  await service.saveSettings({ source: { type: 'github', repository: 'me/aeoms' } });
  await assert.rejects(service.installLatest(), (e) => e.code === 'DIRECTORY_MISMATCH');
  assert.equal(reloads(), 0);

  const chrome = createFakeChrome();
  const unbound = createUpdaterService({ chrome, getDirectory: async () => null, backupStore: createMemoryBackupStore() });
  await assert.rejects(unbound.installLatest(), (e) => e.code === 'NO_DIRECTORY');
});

test('installLatest refuses when permission is denied or already up to date', async () => {
  const denied = setup();
  await denied.service.saveSettings({ source: { type: 'github', repository: 'me/aeoms' } });
  denied.dir.permission = 'prompt';
  denied.dir.grantOnRequest = false;
  await assert.rejects(denied.service.installLatest(), (e) => e.code === 'PERMISSION');

  const same = setup({ zip: releaseZip('1.0.0') });
  same.chrome._setManifest({ manifest_version: 3, name: EXT_NAME, version: '1.1.0' });
  same.dir.seed('manifest.json', manifestJson('1.1.0'));
  await same.service.saveSettings({ source: { type: 'github', repository: 'me/aeoms' } });
  await assert.rejects(same.service.installLatest(), (e) => e.code === 'UP_TO_DATE');
});

test('installFromFile allows reinstalling the same version but not downgrades', async () => {
  const { service, dir, reloads } = setup();
  const file = (zip) => ({ arrayBuffer: async () => zip.slice().buffer });
  const result = await service.installFromFile(file(releaseZip('1.0.0')));
  assert.deepEqual(result, { from: '1.0.0', to: '1.0.0' });
  assert.equal(reloads(), 1);
  assert.equal(dir.log.writes.at(-1), 'manifest.json');
  await assert.rejects(service.installFromFile(file(releaseZip('0.9.0'))), (e) => e.code === 'NOT_NEWER');
  await assert.rejects(service.installFromFile(null), (e) => e.code === 'BAD_PACKAGE');
});

test('rollback restores the previous files and reloads', async () => {
  const { service, dir, chrome, reloads } = setup();
  await service.saveSettings({ source: { type: 'github', repository: 'me/aeoms' } });
  await service.installLatest();
  chrome._setManifest({ manifest_version: 3, name: EXT_NAME, version: '1.1.0' });
  const [backup] = await service.getBackups();
  await service.rollback(backup.id);
  assert.equal(reloads(), 2);
  assert.equal(JSON.parse(dir.readText('manifest.json')).version, '1.0.0');
  assert.equal(dir.readText('app.mjs'), '// v1.0.0');
  assert.equal(chrome._data.get(RECEIPT_KEY).rollback, true);
});

test('background: alarms, badge and messages', async () => {
  const chrome = createFakeChrome();
  const zip = releaseZip();
  const fetch = createFakeFetch({
    [API]: { json: { tag_name: 'v1.1.0', assets: [{ name: 'a.zip', browser_download_url: ZIP_URL }] } },
  });
  await chrome.storage.local.set({ [SETTINGS_KEY]: { source: { type: 'github', repository: 'me/aeoms' }, autoCheck: true, intervalHours: 3 } });
  const updater = registerUpdater({ chrome, fetch });
  assert.ok(zip.length > 0);

  await Promise.all(chrome.runtime.onInstalled.emit({ reason: 'install' }));
  assert.deepEqual(chrome.calls.alarms.at(-1), ['create', ALARM_NAME, { delayInMinutes: 1, periodInMinutes: 180 }]);

  const state = await new Promise((resolve) => {
    const keepOpen = chrome.runtime.onMessage.emit({ type: 'updater:check' }, {}, resolve);
    assert.deepEqual(keepOpen, [true]);
  });
  assert.equal(state.available, true);
  await updater.refreshBadge();
  assert.equal(chrome.calls.badge.at(-1), '新');
  assert.equal(chrome.calls.color.at(-1), '#f59e0b');
  assert.equal(chrome.calls.title.at(-1), 'AEOMS 有新版本 v1.1.0');

  const viaState = await new Promise((resolve) => chrome.runtime.onMessage.emit({ type: 'updater:state' }, {}, resolve));
  assert.equal(viaState.latest.version, '1.1.0');
  assert.deepEqual(chrome.runtime.onMessage.emit({ type: 'other' }, {}, () => {}), [false]);

  chrome._setManifest({ manifest_version: 3, name: EXT_NAME, version: '1.1.0' });
  await updater.refreshBadge();
  assert.equal(chrome.calls.badge.at(-1), '');
});

test('background: works without chrome.alarms and clears alarm when autoCheck is off', async () => {
  const noAlarms = createFakeChrome({ alarms: false });
  const updater = registerUpdater({ chrome: noAlarms, fetch: createFakeFetch({}) });
  await assert.doesNotReject(updater.schedule());
  await Promise.all(noAlarms.runtime.onStartup.emit());

  const chrome = createFakeChrome();
  await chrome.storage.local.set({ [SETTINGS_KEY]: { autoCheck: false } });
  const second = registerUpdater({ chrome, fetch: createFakeFetch({}) });
  await second.schedule();
  assert.deepEqual(chrome.calls.alarms.at(-1), ['clear', ALARM_NAME]);
});
