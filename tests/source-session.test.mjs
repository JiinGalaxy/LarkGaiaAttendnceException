import { tenant, tenantStorage, tenantUrl } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { buildWeTimeLoginUrl } from '../routes.mjs';
import { checkWeTimeLogin, findSource, openLogin, refreshSleepingSource, requestSourceAccess, runInSource, showPunchCorrectionDraft } from '../source-session.mjs';

const host = 'https://feishu30.gaiaworkforce.com';
const route = tenantUrl('#/work');
const originPattern = host + '/*';
const dashboard = { id: 1, windowId: 1, active: true };
const task = () => ({ ok: true });

function installChrome(t, tabValues, {
  focused = 1,
  hostGranted = true,
  storage = tenantStorage,
  execute = async () => [{ result: task() }],
} = {}) {
  const values = new Map([[1, { ...dashboard }], ...tabValues.map(tab => [tab.id, { ...tab }])]);
  const calls = [];
  function get(id) {
    const tab = values.get(id);
    if (!tab) throw new Error('missing tab');
    return { ...tab };
  }
  function select(id) {
    const { windowId } = get(id);
    for (const tab of values.values()) {
      if (tab.windowId === windowId) tab.active = tab.id === id;
    }
  }
  globalThis.chrome = {
    storage,
    tabs: {
      get: async id => get(id),
      getCurrent: async () => get(1),
      query: async details => {
        calls.push(['query', details]);
        return [...values.values()].map(tab => ({ ...tab }));
      },
      update: async (id, options) => {
        calls.push(['update', id, options]);
        if (options.active) select(id);
        return get(id);
      },
      create: async options => {
        calls.push(['create', options]);
        return { id: 30 };
      },
    },
    windows: {
      get: async id => ({ id, focused: id === focused }),
      update: async (id, options) => {
        calls.push(['focus', id, options]);
        if (options.focused) focused = id;
      },
    },
    permissions: {
      contains: async ({ origins }) => {
        assert.deepEqual(origins, [originPattern]);
        return hostGranted;
      },
      request: async options => {
        calls.push(['permission', options]);
        return true;
      },
    },
    scripting: {
      executeScript: async details => {
        calls.push(['execute', details]);
        return execute(details, { values, select, blurTo: id => { focused = id; } });
      },
    },
  };
  t.after(() => { delete globalThis.chrome; });
  return calls;
}

function installVisibility(t, visibilityState) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const page = { visibilityState };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  return page;
}

test('finds only WE-Time application tabs and prefers the selected source or dashboard window', async t => {
  const calls = installChrome(t, [
    { id: 2, windowId: 1, url: host + '/#/' },
    { id: 3, windowId: 2, url: 'https://feishu30.gaiaworkforce.com.example.test/#/work' },
    { id: 4, windowId: 2, url: route, active: true, lastAccessed: 900 },
    { id: 5, windowId: 1, url: route, lastAccessed: 100 },
    { id: 6, windowId: 1, url: route, lastAccessed: 200, pendingUrl: 'https://example.test/' },
  ]);

  assert.equal((await findSource(4)).id, 4);
  assert.equal((await findSource()).id, 5);
  assert.equal((await findSource(2)).id, 5);
  assert.deepEqual(await findSource(4), { id: 4, windowId: 2 });
  assert.deepEqual(calls, [['query', { url: originPattern }], ['query', { url: originPattern }]]);
});

test('returns no source for bare H5 shell, discarded page, or another host', async t => {
  installChrome(t, [
    { id: 2, windowId: 1, url: host + '/' },
    { id: 3, windowId: 1, url: route, discarded: true },
    { id: 4, windowId: 1, url: 'https://example.test/#/work' },
  ]);
  assert.equal(await findSource(8), null);
});

test('includes a discarded WE-Time tab only when explicit refresh asks for it', async t => {
  installChrome(t, [{ id: 2, windowId: 1, url: route, discarded: true }]);
  assert.equal(await findSource(2), null);
  assert.deepEqual(await findSource(2, { includeDiscarded: true }), { id: 2, windowId: 1 });
  assert.deepEqual(await findSource(undefined, { includeDiscarded: true }), { id: 2, windowId: 1 });
});

test('manual recovery preserves a frozen form draft', async t => {
  const draftUrl = new URL(route);
  draftUrl.hash = '#/request-leave';
  const calls = installChrome(t, [{ id: 2, windowId: 1, url: draftUrl.href, frozen: true }]);
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: async (_name, _options, callback) => callback({}) } },
  });
  t.after(() => {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
  });
  chrome.tabs.reload = async id => { calls.push(['reload', id]); };
  assert.equal((await refreshSleepingSource({ id: 2, windowId: 1 })).error, 'DRAFT_OPEN');
  assert.deepEqual(calls, []);
});

test('skips global tab discovery before host grant while still accepting the toolbar-selected tab', async t => {
  const calls = installChrome(t, [{ id: 2, windowId: 1, url: route }], { hostGranted: false });
  assert.equal(await findSource(), null);
  assert.equal((await findSource(2)).id, 2);
  assert.deepEqual(calls, []);
});

test('requests only the WE-Time host and starts the verified OAuth entry explicitly', async t => {
  const calls = installChrome(t, []);
  assert.equal(await requestSourceAccess(), true);
  assert.deepEqual(await openLogin(), { id: 30 });
  assert.deepEqual(calls, [
    ['permission', { origins: [originPattern] }],
    ['create', { url: buildWeTimeLoginUrl(tenant), active: true }],
  ]);
});

test('can open the official login in the background', async t => {
  const calls = installChrome(t, []);
  assert.deepEqual(await openLogin({ active: false }), { id: 30 });
  assert.deepEqual(calls, [['create', { url: buildWeTimeLoginUrl(tenant), active: false }]]);
});

test('recognizes a signed-in WE-Time homepage only after the account greeting loads', async () => {
  for (const [greeting, schedule, expected] of [
    ['Hi,', true, false],
    ['Hi, Example', false, false],
    ['Hi, Example', true, true],
    ['你好，示例', true, true],
  ]) {
    let now = 0;
    const signedIn = await vm.runInNewContext(`(${checkWeTimeLogin})()`, {
      location: new URL(tenantUrl('#/dashboard')),
      document: {
        querySelector(selector) {
          if (selector === '.header .welcome') return { textContent: greeting, getClientRects: () => [{}] };
          if (selector === '.layout-sticky-header-bd .my-schedule' && schedule) return {};
          return null;
        },
      },
      Date: { now: () => now },
      setTimeout(callback, delay) { now += delay; queueMicrotask(callback); },
    });
    assert.equal(signedIn, expected);
  }
});

test('runs a task in an inactive source without changing the selected tab or window', async t => {
  const source = { id: 2, windowId: 2, url: route, active: false };
  const calls = installChrome(t, [source], { execute: async (_details, { values }) => {
    assert.equal(values.get(1).active, true);
    assert.equal(values.get(2).active, false);
    return [{ result: { error: 'DRAFT_OPEN' } }];
  } });
  assert.deepEqual(await runInSource(source, task, ['arg'], { background: true }), { error: 'DRAFT_OPEN' });
  assert.deepEqual(calls, [['execute', { target: { tabId: 2 }, func: task, args: ['arg'] }]]);
});

test('continues an opted-in background read after the user leaves the workbench', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false };
  const calls = installChrome(t, [source, { id: 3, windowId: 1 }], {
    execute: async (_details, { select, blurTo }) => {
      select(3);
      blurTo(2);
      return [{ result: { records: [] } }];
    },
  });

  assert.deepEqual(await runInSource(source, task, [], { background: true }), { records: [] });
  assert.deepEqual(await runInSource(source, task, [], { background: true, allowInactiveRead: true }), { records: [] });
  assert.deepEqual(calls, Array(2).fill(['execute', { target: { tabId: 2 }, func: task, args: [] }]));
});

test('keeps the active-workbench guard for default background and foreground operations', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false };
  const calls = installChrome(t, [source, { id: 3, windowId: 1 }]);
  await chrome.tabs.update(3, { active: true });
  await assert.rejects(runInSource(source, task, [], { background: true }), { code: 'WORKBENCH_INACTIVE' });
  await assert.rejects(runInSource(source, task, [], { allowInactiveRead: true }), { code: 'WORKBENCH_INACTIVE' });
  assert.deepEqual(calls, [['update', 3, { active: true }]]);
});

test('allows an opted-in visible split-view workbench without activating either tab or window', async t => {
  const source = { id: 2, windowId: 2, url: route, active: false };
  const calls = installChrome(t, [{ ...dashboard, active: false }, source], { focused: 3 });
  installVisibility(t, 'visible');
  await assert.rejects(runInSource(source, task, [], { background: true }), { code: 'WORKBENCH_INACTIVE' });
  await assert.rejects(runInSource(source, task, [], { allowVisibleWorkbench: true }), { code: 'WORKBENCH_INACTIVE' });
  assert.deepEqual(await runInSource(source, task, ['arg'], {
    background: true, allowVisibleWorkbench: true,
  }), { ok: true });
  assert.deepEqual(calls, [['execute', { target: { tabId: 2 }, func: task, args: ['arg'] }]]);
});

test('rejects hidden or unexpected visibility for the opted-in background operation', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false };
  const calls = installChrome(t, [source]);
  const page = installVisibility(t, 'hidden');
  const options = { background: true, allowVisibleWorkbench: true };
  await assert.rejects(runInSource(source, task, [], options), { code: 'WORKBENCH_INACTIVE' });
  page.visibilityState = 'prerender';
  await assert.rejects(runInSource(source, task, [], options), { code: 'WORKBENCH_INACTIVE' });
  page.visibilityState = undefined;
  await assert.rejects(runInSource(source, task, [], options), { code: 'WORKBENCH_INACTIVE' });
  assert.deepEqual(calls, []);
});

test('rechecks workbench identity and visibility immediately before the opted-in background operation', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false };
  const calls = installChrome(t, [source]);
  const page = installVisibility(t, 'visible');
  const getCurrent = chrome.tabs.getCurrent;
  const options = { background: true, allowVisibleWorkbench: true };
  for (const changed of [{ id: 3 }, { windowId: 3 }, null]) {
    let checks = 0;
    chrome.tabs.getCurrent = async () => {
      const tab = await getCurrent();
      if (++checks === 1) return tab;
      if (!changed) page.visibilityState = 'hidden';
      return { ...tab, ...changed };
    };
    await assert.rejects(runInSource(source, task, [], options), { code: 'WORKBENCH_INACTIVE' });
    assert.equal(checks, 2);
  }
  assert.deepEqual(calls, []);
});

test('still rejects a source changed after preflight when the opted-in workbench stays visible', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false };
  const calls = installChrome(t, [source]);
  installVisibility(t, 'visible');
  const getTab = chrome.tabs.get;
  let checks = 0;
  chrome.tabs.get = async id => {
    const tab = await getTab(id);
    return id === source.id && ++checks === 2 ? { ...tab, url: 'https://example.test/' } : tab;
  };
  await assert.rejects(runInSource(source, task, [], {
    background: true, allowVisibleWorkbench: true,
  }), { code: 'SOURCE_UNAVAILABLE' });
  assert.deepEqual(calls, []);
});

test('reports browser execution failure without exposing the raw error', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false };
  const raw = 'private browser error from the injected page';
  const calls = installChrome(t, [source], { execute: async () => { throw new Error(raw); } });
  await assert.rejects(runInSource(source, task, [], { background: true, allowInactiveRead: true }), error => {
    assert.equal(error.code, 'SOURCE_EXECUTION_FAILED');
    assert.match(error.message, /WE-Time/);
    assert.doesNotMatch(error.message, /private browser error/);
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.deepEqual(calls, [['execute', { target: { tabId: 2 }, func: task, args: [] }]]);
});

test('rejects a bound source that moved to another window before the next read', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false };
  const calls = installChrome(t, [{ ...source, windowId: 2 }]);
  await assert.rejects(runInSource(source, task, [], { background: true, allowInactiveRead: true }), {
    code: 'SOURCE_UNAVAILABLE',
  });
  assert.deepEqual(calls, []);
});

test('does not inject into a sleeping source when working in the background', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false, frozen: true };
  const calls = installChrome(t, [source]);
  const result = await runInSource(source, task, [], { background: true });
  assert.equal(result.error, 'SOURCE_SLEEPING');
  assert.match(result.message, /休眠/);
  assert.deepEqual(calls, []);
});

test('keeps an open punch correction draft intact during workbench background reads', async t => {
  const source = { id: 2, windowId: 1, url: tenantUrl('#/request-exception') };
  const calls = installChrome(t, [source]);
  const result = await runInSource(source, task, [], { background: true });
  assert.equal(result.error, 'DRAFT_OPEN');
  assert.equal(calls.length, 0);
});

test('only activates the original WE-Time tab while its single-punch draft is still open', async t => {
  const draft = { id: 2, windowId: 2, url: tenantUrl('#/request-exception') };
  const list = { id: 3, windowId: 1, url: route };
  const redirected = { ...draft, id: 4, pendingUrl: route };
  const calls = installChrome(t, [draft, list, redirected]);
  assert.equal(await showPunchCorrectionDraft({ id: 2, windowId: 1 }), false);
  assert.equal(await showPunchCorrectionDraft(list), false);
  assert.equal(await showPunchCorrectionDraft(redirected), false);
  assert.equal(await showPunchCorrectionDraft(draft), true);
  assert.deepEqual(calls, [['update', 2, { active: true }], ['focus', 2, { focused: true }]]);
});

test('activates the verified source for injection and restores the dashboard after reads', async t => {
  const source = { id: 2, windowId: 2, url: route, active: true };
  const calls = installChrome(t, [source]);
  assert.deepEqual(await runInSource(source, task, ['arg']), { ok: true });
  assert.deepEqual(calls, [
    ['focus', 2, { focused: true }],
    ['execute', { target: { tabId: 2 }, func: task, args: ['arg'] }],
    ['focus', 1, { focused: true }],
  ]);
});

test('leaves a successful staged official action visible and returns on failed staging', async t => {
  const source = { id: 2, windowId: 1, url: route, active: false };
  let failed = false;
  const calls = installChrome(t, [source], { execute: async () => {
    if (!failed) {
      failed = true;
      return [{ result: { ok: true } }];
    }
    return [{ result: { error: 'INCOMPLETE' } }];
  } });
  assert.deepEqual(await runInSource(source, task, [], { returnToDashboard: false }), { ok: true });
  assert.deepEqual(calls.map(call => [call[0], call[1]?.target?.tabId ?? call[1]]), [['update', 2], ['execute', 2]]);

  await chrome.tabs.update(1, { active: true });
  assert.deepEqual(await runInSource(source, task, [], { returnToDashboard: false }), { error: 'INCOMPLETE' });
  assert.deepEqual(calls.at(-1), ['update', 1, { active: true }]);
});

test('does not inject after the selected source navigates away', async t => {
  const calls = installChrome(t, [{ id: 2, windowId: 1, url: 'https://example.test/#/work' }]);
  await assert.rejects(runInSource({ id: 2, url: route }, task), { code: 'SOURCE_UNAVAILABLE', message: /WE-Time/ });
  assert.deepEqual(calls, []);
});

test('does not steal focus after the user switches tabs during a read', async t => {
  const source = { id: 2, windowId: 1, url: route };
  const calls = installChrome(t, [source, { id: 3, windowId: 1 }], {
    execute: async (_details, { select }) => {
      select(3);
      return [{ result: { rows: [] } }];
    },
  });
  assert.deepEqual(await runInSource(source, task), { rows: [] });
  assert.deepEqual(calls.filter(call => call[0] === 'update'), [['update', 2, { active: true }]]);
});

test('leaves the first collection foreground while a second read reports busy', async t => {
  const source = { id: 2, windowId: 1, url: route };
  const calls = installChrome(t, [source], { execute: async () => [{ result: { error: 'BUSY' } }] });
  assert.deepEqual(await runInSource(source, task), { error: 'BUSY' });
  assert.deepEqual(calls.filter(call => call[0] === 'update'), [['update', 2, { active: true }]]);
});

test('a fresh install opens GoodWe sign-in and accepts only a matching WE-Time session', async t => {
  const destination = host + '/?companyCode=goodwe&appid=cli_a6c86b7482e1900c';
  const calls = installChrome(t, [
    { id: 2, windowId: 1, url: route },
    { id: 3, windowId: 1, url: destination + '#/work' },
  ], { storage: { local: { get: async () => ({}) } } });
  await openLogin();
  const login = new URL(calls[0][1].url);
  assert.equal(login.origin, 'https://open.feishu.cn');
  assert.equal(login.searchParams.get('app_id'), 'cli_a6c86b7482e1900c');
  assert.equal(login.searchParams.get('redirect_uri'), destination);
  assert.equal(login.searchParams.has('code'), false);
  assert.deepEqual(await findSource(2), { id: 3, windowId: 1 });
  await assert.rejects(runInSource({ id: 2, windowId: 1 }, task), { code: 'SOURCE_UNAVAILABLE' });
  assert.equal(calls.some(([op]) => op === 'execute'), false);
});

test('invalid saved settings block sign-in and injection instead of switching tenants', async t => {
  const storage = { local: { get: async key => ({ [key]: { companyCode: 'other', appId: '' } }) } };
  const calls = installChrome(t, [{ id: 2, windowId: 1, url: route }], { storage });
  assert.equal(await findSource(2), null);
  await assert.rejects(openLogin(), { code: 'CONFIGURATION_REQUIRED' });
  await assert.rejects(runInSource({ id: 2, windowId: 1 }, task), { code: 'CONFIGURATION_REQUIRED' });
  assert.deepEqual(calls, []);
});

test('rejects a source for another tenant before sending any request', async t => {
  const url = new URL(route);
  url.searchParams.set('companyCode', 'another-tenant');
  const calls = installChrome(t, [{ id: 2, windowId: 1, url: url.href }]);
  await assert.rejects(runInSource({ id: 2, windowId: 1 }, task), { code: 'SOURCE_UNAVAILABLE' });
  assert.deepEqual(calls, []);
});

test('binds the injected API operation to the configured company', async t => {
  const source = { id: 2, windowId: 1, url: route };
  const calls = installChrome(t, [source]);
  const command = { operation: 'settings' };
  await runInSource(source, task, [command], { world: 'MAIN', background: true });
  assert.deepEqual(calls, [['execute', {
    target: { tabId: 2 }, func: task, args: [command, tenant.companyCode], world: 'MAIN',
  }]]);
});
