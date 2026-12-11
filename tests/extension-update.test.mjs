import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableUpdate, checkForUpdate, RELEASE_MANIFEST } from '../extension-update.mjs';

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
