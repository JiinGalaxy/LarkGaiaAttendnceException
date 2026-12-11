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
