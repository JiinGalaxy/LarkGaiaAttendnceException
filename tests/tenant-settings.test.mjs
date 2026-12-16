import assert from 'node:assert/strict';
import test from 'node:test';
import { getTenantSettings, saveTenantSettings } from '../tenant-settings.mjs';
import { tenant } from './tenant-fixture.mjs';

function useStorage(t, entries) {
  globalThis.chrome = { storage: { local: {
    get: async key => Object.hasOwn(entries, key) ? { [key]: entries[key] } : {},
    set: async next => Object.assign(entries, next),
  } } };
  t.after(() => { delete globalThis.chrome; });
}

test('the bundled tenant applies before any save and a local override is stored', async t => {
  const entries = {};
  useStorage(t, entries);
  assert.deepEqual(await getTenantSettings(), { companyCode: 'goodwe', appId: 'cli_a6c86b7482e1900c' });
  assert.deepEqual(entries, {});
  assert.equal(await saveTenantSettings({ companyCode: ' ' + tenant.companyCode + ' ', appId: tenant.appId }), true);
  assert.deepEqual(await getTenantSettings(), tenant);
  assert.deepEqual(entries, { weTimeTenant: tenant });
});
test('upgrades keep the saved tenant and reject attempts to save incomplete settings', async t => {
  useStorage(t, { weTimeTenant: tenant });
  assert.deepEqual(await getTenantSettings(), tenant);
  assert.equal(await saveTenantSettings({ companyCode: 'bad company', appId: tenant.appId }), false);
  assert.equal(await saveTenantSettings({ companyCode: tenant.companyCode }), false);
  assert.deepEqual(await getTenantSettings(), tenant);
});

test('storage errors and explicit null values do not silently switch to the bundled tenant', async t => {
  useStorage(t, { weTimeTenant: null });
  assert.equal(await getTenantSettings(), null);
  chrome.storage.local.get = async () => { throw new Error('unavailable'); };
  await assert.rejects(getTenantSettings(), /unavailable/);
});
