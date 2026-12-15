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

test('connection settings show the bundled identifiers before any save and allow a local override', async t => {
  const entries = {};
  useStorage(t, entries);
  let submit;
  const elements = {
    'tenant-form': { addEventListener(type, fn) { if (type === 'submit') submit = fn; } },
    'company-code': { value: '' }, 'app-id': { value: '' }, message: {},
  };
  globalThis.document = { getElementById: id => elements[id] };
  t.after(() => { delete globalThis.document; });
  await import('../options.mjs');
  assert.equal(elements['company-code'].value, 'goodwe');
  assert.equal(elements['app-id'].value, 'cli_a6c86b7482e1900c');
  assert.deepEqual(entries, {});
  elements['company-code'].value = ' ' + tenant.companyCode + ' ';
  elements['app-id'].value = tenant.appId;
  await submit({ preventDefault() {} });
  assert.deepEqual(await getTenantSettings(), tenant);
  assert.deepEqual(entries, { weTimeTenant: tenant });
  assert.match(elements.message.textContent, /返回工作台/);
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
