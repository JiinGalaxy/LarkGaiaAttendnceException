import { tenant } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { leaveApiRequest } from '../leave-api-transport.mjs';

const origin = 'https://feishu30.gaiaworkforce.com';
const typesRoute = '/Leave/GetEmployeeCanApplyLeaveTypeList';
const reasonsRoute = '/Leave/GetEmployeeLeaveReasonList';
const workflowRoute = '/Approve/GetFormParameters';
const quoteRoute = '/Leave/GetEmployeeLeaveTimeNew';
const submitRoute = '/Leave/SubmitEmployeeLeaveFormRequestNew';
const row = { date: '2026-12-07', start: '2026-12-07 09:00', end: '2026-12-07 09:30' };
const command = { operation: 'apply', kind: 'transfer', row, description: '因交通拥堵', submit: true, expiresAt: 2_000 };
const flags = { isUsedAccrual: true, isUseNewCalculate: false };
const type = {
  LeaveId: 'fixture-transfer-id', LeaveCode: 'A02', LeaveType: '调休假Transfer Leave',
  LeaveModeUnit: '1', FlexibleTimeAvailable: 'Y', CalendarType: 'fixture-calendar', RepeatType: '0',
};
const reason = { ReasonId: 'fixture-other', Reason: '其他' };
const quote = { hour: '0.5', hours: 0.5, startDate: row.date, endDate: row.date, startTime: '09:00', endTime: '09:30' };

function fixture({ responses = {}, onRead, host = origin, hash = '#/dashboard', configured = true, newWorkflow = false } = {}) {
  let now = 1_000;
  const calls = [];
  const location = { origin: host, pathname: '/', hash };
  const config = {
    companyCode: tenant.companyCode, userInfo: { PersonID: 'fixture-self' },
    get sessionId() { throw new Error('must not read login credentials'); },
    cloudConfig: { verEight: { workflowForm: [{ FormType: 'PROCESSLEAVEFORM', IsUseNewWorkflow: newWorkflow }] }, verSeven: flags },
    formConfigParams: {},
  };
  const outputs = { [typesRoute]: [type], [reasonsRoute]: [reason], [workflowRoute]: { WorkflowType: '1' },
    [quoteRoute]: quote, [submitRoute]: undefined, ...responses };
  async function dispatch(method, route, params, options) {
    calls.push({ method, route, params: structuredClone(params), options });
    onRead?.(route, { expire() { now = 2_000; }, ajax, config, location });
    const response = outputs[route];
    return typeof response === 'function' ? response() : response;
  }
  const ajax = {
    preprocess: configured ? function () { return '/api/mobileCloud/api/'; } : function () {},
    get(route, params, options) { return dispatch('GET', route, params, options); },
    post(route, params, options) { return dispatch('POST', route, params, options); },
  };
  const cache = {
    './src/app.jsx': { exports: {} },
    './node_modules/@gaiaworks/walle/src/js/ajax.js': { exports: { default: ajax } },
    './src/global.js': { exports: { default: config } },
  };
  const initialCache = Object.keys(cache);
  const registry = {};
  function loadModule(id) {
    const mod = { exports: {} };
    cache[id] = mod;
    registry[id](mod, mod.exports, loadModule);
  }
  Object.assign(loadModule, { c: cache, m: registry, s: './src/app.jsx' });
  const queue = [];
  queue.push = entry => {
    Array.prototype.push.call(queue, entry);
    Object.assign(registry, entry[1]);
    for (const [id] of entry[2]) loadModule(loadModule.s = id);
  };
  const request = vm.runInNewContext(`(${leaveApiRequest.toString()})`, {
    window: { webpackJsonp: queue }, location,
    crypto: { randomUUID: () => 'fixture' },
    Date: class extends Date { static now() { return now; } },
  });
  const call = async (input = command) => JSON.parse(JSON.stringify(await request(input, tenant.companyCode)));
  return { call, calls, writes: () => calls.filter(item => item.method === 'POST'), queue, cache, initialCache, registry, loadModule };
}

test('uses known vendor lookups, the returned leave/reason IDs, and the exact quoted hours for the one self submission', async () => {
  const site = fixture();
  assert.deepEqual(await site.call(), { ok: true, submitted: true, submissionAttempted: true });
  const byRoute = Object.fromEntries(site.calls.map(({ route, params }) => [route, params]));
  assert.deepEqual(byRoute[typesRoute], { isNeedShowLeaveDescription: true, agentPersonId: 'fixture-self', ...flags });
  assert.deepEqual(byRoute[workflowRoute], { formType: 'PROCESSLEAVEFORM' });
  assert.deepEqual(byRoute[reasonsRoute], { agentPersonId: 'fixture-self', leaveCode: 'fixture-transfer-id' });
  assert.deepEqual(byRoute[quoteRoute], {
    LeaveId: 'fixture-transfer-id', LeaveMode: '3', StartDate: row.date, EndDate: row.date,
    StartTime: '09:00', EndTime: '09:30', IsFixedPeriod: '0', FixedDurationCount: 1,
    LeaveUnit: '1', CertDate: '', RepeatType: '0', RepeatEndDate: '', agentPersonId: 'fixture-self', ...flags,
  });
  assert.equal(site.writes().length, 1);
  assert.equal(new Set(site.calls.map(item => item.options)).size, site.calls.length);
  assert.deepEqual(byRoute[submitRoute], {
    LeaveId: 'fixture-transfer-id', LeaveType: type.LeaveType, LeaveMode: '3', StartDate: row.date, EndDate: row.date,
    StartTime: '09:00', EndTime: '09:30', IsFixedPeriod: '0', LeaveUnit: '1', LeaveCode: 'A02',
    TotalHour: '0.5', TotalHours: 0.5, ReasonId: 'fixture-other', Reason: '其他', Remark: '因交通拥堵',
    AttachmentList: [], IsNewAttachment: true, CalendarType: type.CalendarType, CertDate: '', Dept_id: '',
    RepeatEndDate: '', RepeatType: '0', gpsPunchType: '', FixedCount: 0, IsUseNewWorkflow: false, auditsId: '',
    agentPersonId: 'fixture-self', WorkflowType: '1', LeaveName: type.LeaveType, ...flags,
  });
  assert.equal(site.queue.length, 0);
  assert.deepEqual(Object.keys(site.cache), site.initialCache);
  assert.deepEqual(Object.keys(site.registry), []);
  assert.equal(site.loadModule.s, './src/app.jsx');
});

test('cross-month advance leave sends the selected dates and uses only the official chargeable hours', async () => {
  const site = fixture({ responses: { [quoteRoute]: { hour: '8', hours: 8 } } });
  const row = { date: '2099-12-31', start: '2099-12-31 13:00', end: '2100-01-01 12:00' };
  assert.equal((await site.call({ ...command, row })).submitted, true);
  const [write] = site.writes();
  for (const { params } of [site.calls.find(call => call.route === quoteRoute), write]) {
    assert.equal(params.StartDate + ' ' + params.StartTime, row.start);
    assert.equal(params.EndDate + ' ' + params.EndTime, row.end);
  }
  assert.equal(write.params.TotalHours, 8);
});

test('validates J01 and returns its review summary without any official submission during a dry run', async () => {
  const annualRow = { ...row, end: '2026-12-07 10:00' };
  const site = fixture({ newWorkflow: true, responses: {
    [typesRoute]: [{ ...type, LeaveId: 'fixture-annual-id', LeaveCode: 'J01', LeaveType: '法定年假Annual Leave' }],
    [quoteRoute]: { ...quote, endTime: '10:00', hour: 1, hours: '1' },
  } });
  const result = await site.call({ ...command, kind: 'annual', row: annualRow, description: '因为个人原因请假', submit: false });
  assert.equal(result.ok, true);
  assert.equal(result.prepared, true);
  assert.deepEqual(result.summary, { ...annualRow, leaveCode: 'J01', reason: '其他', description: '因为个人原因请假', hour: 1, hours: '1' });
  assert.deepEqual(site.writes(), []);
});

test('keeps the clock times when the duty date differs and the hourly quote returns only durations', async () => {
  const overnight = { date: row.date, start: '2026-12-08 00:30', end: '2026-12-08 01:00' };
  const site = fixture({ responses: { [quoteRoute]: { hour: '0.5', hours: 0.5 } } });
  const result = await site.call({ ...command, row: overnight });

  assert.equal(result.submitted, true);
  const [{ params }] = site.writes();
  assert.deepEqual([params.StartDate, params.EndDate, params.StartTime, params.EndTime],
    ['2026-12-08', '2026-12-08', '00:30', '01:00']);
});

test('declines unrecognized gateway, unsupported official form modes, or conflicting catalogs without writing', async () => {
  for (const options of [{ configured: false }, { responses: { [typesRoute]: [{ ...type, FlexibleTimeAvailable: 'N' }] } },
    { responses: { [typesRoute]: [type, { ...type, LeaveId: 'duplicate' }] } }]) {
    const site = fixture(options);
    const result = await site.call();
    assert.equal(result.error, 'API_UNAVAILABLE');
    assert.equal(result.useOfficialPage, true);
    assert.equal(result.submissionAttempted, false);
    assert.deepEqual(site.writes(), []);
  }
});

test('rejects official time changes, zero durations and required proof without triggering fallback', async () => {
  for (const responses of [{ [quoteRoute]: { ...quote, endTime: '10:00' } }, { [quoteRoute]: { ...quote, hour: 0 } },
    { [typesRoute]: [{ ...type, IsNeedAttchment: 'Y', OVERDRAWN: 0 }] }]) {
    const site = fixture({ responses });
    const result = await site.call();
    assert.equal(result.error, 'VALIDATION');
    assert.equal(result.useOfficialPage, undefined);
    assert.equal(result.submissionAttempted, false);
    assert.deepEqual(site.writes(), []);
  }
});

test('blocks submission after preparation expires, the account changes or the official page opens a draft', async () => {
  for (const mutate of [state => state.expire(), state => { state.config.userInfo.PersonID = 'changed-account'; },
    state => { state.ajax.post = () => { assert.fail('must not write using a different client'); }; },
    state => { state.location.hash = '#/request-leave'; }]) {
    const site = fixture({ onRead(route, state) { if (route === quoteRoute) mutate(state); } });
    const result = await site.call();
    assert.equal(result.ok, false);
    assert.equal(result.useOfficialPage, undefined);
    assert.equal(result.submissionAttempted, false);
    assert.deepEqual(site.writes(), []);
  }
});

test('keeps server rejections and lost write responses out of the fallback path', async () => {
  const rejected = fixture({ responses: { [submitRoute]() { throw { res: { result: false, errorCode: 'quota_12' } }; } } });
  const rejectedResult = await rejected.call();
  assert.equal(rejectedResult.error, 'VALIDATION');
  assert.equal(rejectedResult.submissionAttempted, true);
  assert.equal(rejectedResult.submissionRejected, true);
  assert.equal(rejectedResult.useOfficialPage, undefined);
  assert.equal(rejected.writes().length, 1);

  const lost = fixture({ responses: { [submitRoute]() { throw new Error('connection closed'); } } });
  const lostResult = await lost.call();
  assert.equal(lostResult.error, 'UNCONFIRMED');
  assert.equal(lostResult.submissionAttempted, true);
  assert.equal(lostResult.useOfficialPage, undefined);
  assert.equal(lost.writes().length, 1);
});

test('recognizes a signed-out native response before sending a write', async () => {
  const site = fixture({ responses: { [quoteRoute]() { throw { res: { result: false, errorCode: 'hrone_40003' } }; } } });
  const result = await site.call();
  assert.equal(result.error, 'LOGIN_REQUIRED');
  assert.equal(result.submissionAttempted, false);
  assert.equal(result.useOfficialPage, undefined);
  assert.deepEqual(site.writes(), []);
});

test('cancels malformed periods, unsupported origins, and already-open leave drafts before network access', async () => {
  const malformed = fixture();
  assert.equal((await malformed.call({ ...command, row: { ...row, end: '2026-12-07 29:30' } })).error, 'INVALID');
  assert.deepEqual(malformed.calls, []);
  for (const options of [{ host: 'https://example.test' }, { hash: '#/request-leave' }]) {
    const site = fixture(options);
    const result = await site.call();
    assert.equal(result.ok, false);
    assert.equal(result.useOfficialPage, undefined);
    assert.deepEqual(site.calls, []);
  }
});
