import test from 'node:test';
import assert from 'node:assert/strict';
import { weTimeBridge } from '../src/bridge/we-time-bridge.mjs';

// Simulates WE-Time's webpack runtime: pushing a chunk runs its entry module with `require`.
function installPage({ hash = '#/dashboard', companyCode = 'goodwe', handlers = {}, sessionId = 'session' } = {}) {
  const calls = [];
  const ajax = {
    async get(path, query) { calls.push(['get', path, query]); return handlers[path](query); },
    async post(path, query) { calls.push(['post', path, query]); return handlers[path](query); },
  };
  const config = { companyCode, sessionId, userInfo: { PersonID: 42, TrueName: '张三' }, cloudConfig: { verSeven: { isUsedAccrual: true }, verEight: { attendanceCycle: '1' } } };
  const cache = {
    './node_modules/@gaiaworks/walle/src/js/ajax.js': { exports: { default: ajax } },
    './src/global.js': { exports: { default: config } },
  };
  const queue = [];
  queue.push = entry => {
    const [, modules, [[key]]] = entry;
    const require = () => {};
    require.c = cache;
    require.m = modules;
    modules[key](null, null, require);
    return Array.prototype.push.call(queue, entry);
  };
  globalThis.window = { webpackJsonp: queue };
  globalThis.location = { origin: 'https://feishu30.gaiaworkforce.com', hash, pathname: '/' };
  return { calls, config };
}

test.afterEach(() => {
  delete globalThis.window;
  delete globalThis.location;
});

const sessionOk = { '/v5/History/GetUsingAuthorizedForms': () => [] };

test('probe validates the session with one real request and reports the employee', async () => {
  const { calls } = installPage({ handlers: sessionOk });
  const result = await weTimeBridge({ op: 'probe' }, 'GoodWe');
  assert.equal(result.ok, true);
  assert.equal(result.data.companyCode, 'goodwe');
  assert.equal(result.data.flags.isUsedAccrual, true);
  assert.deepEqual(calls.map(call => call[1]), ['/v5/History/GetUsingAuthorizedForms']);
  assert.equal(window.webpackJsonp.length, 0);
});

test('probe reports an expired session only when the session request is rejected', async () => {
  installPage({ handlers: { '/v5/History/GetUsingAuthorizedForms': () => { throw { xhr: { status: 401 } }; } } });
  assert.equal((await weTimeBridge({ op: 'probe' }, 'goodwe')).error, 'LOGIN_REQUIRED');
  installPage({ sessionId: '', handlers: sessionOk });
  const stale = await weTimeBridge({ op: 'probe' }, 'goodwe');
  assert.equal(stale.ok, true);
  assert.equal(stale.data.facts.hasSession, false);
});

test('punch summary and raw punches are read through the page client', async () => {
  const { calls } = installPage({ handlers: {
    '/Exception/GetEmployeePunchTimeInfoNew': () => [{ CALENDARDATE: '2026-12-01', TimeFrom: '08:20', TimeTo: '20:01', Secret: 'x' }],
    '/Card/GetPunchCardUserInfo': ({ punchDate }) => ({ pushCardList: [{ punchDateTime: punchDate + ' 08:20:00', attendanceImageUrl: 'x' }] }),
  } });
  const summary = await weTimeBridge({ op: 'punch-summary', beginDate: '2026-12-01', endDate: '2026-12-02' }, 'goodwe');
  assert.deepEqual(summary.data, [{ CALENDARDATE: '2026-12-01', TimeFrom: '08:20', TimeTo: '20:01' }]);
  const days = await weTimeBridge({ op: 'punch-days', dates: ['2026-12-01', '2026-12-02', 'bad'] }, 'goodwe');
  assert.deepEqual(Object.keys(days.data.days).sort(), ['2026-12-01', '2026-12-02']);
  assert.deepEqual(days.data.days['2026-12-01'], [{ punchDateTime: '2026-12-01 08:20:00' }]);
  assert.equal(calls[0][2].isUsedAccrual, true);
});

test('tenant mismatch, login routes and missing clients are reported clearly', async () => {
  installPage({ companyCode: 'other' });
  assert.equal((await weTimeBridge({ op: 'probe' }, 'goodwe')).error, 'TENANT_MISMATCH');
  installPage({ hash: '#/login' });
  assert.equal((await weTimeBridge({ op: 'probe' }, 'goodwe')).error, 'LOGIN_REQUIRED');

  installPage();
  globalThis.window = { webpackJsonp: [] };
  const missing = await weTimeBridge({ op: 'probe' }, 'goodwe');
  assert.equal(missing.error, 'CLIENT_UNAVAILABLE');
  assert.equal(missing.facts.patched, false);
});

test('data request failures carry the server message and a 401 is not mistaken for an expired login', async () => {
  installPage({ handlers: {
    '/Exception/GetAttendancePeriodNew': () => { throw { res: { errorMsg: '服务繁忙' } }; },
    '/Exception/GetEmployeePunchTimeInfoNew': () => { throw { xhr: { status: 401 } }; },
  } });
  const periods = await weTimeBridge({ op: 'periods' }, 'goodwe');
  assert.equal(periods.error, 'API_ERROR');
  assert.match(periods.message, /服务繁忙/);
  const denied = await weTimeBridge({ op: 'punch-summary', beginDate: '2026-12-01', endDate: '2026-12-01' }, 'goodwe');
  assert.equal(denied.error, 'API_DENIED');
  assert.match(denied.message, /HTTP 401/);
});
