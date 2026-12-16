import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDayInputs, currentPeriod, monthPeriod, normalizePeriods, summaryRow } from '../src/core/attendance-records.mjs';
import { analyze, createStore, fetchPeriod, loadRules, saveOverride, saveRules, cachePeriod, cachedPeriods } from '../src/core/attendance-service.mjs';
import { DEFAULT_RULES } from '../src/core/overtime-rules.mjs';
import { toCsv } from '../src/core/export.mjs';
import { createSource } from '../src/bridge/source.mjs';

function memoryArea() {
  const data = {};
  return {
    data,
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(values) { Object.assign(data, structuredClone(values)); },
  };
}

test('periods are normalized and the current one is selected', () => {
  const periods = normalizePeriods({ periods: [
    { periodNumber: '1', startDate: '2026-11-26', endDate: '2026-12-25' },
    { periodNumber: 2, startDate: '2026-10-26T00:00:00', endDate: '2026-11-25' },
    { periodNumber: 3, startDate: 'bad', endDate: '2026-11-25' },
  ] });
  assert.equal(periods.length, 2);
  assert.equal(currentPeriod(periods, '2026-12-16').number, 1);
  assert.deepEqual(monthPeriod('2026-02-10'), { number: 0, start: '2026-02-01', end: '2026-02-28', label: '2026 年 2 月' });
});

test('summary rows parse times, overnight clock-out and exception codes', () => {
  const row = summaryRow({ CALENDARDATE: '2026-12-01T00:00:00', TimeFrom: '08:20', TimeTo: '01:10', FromType: '', ToType: 'G', ClassName: '常白班' });
  assert.deepEqual(row.punches, [500, 1440 + 70]);
  assert.deepEqual(row.exceptions, ['早退']);
  assert.equal(row.shift, '常白班');
});

test('raw records win over the summary and early-morning punches close the previous day', () => {
  const inputs = buildDayInputs({ start: '2026-12-01', end: '2026-12-02' }, {
    summary: [{ CALENDARDATE: '2026-12-01', TimeFrom: '08:30', TimeTo: '18:00' }],
    raw: {
      '2026-12-01': [{ punchDateTime: '2026-12-01 08:21:10' }, { punchDateTime: '2026-12-01 12:01:00' }, { punchDateTime: '2026-12-01 23:40:00' }],
      '2026-12-02': [{ punchDateTime: '2026-12-02 01:15:00' }, { punchDateTime: '2026-12-02 09:40:00' }, { punchDateTime: '2026-12-02 19:30:00' }],
    },
  });
  assert.deepEqual(inputs[0].punches, [501, 721, 1420, 1440 + 75]);
  assert.equal(inputs[0].source, 'raw');
  assert.deepEqual(inputs[1].punches, [580, 1170]);
});

test('manual overrides replace punches and day type', () => {
  const [input] = buildDayInputs({ start: '2026-12-05', end: '2026-12-05' }, {
    overrides: { '2026-12-05': { punches: [540, 1080], dayType: 'workday', note: '补班' } },
  });
  assert.equal(input.source, 'manual');
  assert.equal(input.dayType, 'workday');
  assert.equal(input.note, '补班');
});

test('rules and overrides persist through the store', async () => {
  const store = createStore(memoryArea());
  assert.equal((await loadRules(store)).tiers.length, 2);
  await saveRules(store, { ...DEFAULT_RULES, roundingMinutes: 60 });
  assert.equal((await loadRules(store)).roundingMinutes, 60);
  await saveOverride(store, '2026-12-01', { excluded: true });
  assert.deepEqual(await saveOverride(store, '2026-12-01', null), {});
});

function fakeSource(responses) {
  const calls = [];
  return {
    calls,
    async run(command) {
      calls.push(command);
      const response = responses[command.op];
      if (response instanceof Error) throw response;
      return { ok: true, data: typeof response === 'function' ? response(command) : response };
    },
  };
}

test('fetchPeriod reads periods, summary and raw punches then analyze computes overtime', async () => {
  const source = fakeSource({
    probe: { companyCode: 'goodwe', name: '张三' },
    periods: { periods: [{ periodNumber: 1, startDate: '2026-12-01', endDate: '2026-12-31' }] },
    'punch-summary': [{ CALENDARDATE: '2026-12-01', TimeFrom: '08:25', TimeTo: '20:00' }],
    'punch-days': ({ dates }) => ({ days: Object.fromEntries(dates.filter(date => date === '2026-12-02')
      .map(date => [date, [{ punchDateTime: date + ' 08:45:00' }, { punchDateTime: date + ' 21:00:00' }]])), errors: {}, unread: [] }),
    statistics: [{ attendanceName: '平时加班', attendanceCount: '3', attendanceUnit: '小时' }],
  });
  const now = new Date('2026-12-03T10:00:00+08:00');
  const data = await fetchPeriod(source, { now });
  assert.equal(data.period.start, '2026-12-01');
  assert.deepEqual(source.calls.find(call => call.op === 'punch-summary'), { op: 'punch-summary', beginDate: '2026-12-01', endDate: '2026-12-03' });
  const view = analyze(data, { rules: DEFAULT_RULES, now });
  assert.equal(view.days[0].overtime, 120);
  assert.equal(view.days[1].overtime, 120);
  assert.equal(view.summary.overtime, 240);
  assert.equal(view.days[2].status, 'pending');
  const csv = toCsv(view);
  assert.ok(csv.startsWith('\uFEFF日期,'));
  assert.ok(csv.includes('2026-12-01,周二,工作日,08:30,20:00,标准班次,18:00'));

  const store = createStore(memoryArea());
  await cachePeriod(store, data);
  assert.ok((await cachedPeriods(store))['2026-12-01']);
});

test('fetchPeriod falls back to a calendar month when periods fail', async () => {
  const source = fakeSource({
    probe: {}, periods: new Error('no periods'), 'punch-summary': [], 'punch-days': { days: {}, errors: {}, unread: [] }, statistics: [],
  });
  const data = await fetchPeriod(source, { now: new Date('2026-12-03T10:00:00+08:00') });
  assert.equal(data.period.start, '2026-12-01');
  assert.equal(data.period.end, '2026-12-31');
  assert.ok(data.warnings.some(warning => warning.includes('自然月')));
});

test('CSV cells are protected against formula injection', () => {
  const view = analyze({ period: { start: '2026-12-01', end: '2026-12-01' }, summary: [], raw: {} }, {
    rules: DEFAULT_RULES, overrides: { '2026-12-01': { note: '=HYPERLINK("x")' } }, now: new Date('2026-12-05T00:00:00+08:00'),
  });
  assert.ok(toCsv(view).includes(`"'=HYPERLINK(""x"")"`));
});

test('source runs the bridge in a usable WE-Time tab and reports missing tabs', async () => {
  const executed = [];
  let tabs = [{ id: 7, url: 'https://feishu30.gaiaworkforce.com/#/login', status: 'complete' }];
  const env = {
    permissions: { contains: async () => true },
    tabs: { query: async () => tabs, get: async id => tabs.find(tab => tab.id === id) },
    scripting: { executeScript: async ({ target, args }) => { executed.push([target.tabId, args[0].op, args[1]]); return [{ result: { ok: true, data: 'x' } }]; } },
  };
  const source = createSource({ env, tenant: async () => ({ companyCode: 'goodwe', appId: 'cli_abcdef' }) });
  await assert.rejects(source.run({ op: 'probe' }), error => error.code === 'NO_SOURCE');
  tabs = [{ id: 9, url: 'https://feishu30.gaiaworkforce.com/?companyCode=goodwe#/dashboard', status: 'complete' }];
  const result = await source.run({ op: 'probe' });
  assert.equal(result.tabId, 9);
  assert.deepEqual(executed, [[9, 'probe', 'goodwe']]);
});

function fakeEnv({ tabs, execute }) {
  const created = [];
  const env = {
    permissions: { contains: async () => true, request: async () => true },
    tabs: {
      query: async () => tabs(),
      get: async id => tabs().find(tab => tab.id === id) ?? created.find(tab => tab.id === id),
      create: async options => { const tab = { id: 50 + created.length, ...options }; created.push(tab); return tab; },
      update: async (id, options) => ({ id, ...options }),
      reload: async () => {},
      getCurrent: async () => ({ id: 1, windowId: 1 }),
    },
    windows: { update: async () => {} },
    scripting: { executeScript: execute },
  };
  return { env, created };
}

const tenantLoader = async () => ({ companyCode: 'goodwe', appId: 'cli_abcdef' });
const fast = { executeTimeout: 30, loginWait: 400, poll: 5 };

test('an interactive connect with no WE-Time tab opens the Feishu login in front and waits for it', async () => {
  let open = [];
  const { env, created } = fakeEnv({
    tabs: () => open,
    execute: async () => [{ result: { ok: true, data: 'ready' } }],
  });
  const source = createSource({ env, tenant: tenantLoader, timing: fast });
  const statuses = [];
  const pending = source.run({ op: 'probe' }, { interactive: true, onStatus: message => statuses.push(message) });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(created.length, 1);
  assert.equal(created[0].active, true);
  assert.match(created[0].url, /open\.feishu\.cn/);
  open = [{ id: 50, url: 'https://feishu30.gaiaworkforce.com/?companyCode=goodwe#/dashboard', status: 'complete' }];
  assert.equal((await pending).tabId, 50);
  assert.ok(statuses.some(message => message.includes('飞书登录')));
});

test('a hung page does not freeze the workbench: execution times out and a passive read fails', async () => {
  const { env } = fakeEnv({
    tabs: () => [{ id: 9, url: 'https://feishu30.gaiaworkforce.com/#/dashboard', status: 'complete' }],
    execute: () => new Promise(() => {}),
  });
  const source = createSource({ env, tenant: tenantLoader, timing: fast });
  const started = Date.now();
  await assert.rejects(source.run({ op: 'probe' }, { timeout: 300 }), error => error.code === 'EXECUTE_TIMEOUT');
  assert.ok(Date.now() - started < 2000);
});

test('an expired session opens the login when interactive and fails fast otherwise', async () => {
  let signedIn = false;
  const { env, created } = fakeEnv({
    tabs: () => [{ id: 9, url: 'https://feishu30.gaiaworkforce.com/#/dashboard', status: 'complete' }],
    execute: async () => [{ result: signedIn ? { ok: true, data: 1 } : { ok: false, error: 'LOGIN_REQUIRED', message: '登录失效' } }],
  });
  const source = createSource({ env, tenant: tenantLoader, timing: fast });
  await assert.rejects(source.run({ op: 'probe' }), error => error.code === 'LOGIN_REQUIRED');
  assert.equal(created.length, 0);
  const pending = source.run({ op: 'probe' }, { interactive: true });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(created.length, 1);
  signedIn = true;
  assert.equal((await pending).ok, true);
});
