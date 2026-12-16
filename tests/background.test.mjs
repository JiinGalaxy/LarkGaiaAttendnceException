import assert from 'node:assert/strict';
import test from 'node:test';

test('toolbar opens the attendance app, or the exception workbench bound to a WE-Time tab', async () => {
  const opened = [];
  const focused = [];
  let onClick;
  let existing = [];
  const listener = { addListener() {} };
  globalThis.chrome = {
    action: { onClicked: { addListener: handler => { onClick = handler; } }, setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
    runtime: { getURL: path => `extension-test/${path}`, getManifest: () => ({ version: '1.0.0', name: 'x' }), onInstalled: listener, onStartup: listener, onMessage: listener },
    storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: listener },
    tabs: { create: async options => { opened.push(options); }, query: async () => existing, update: async id => { focused.push(id); } },
    windows: { update: async () => {} },
  };
  try {
    await import('../background.mjs');
    await onClick({ id: 16, windowId: 7, url: 'https://feishu30.gaiaworkforce.com/#/my-forms' });
    await onClick({ id: 17, windowId: 7, url: 'https://example.test/' });
    existing = [{ id: 30, windowId: 2 }];
    await onClick({ id: 18, windowId: 7, url: 'https://example.test/' });
    assert.deepEqual(opened, [
      { url: 'extension-test/dashboard.html?source=16', active: true, windowId: 7 },
      { url: 'extension-test/app.html', active: true, windowId: 7 },
    ]);
    assert.deepEqual(focused, [30]);
  } finally {
    delete globalThis.chrome;
  }
});