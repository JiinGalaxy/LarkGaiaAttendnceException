import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableUpdate, checkForUpdate, RELEASE_MANIFEST } from '../extension-update.mjs';
import * as updateModule from '../extension-update.mjs';

const nativeFeed = 'https://raw.githubusercontent.com/JiinGalaxy/LarkGaiaAttendnceException/main/releases/update.xml';
const nextZip = 'https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.3/LarkGaiaAttendnceException.zip';

function mountBadge(t, { installed = '0.5.2', published = '0.5.3', updateUrl, runtimeOptions = {},
  reloadWhenIdle, request, permissions, storage,
} = {}) {
  assert.equal(typeof updateModule.mountExtensionUpdate, 'function');
  const button = {
    hidden: true,
    dataset: {},
    setAttribute() {},
    addEventListener(event, handler) { if (event === 'click') this.click = handler; },
  };
  const status = { hidden: true, textContent: '', dataset: {} };
  const tabsOpened = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'setInterval', () => 1);
  updateModule.mountExtensionUpdate({
    button,
    status,
    runtime: { getManifest: () => ({ version: installed, update_url: updateUrl }), ...runtimeOptions },
    request: request ?? (async () => ({ ok: true, json: async () => ({ version: published }) })),
    tabs: { async create({ url }) { tabsOpened.push(url); } },
    reloadWhenIdle,
    permissions,
    storage,
  });
  return { button, status, tabsOpened };
}

test('shows the installed version and only downloads the exact ZIP on click', async (t) => {
  const { button, status, tabsOpened } = mountBadge(t);
  assert.equal(button.textContent, 'v0.5.2');
  assert.equal(button.hidden, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.dataset.updateAvailable, 'true');
  assert.deepEqual(tabsOpened, []);
  await button.click();
  assert.deepEqual(tabsOpened, [nextZip]);
  assert.match(status.textContent, /重新加载/);
});

test('reports the current version on an up-to-date install without opening a tab', async (t) => {
  const { button, status, tabsOpened } = mountBadge(t, { published: '0.5.2' });
  await button.click();
  assert.match(status.textContent, /最新版本/);
  assert.deepEqual(tabsOpened, []);
});

test('a finished version check starts fading after seven seconds, then hides its tip', async (t) => {
  const { button, status } = mountBadge(t, { published: '0.5.2' });
  await button.click();
  t.mock.timers.tick(6999);
  assert.equal(status.hidden, false);
  assert.equal(status.dataset.fading, undefined);
  t.mock.timers.tick(1);
  assert.equal(status.hidden, false);
  assert.equal(status.dataset.fading, 'true');
  t.mock.timers.tick(300);
  assert.equal(status.hidden, true);
});

test('starting another check clears an earlier fade and keeps progress visible', async (t) => {
  let held;
  const { button, status } = mountBadge(t, {
    request: () => held?.promise ?? Promise.resolve({ ok: true, json: async () => ({ version: '0.5.2' }) }),
  });
  await button.click();
  t.mock.timers.tick(7000);
  assert.equal(status.dataset.fading, 'true');
  held = Promise.withResolvers();
  const checking = button.click();
  assert.equal(status.dataset.fading, undefined);
  t.mock.timers.tick(8000);
  assert.equal(status.hidden, false);
  assert.match(status.textContent, /正在检查/);
  held.resolve({ ok: true, json: async () => ({ version: '0.5.2' }) });
  await checking;
  t.mock.timers.tick(7000);
  assert.equal(status.dataset.fading, 'true');
});

test('checks GitHub again on click when a newer release has been announced', async (t) => {
  let published = '0.5.3';
  const { button, tabsOpened } = mountBadge(t, {
    async request() { return { ok: true, json: async () => ({ version: published }) }; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.dataset.updateAvailable, 'true');
  published = '0.5.4';
  await button.click();
  assert.deepEqual(tabsOpened, [nextZip.replace('v0.5.3', 'v0.5.4')]);
});

test('reports offline checks distinctly from being up to date and allows retry', async (t) => {
  let offline = true;
  const { button, status, tabsOpened } = mountBadge(t, {
    async request() {
      if (offline) throw Error('offline');
      return { ok: true, json: async () => ({ version: '0.5.3' }) };
    },
  });
  await button.click();
  assert.match(status.textContent, /无法检查/);
  assert.deepEqual(tabsOpened, []);
  assert.equal(button.disabled, false);
  offline = false;
  await button.click();
  assert.deepEqual(tabsOpened, [nextZip]);
});

test('uses the browser-approved newer managed update and no ZIP when ready', async (t) => {
  const reloads = [];
  const { button, status, tabsOpened } = mountBadge(t, {
    updateUrl: nativeFeed,
    runtimeOptions: { requestUpdateCheck: async () => ({ status: 'update_available', version: '0.5.3' }) },
    async reloadWhenIdle(version) { reloads.push(version); return true; },
  });
  await button.click();
  assert.deepEqual(reloads, ['0.5.3']);
  assert.deepEqual(tabsOpened, []);
  t.mock.timers.tick(8000);
  assert.equal(status.hidden, false);
  assert.equal(status.dataset.fading, undefined);
  assert.match(status.textContent, /正在安装/);
});

test('keeps a ready update pending if attendance prevents reloading', async (t) => {
  let onUpdate;
  let idle = false;
  const reloads = [];
  const { button, status, tabsOpened } = mountBadge(t, {
    updateUrl: nativeFeed,
    runtimeOptions: { onUpdateAvailable: { addListener(handler) { onUpdate = handler; } } },
    async reloadWhenIdle(version) { reloads.push(version); return idle; },
  });
  onUpdate({ version: '0.5.3' });
  assert.deepEqual(reloads, []);
  await button.click();
  assert.match(status.textContent, /操作完成/);
  assert.deepEqual(tabsOpened, []);
  idle = true;
  await button.click();
  assert.deepEqual(reloads, ['0.5.3', '0.5.3']);
});

test('can download instead if the browser does not prepare the managed update', async (t) => {
  const reloads = [];
  const { button, tabsOpened } = mountBadge(t, {
    updateUrl: nativeFeed,
    runtimeOptions: { requestUpdateCheck: async () => ({ status: 'throttled' }) },
    async reloadWhenIdle(version) { reloads.push(version); return true; },
  });
  await button.click();
  assert.deepEqual(reloads, []);
  assert.deepEqual(tabsOpened, [nextZip]);
});

test('installs a local update under the workbench lock and reloads only after the matched receipt', async t => {
  const sequence = [];
  const saved = {};
  const { button, status, tabsOpened } = mountBadge(t, {
    permissions: { async contains(details) {
      assert.deepEqual(details, { permissions: ['nativeMessaging'] });
      return true;
    } },
    storage: { async set(value) { Object.assign(saved, value); } },
    runtimeOptions: { async sendNativeMessage(host, command) {
      assert.equal(host, 'com.aeoms.local_update');
      assert.deepEqual(command, { operation: 'install', currentVersion: '0.5.2', version: '0.5.3' });
      sequence.push('verified installation');
      return { ok: true, version: '0.5.3' };
    } },
    async reloadWhenIdle(version, prepare) {
      assert.equal(version, '0.5.3');
      sequence.push('lock');
      if (!await prepare()) return false;
      sequence.push('reload');
      return true;
    },
  });
  await button.click();
  assert.deepEqual(sequence, ['lock', 'verified installation', 'reload']);
  assert.deepEqual(saved, { 'aeoms-local-update-receipt': '0.5.3' });
  assert.deepEqual(tabsOpened, []);
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /正在重新加载/);
});

test('keeps files untouched while busy and suppresses reload for an incorrect native receipt', async t => {
  let idle = false;
  let installs = 0;
  let reloads = 0;
  const { button, status, tabsOpened } = mountBadge(t, {
    permissions: { async contains() { return true; } },
    runtimeOptions: { async sendNativeMessage() { installs++; return { ok: true, version: '0.5.4' }; } },
    async reloadWhenIdle(_version, prepare) {
      if (!idle || !await prepare()) return false;
      reloads++;
      return true;
    },
  });
  await button.click();
  assert.equal(installs, 0);
  assert.match(status.textContent, /操作完成/);
  idle = true;
  await button.click();
  assert.equal(installs, 1);
  assert.equal(reloads, 0);
  assert.match(status.textContent, /更新未完成/);
  assert.equal(button.disabled, false);
  assert.deepEqual(tabsOpened, []);
});

test('reports a local update after the new version loads and fades it after seven seconds', async t => {
  const key = 'aeoms-local-update-receipt';
  const removed = [];
  const { status } = mountBadge(t, {
    installed: '0.5.3',
    storage: {
      async get() { return { [key]: '0.5.3' }; },
      async remove(name) { removed.push(name); },
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /已更新到 v0\.5\.3/);
  assert.deepEqual(removed, [key]);
  t.mock.timers.tick(7000);
  assert.equal(status.dataset.fading, 'true');
});

test('only announces a numerically newer valid version at the fixed GitHub repository', () => {
  assert.deepEqual(availableUpdate('0.5.9', {
    version: '0.5.10', url: 'https://not-the-actual-release.example/'
  }), {
    version: '0.5.10',
    url: 'https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/tag/v0.5.10'
  });
  for (const version of ['0.5.9.0', '0.5.8', '0.05.10', '0.5.65536', 'beta 0.5.10', '0.5.10/..', 5]) {
    assert.equal(availableUpdate('0.5.9', { version }), null);
  }
});

test('checks the fixed public feed without credentials or referrer', async () => {
  const update = await checkForUpdate('0.5.0', async (url, options) => {
    assert.equal(url, RELEASE_MANIFEST);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return { ok: true, json: async () => ({ version: '0.5.1' }) };
  });
  assert.equal(update?.version, '0.5.1');
});

test('network, HTTP and JSON failures do not interrupt attendance work', async () => {
  assert.equal(await checkForUpdate('0.5.0', async () => { throw Error('offline'); }), null);
  assert.equal(await checkForUpdate('0.5.0', async () => ({ ok: false })), null);
  assert.equal(await checkForUpdate('0.5.0', async () => ({ ok: true, json: async () => { throw Error('malformed'); } })), null);
});
