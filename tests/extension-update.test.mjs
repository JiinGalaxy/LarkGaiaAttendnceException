import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableUpdate, checkForUpdate, RELEASE_MANIFEST } from '../extension-update.mjs';
import * as updateModule from '../extension-update.mjs';

const nativeFeed = 'https://raw.githubusercontent.com/JiinGalaxy/LarkGaiaAttendnceException/main/releases/update.xml';
const nextZip = 'https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.3/LarkGaiaAttendnceException.zip';

function mountBadge(t, { installed = '0.5.2', published = '0.5.3', updateUrl, runtimeOptions = {},
  reloadWhenIdle, request, permissions, storage, guide, idle,
} = {}) {
  assert.equal(typeof updateModule.mountExtensionUpdate, 'function');
  const button = {
    hidden: true,
    dataset: {},
    setAttribute() {},
    addEventListener(event, handler) { if (event === 'click') this.click = handler; },
  };
  const status = {
    hidden: true, textContent: '', dataset: {},
    ownerDocument: { createElement: () => ({}) },
    append(link) { this.link = link; },
  };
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
    guide, idle,
    permissions,
    storage,
  });
  return { button, status, tabsOpened };
}

async function macBadge(t, { location = 'applications', choose = 'later', receipt = false,
  published = '0.5.22', idle, updateUrl, storageFailure, hostError } = {}) {
  const events = [];
  const values = receipt ? { 'aeoms-local-update-receipt': '0.5.21' } : {};
  const ui = mountBadge(t, {
    installed: '0.5.21', published, updateUrl, idle,
    runtimeOptions: {
      id: 'a'.repeat(32), getPlatformInfo: async () => ({ os: 'mac' }),
      async sendNativeMessage(_host, message) {
        events.push(message.operation);
        if (hostError) throw Error('No host');
        if (message.operation === 'install') return { ok: true, version: message.version };
        if (message.operation === 'status') return { ok: true, version: '0.5.21' };
        assert.deepEqual(message, { operation: 'macLocation' });
        if (location === 'unknown') return { ok: false, code: 'INVALID_REQUEST' };
        return { ok: true, location, version: '0.5.21' };
      },
    },
    permissions: { request: async () => true, contains: async () => true },
    storage: {
      get: async () => ({ ...values }),
      set: async item => { if (storageFailure) throw Error('unavailable'); Object.assign(values, item); },
      remove: async name => { delete values[name]; },
    },
    async guide({ location: found, release }) {
      events.push([found, release]);
      return choose;
    },
    async reloadWhenIdle(version, prepare) {
      if (!await prepare()) return false;
      events.push('reload ' + version);
      return true;
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  return { ...ui, events, values };
}

const macBase = 'https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v';
test('Mac already in Applications follows the normal signed update path without a guide', async t => {
  const { button, events } = await macBadge(t);
  await button.click();
  assert.deepEqual(events, ['macLocation', 'install', 'reload 0.5.22']);
});

test('Mac ZIP registered in a permanent custom directory updates in place', async t => {
  const { button, events } = await macBadge(t, { location: 'bundle' });
  await button.click();
  assert.deepEqual(events, ['macLocation', 'install', 'reload 0.5.22']);
});

test('Mac legacy detection starts migration even if current and does not update the old copy', async t => {
  const { button, events, tabsOpened } = await macBadge(t, { location: 'legacy', published: '0.5.21' });
  assert.deepEqual(events, []);
  await button.click();
  assert.deepEqual(events, ['macLocation', ['legacy', macBase + '0.5.21']]);
  assert.equal(button.disabled, false);
  assert.deepEqual(tabsOpened, []);
});

test('Mac receives the previous helper upgrade receipt and resumes the location check only once', async t => {
  const { events, values } = await macBadge(t, { location: 'unknown', receipt: true });
  assert.deepEqual(events, ['status', 'macLocation', ['unknown', macBase + '0.5.21']]);
  assert.deepEqual(values, {});
});

test('Mac compatibility choice is remembered per ID and a later click can still update', async t => {
  const { button, events, values } = await macBadge(t, { location: 'unknown', receipt: true, choose: 'current' });
  assert.equal(values['aeoms-mac-applications-id'], 'a'.repeat(32));
  await button.click();
  assert.deepEqual(events, ['status', 'macLocation', ['unknown', macBase + '0.5.21'], 'macLocation', 'install', 'reload 0.5.22']);
});

test('Mac migration deferral is retryable and cannot be mistaken for an installation', async t => {
  const { button, events, values } = await macBadge(t, { location: 'unknown' });
  await button.click();
  await button.click();
  assert.deepEqual(events, Array(2).fill(['macLocation', ['unknown', macBase + '0.5.22']]).flat());
  assert.deepEqual(values, {});
});

test('Mac cannot switch or open the guide while another form is active', async t => {
  const { button, events, status } = await macBadge(t, { location: 'legacy', idle: () => false });
  await button.click();
  assert.deepEqual(events, ['macLocation']);
  assert.match(status.textContent, /操作完成/);
});

test('Mac missing host gives an explicit repair link without a migration download', async t => {
  const { button, events, status } = await macBadge(t, { hostError: true });
  await button.click();
  assert.deepEqual(events, ['macLocation']);
  assert.equal(status.link.href, macBase + '0.5.22/AEOMS-Setup.pkg');
});

test('Mac managed CRX is excluded from local migration', async t => {
  const { button, events } = await macBadge(t, { updateUrl: nativeFeed, location: 'legacy' });
  await button.click();
  assert.deepEqual(events, []);
});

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

test('Windows prompts inside the click and continues to the freshly checked version without a ZIP', async t => {
  const events = [];
  const grant = Promise.withResolvers();
  let version = '0.5.3';
  let allowed = false;
  const { button, status, tabsOpened } = mountBadge(t, {
    runtimeOptions: {
      async getPlatformInfo() { return { os: 'win' }; },
      async sendNativeMessage(host, message) {
        assert.ok(allowed);
        assert.equal(host, 'com.aeoms.local_update');
        assert.deepEqual(message, { operation: 'install', currentVersion: '0.5.2', version: '0.5.4' });
        events.push('install');
        return { ok: true, version: message.version };
      },
    },
    permissions: {
      request(details) {
        assert.deepEqual(details, { permissions: ['nativeMessaging'] });
        events.push('prompt');
        return grant.promise;
      },
    },
    async request() {
      events.push('feed');
      return { ok: true, json: async () => ({ version }) };
    },
    async reloadWhenIdle(target, prepare) {
      events.push('lock');
      if (!await prepare()) return false;
      events.push('reload ' + target);
      return true;
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['feed']);
  const updating = button.click();
  assert.deepEqual(events, ['feed', 'prompt']);
  await button.click();
  assert.equal(button.disabled, true);
  version = '0.5.4';
  allowed = true;
  grant.resolve(true);
  await updating;
  assert.deepEqual(events, ['feed', 'prompt', 'feed', 'lock', 'install', 'reload 0.5.4']);
  assert.match(status.textContent, /正在重新加载/);
  assert.deepEqual(tabsOpened, []);
});

test('first grant uses a fresh extension page when Edge does not expose native messaging until navigation', async () => {
  const events = [];
  const runtime = { getURL: name => 'chrome-extension://test/' + name };
  const frame = {
    contentWindow: { chrome: { runtime: {
      async sendNativeMessage(host, command) {
        assert.equal(host, 'com.aeoms.local_update');
        events.push(command.operation);
        await Promise.resolve();
        assert.ok(!events.includes('remove'));
        return { ok: true, version: '0.5.3' };
      },
    } } },
    remove() { events.push('remove'); },
  };
  const doc = {
    createElement(tag) { assert.equal(tag, 'iframe'); return frame; },
    body: { append(element) {
      assert.equal(element.hidden, true);
      assert.equal(element.src, 'chrome-extension://test/native-update.html');
      events.push('load');
      element.onload();
    } },
  };
  const message = { operation: 'install', currentVersion: '0.5.2', version: '0.5.3' };
  const response = await updateModule.sendLocalUpdateMessage(runtime, message, doc);
  assert.deepEqual(response, { ok: true, version: '0.5.3' });
  assert.deepEqual(events, ['load', 'install', 'remove']);
  frame.contentWindow.chrome.runtime.sendNativeMessage = async () => { throw Error('No host'); };
  await assert.rejects(updateModule.sendLocalUpdateMessage(runtime, { operation: 'status' }, doc), /No host/);
  assert.deepEqual(events.slice(3), ['load', 'remove']);
});

test('declining or blocking the permission never installs or downloads, and the next click can retry', async t => {
  let prompts = 0;
  let calls = 0;
  const { button, status, tabsOpened } = mountBadge(t, {
    runtimeOptions: {
      async getPlatformInfo() { return { os: 'mac' }; },
      async sendNativeMessage() { calls++; throw new Error('Host missing'); },
    },
    permissions: { async request() {
      prompts++;
      if (prompts === 2) throw new Error('Blocked by browser policy');
      return prompts === 3;
    } },
    reloadWhenIdle: (_, prepare) => prepare(),
  });
  await new Promise(resolve => setImmediate(resolve));
  for (const reason of [/未授权/, /无法申请/]) {
    await button.click();
    assert.match(status.textContent, reason);
    assert.equal(button.disabled, false);
    assert.equal(status.link.href, nextZip);
    assert.equal(calls, 0);
  }
  await button.click();
  assert.equal(calls, 1);
  assert.match(status.textContent, /无法连接本机更新助手/);
  assert.equal(button.disabled, false);
  assert.deepEqual(tabsOpened, []);
});

test('permission granted with a failed feed refresh cannot install a stale cached version', async t => {
  let offline = false;
  let installs = 0;
  const { button, status, tabsOpened } = mountBadge(t, {
    runtimeOptions: {
      async getPlatformInfo() { return { os: 'win' }; },
      async sendNativeMessage() { installs++; },
    },
    permissions: { request: async () => true },
    async request() {
      if (offline) throw new Error('Offline');
      return { ok: true, json: async () => ({ version: '0.5.3' }) };
    },
    reloadWhenIdle: (_, prepare) => prepare(),
  });
  await new Promise(resolve => setImmediate(resolve));
  offline = true;
  await button.click();
  assert.equal(installs, 0);
  assert.match(status.textContent, /无法检查/);
  assert.deepEqual(tabsOpened, []);
});

for (const [os, updateUrl] of [['linux', undefined], ['win', nativeFeed]]) {
  test(`does not request native access for ${updateUrl ? 'managed' : os} installations`, async t => {
    let prompts = 0;
    const { button, tabsOpened } = mountBadge(t, {
      updateUrl, runtimeOptions: { async getPlatformInfo() { return { os }; } },
      permissions: { async request() { prompts++; return true; } },
    });
    await new Promise(resolve => setImmediate(resolve));
    await button.click();
    assert.equal(prompts, 0);
    assert.deepEqual(tabsOpened, [nextZip]);
  });
}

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

for (const os of ['win', 'mac']) {
  test(os + ' reconnects to a matching helper after upgrade and uses it again without a new prompt', async t => {
    const key = updateModule.localUpdateReceipt;
    const stored = { [key]: '0.5.24' };
    const operations = [];
    let prompts = 0;
    const { button, status } = mountBadge(t, {
      installed: '0.5.24', published: '0.5.25',
      permissions: { contains: async () => true, request: async () => { prompts++; return false; } },
      runtimeOptions: {
        id: 'a'.repeat(32), getPlatformInfo: async () => ({ os }),
        async sendNativeMessage(host, message) {
          assert.equal(host, updateModule.LOCAL_UPDATE_HOST);
          operations.push(message.operation);
          if (message.operation === 'install') return { ok: true, version: message.version };
          return { ok: true, version: '0.5.24', location: 'applications' };
        },
      },
      storage: { get: async () => stored, remove: async name => { delete stored[name]; },
        set: async values => { Object.assign(stored, values); } },
      reloadWhenIdle: (_, prepare) => prepare(),
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(status.textContent, /已更新到 v0\.5\.24.*助手已连接/);
    assert.deepEqual(stored, {});
    assert.deepEqual(operations, os === 'win' ? ['status'] : ['status', 'macLocation']);
    await button.click();
    assert.equal(prompts, 0);
    assert.equal(operations.at(-1), 'install');
    assert.equal(stored[key], '0.5.25');
  });
}

test('post-update never claims a different version is bound and can recheck from the badge', async t => {
  let version = '0.5.23';
  const { status, button } = mountBadge(t, {
    installed: '0.5.24', published: '0.5.24',
    permissions: { contains: async () => true, request: async () => false },
    runtimeOptions: { getPlatformInfo: async () => ({ os: 'win' }),
      sendNativeMessage: async (_host, command) => ({ ok: command.operation === 'status', version }) },
    storage: { get: async () => ({ [updateModule.localUpdateReceipt]: '0.5.24' }), remove: async () => {} },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /版本不一致/);
  assert.doesNotMatch(status.textContent, /已连接/);
  version = '0.5.24';
  await button.click();
  assert.match(status.textContent, /已连接/);
});

test('missing post-update permission only prompts on a version click and does not start an installation', async t => {
  const events = [];
  const { status, button } = mountBadge(t, {
    installed: '0.5.24', published: '0.5.24',
    permissions: { contains: async () => false, request: async () => { events.push('prompt'); return true; } },
    runtimeOptions: { getPlatformInfo: async () => ({ os: 'win' }),
      async sendNativeMessage(_host, command) { events.push(command.operation); return { ok: true, version: '0.5.24' }; } },
    storage: { get: async () => ({ [updateModule.localUpdateReceipt]: '0.5.24' }), remove: async () => {} },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, []);
  assert.match(status.textContent, /点击版本号.*授权/);
  await button.click();
  assert.deepEqual(events, ['prompt', 'status']);
  assert.match(status.textContent, /助手已连接/);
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

test('a version click bypasses cached feeds without changing host or sending credentials', async t => {
  const requests = [];
  const { button, tabsOpened } = mountBadge(t, {
    async request(url, options) {
      requests.push([url, options]);
      return { ok: true, json: async () => ({ version: url === RELEASE_MANIFEST ? '0.5.2' : '0.5.3' }) };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  await button.click();
  assert.equal(requests.length, 2);
  assert.equal(requests[0][0], RELEASE_MANIFEST);
  const [url, options] = requests[1];
  assert.equal(url.split('?')[0], RELEASE_MANIFEST);
  assert.match(new URL(url).search, /^\?check=\d+$/);
  assert.equal(options.cache, 'no-store');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(tabsOpened, [nextZip]);
});

test('a late background response cannot replace a manual check or start a second update', async t => {
  const background = Promise.withResolvers();
  const response = version => ({ ok: true, json: async () => ({ version }) });
  let calls = 0;
  const { button, tabsOpened } = mountBadge(t, {
    request: async () => ++calls === 1 ? background.promise : response('0.5.3'),
  });
  const manual = button.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.deepEqual(tabsOpened, [nextZip]);
  background.resolve(response('0.5.2'));
  await manual;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.dataset.updateAvailable, 'true');
  assert.deepEqual(tabsOpened, [nextZip]);
});
