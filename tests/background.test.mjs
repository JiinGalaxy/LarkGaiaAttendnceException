import assert from 'node:assert/strict';
import test from 'node:test';

test('toolbar always opens the workbench and passes a trusted WE-Time source only when one is present', async () => {
  const opened = [];
  let onClick;
  globalThis.chrome = {
    action: { onClicked: { addListener: handler => { onClick = handler; } } },
    runtime: { getURL: path => `extension-test/${path}` },
    tabs: { create: async options => { opened.push(options); } },
  };
  try {
    await import('../background.mjs');
    await onClick({ id: 16, windowId: 7, url: 'https://feishu30.gaiaworkforce.com/#/my-forms' });
    await onClick({ id: 17, windowId: 7, url: 'https://example.test/' });
    await onClick({ windowId: 7, url: 'https://feishu30.gaiaworkforce.com/' });
    assert.deepEqual(opened, [
      { url: 'extension-test/dashboard.html?source=16', active: true, windowId: 7 },
      { url: 'extension-test/dashboard.html', active: true, windowId: 7 },
      { url: 'extension-test/dashboard.html', active: true, windowId: 7 },
    ]);
  } finally {
    delete globalThis.chrome;
  }
});

test('only restores a missing Windows or Mac workbench for the exact local upgrade receipt', async () => {
  const opened = [];
  let onInstalled, os = 'mac', version = '0.5.21', contexts = [], managed = false;
  globalThis.chrome = {
    action: { onClicked: { addListener() {} } },
    runtime: {
      onInstalled: { addListener(handler) { onInstalled = handler; } },
      getManifest: () => ({ version: '0.5.21', update_url: managed ? 'managed' : undefined }),
      getPlatformInfo: async () => ({ os }), getContexts: async () => contexts,
      getURL: path => 'extension-test/' + path,
    },
    storage: { local: { get: async () => ({ 'aeoms-local-update-receipt': version }) } },
    tabs: { create: async options => { opened.push(options); } },
  };
  try {
    await import('../background.mjs?migration');
    const update = () => onInstalled({ reason: 'update' });
    await onInstalled({ reason: 'install' });
    contexts = [{ documentUrl: 'extension-test/dashboard.html?source=10' }];
    await update();
    contexts = [];
    version = '0.5.19';
    await update();
    version = '0.5.21';
    os = 'linux';
    await update();
    os = 'mac';
    managed = true;
    await update();
    managed = false;
    assert.deepEqual(opened, []);
    await update();
    assert.deepEqual(opened, [{ url: 'extension-test/dashboard.html' }]);
    os = 'win';
    await update();
    assert.equal(opened.length, 2);
  } finally {
    delete globalThis.chrome;
  }
});
