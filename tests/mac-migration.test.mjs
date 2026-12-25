import assert from 'node:assert/strict';
import test from 'node:test';
import { macLocation, showMacMigration } from '../mac-migration.mjs';

const release = 'https://github.com/JiinGalaxy/LarkGaiaAttendnceException/releases/download/v0.5.21';

function open(location, fail = false) {
  const opened = [];
  let close;
  const dialog = {
    showModal() { this.open = true; },
    addEventListener(event, fn) { if (event === 'close') close = fn; },
  };
  const elements = new Map([['mac-migration', dialog]]);
  const doc = { getElementById(key) {
    if (!elements.has(key)) elements.set(key, {});
    return elements.get(key);
  } };
  const browser = {
    runtime: { id: 'b'.repeat(32) },
    tabs: { async create({ url }) {
      if (fail) { fail = false; throw Error('blocked'); }
      opened.push(url);
    } },
  };
  const done = showMacMigration({ location, release }, doc, browser);
  return {
    opened, field: key => elements.get('migration-' + key),
    finish(value) { dialog.returnValue = value; close(); return done; },
  };
}

test('known legacy Mac requests just the versioned migration package and waits for native setup', async () => {
  const ui = open('legacy');
  await Promise.resolve();
  assert.deepEqual(ui.opened, [release + '/AEOMS-Migrate.pkg']);
  assert.equal(ui.field('current').hidden, true);
  assert.equal(ui.field('setup').href, release + '/AEOMS-Setup.pkg');
  assert.match(ui.field('result').textContent, /已请求下载/);
  assert.equal(await ui.finish('later'), 'download');
});

test('old helper location check never downloads before selection and can open the exact extension details', async () => {
  const ui = open('unknown');
  assert.deepEqual(ui.opened, []);
  assert.equal(ui.field('current').hidden, false);
  await ui.field('details').onclick();
  assert.deepEqual(ui.opened, ['chrome://extensions/?id=' + 'b'.repeat(32)]);
  assert.equal(await ui.finish('current'), 'current');
});

test('download failure can be retried and is never a migration receipt', async () => {
  const ui = open('unknown', true);
  await ui.field('start').onclick();
  assert.deepEqual(ui.opened, []);
  assert.match(ui.field('result').textContent, /未能/);
  assert.equal(ui.field('start').disabled, false);
  await ui.field('start').onclick();
  assert.deepEqual(ui.opened, [release + '/AEOMS-Migrate.pkg']);
  assert.equal(await ui.finish(''), 'download');
});

test('a stale confirmation cannot shadow another ID or override verified location or a binding error', async () => {
  const runtime = { id: 'a'.repeat(32) };
  const storage = { async get(key) { return { [key]: 'b'.repeat(32) }; } };
  const unknown = async () => ({ ok: false, code: 'INVALID_REQUEST' });
  assert.equal(await macLocation(runtime, storage, unknown), 'unknown');
  runtime.id = 'b'.repeat(32);
  assert.equal(await macLocation(runtime, storage, unknown), 'applications');
  assert.equal(await macLocation(runtime, storage, async () => ({ ok: true, location: 'legacy' })), 'legacy');
  await assert.rejects(macLocation(runtime, storage, async () => ({ ok: false, code: 'BINDING_MISMATCH' })));
});
