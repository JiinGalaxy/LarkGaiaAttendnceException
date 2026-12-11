import { tenant } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { punchSubmitApi } from '../punch-submit-api.mjs';

const origin = 'https://feishu30.gaiaworkforce.com';
const reasonPath = '/Exception/GetEmployeeExceptionReasonList';
const minuteStepPath = '/Other/GetTimeConfig';
const submitPath = '/Exception/SubmitEmployeeExceptionFormRequst';
const command = { date: '2026-12-07', time: '09:00', description: '漏打卡补卡', submit: true, expiresAt: 2_000 };
const reason = { Id: 'fixture-other', Reason: '其他 Other', AllowedToModify: 'Y' };
const labels = { 'bsh.form.exceptionDate.30': '上班未刷卡', 'bsh.form.exceptionDate.31': '下班未刷卡' };

function fixture({ responses = {}, onRead, host = origin, hash = '#/dashboard', company = tenant.companyCode,
  configured = true, newWorkflow = false, showManualAudits = false, translations = labels } = {}) {
  let now = 1_000;
  const calls = [];
  const location = { origin: host, pathname: '/', hash };
  const config = {
    companyCode: company, userInfo: { PersonID: 'fixture-self' }, personId: 'fixture-self',
    get sessionId() { throw new Error('must not read login credentials'); },
    cloudConfig: { verEight: { workflowForm: [{ FormType: 'ExceptionHandlingprocess', IsUseNewWorkflow: newWorkflow }] } },
    formConfigParams: { ExceptionAuditsVisible: showManualAudits ? '1' : '0' },
  };
  const outputs = { [reasonPath]: [reason], [minuteStepPath]: '5', [submitPath]: undefined, ...responses };
  async function dispatch(method, route, params, options) {
    calls.push({ method, route, params: structuredClone(params), options });
    if (route !== submitPath) onRead?.(route, { expire() { now = 2_000; }, ajax, config, location });
    const response = outputs[route];
    return typeof response === 'function' ? response() : response;
  }
  const ajax = {
    preprocess: configured ? () => '/api/mobileCloud/api/' : () => undefined,
    get(route, params, options) { return dispatch('GET', route, params, options); },
    post(route, params, options) { return dispatch('POST', route, params, options); },
  };
  const i18n = { t(key) { return translations[key]; } };
  const cache = {
    './src/app.jsx': { exports: {} },
    './node_modules/@gaiaworks/walle/src/js/ajax.js': { exports: { default: ajax } },
    './node_modules/@gaiaworks/walle/src/js/i18n.js': { exports: { default: i18n } },
    './src/global.js': { exports: { default: config } },
  };
  const initialCache = Object.keys(cache);
  const registry = {};
  function loadModule(id) {
    const mod = cache[id] = { exports: {} };
    registry[id](mod, mod.exports, loadModule);
  }
  Object.assign(loadModule, { c: cache, m: registry, s: './src/app.jsx' });
  const queue = [];
  queue.push = entry => {
    Array.prototype.push.call(queue, entry);
    Object.assign(registry, entry[1]);
    for (const [id] of entry[2]) loadModule(loadModule.s = id);
  };
  const request = vm.runInNewContext(`(${punchSubmitApi.toString()})`, {
    window: { webpackJsonp: queue }, location, crypto: { randomUUID: () => 'punch-fixture' },
    Date: class extends Date { static now() { return now; } },
  });
  return { call: async (input = command) => JSON.parse(JSON.stringify(await request(input, tenant.companyCode))), calls,
    writes: () => calls.filter(({ route }) => route === submitPath), queue, cache, initialCache, registry, loadModule };
}

test('submits one personal correction with the exact standalone form fields and configured selectors', async () => {
  const site = fixture({ newWorkflow: true });
  assert.deepEqual(await site.call(), { ok: true, submitted: true, submissionAttempted: true });
  assert.deepEqual(site.calls.map(({ method, route }) => [method, route]), [
    ['GET', reasonPath], ['POST', minuteStepPath], ['POST', submitPath],
  ]);
  assert.deepEqual(site.calls[0].params, { agentPersonId: 'fixture-self' });
  assert.deepEqual(site.calls[1].params, { ConfigID: 'DDF71EA2-DF97-4BBB-92B1-94DC46C23DAB' });
  assert.deepEqual(site.writes().map(({ params }) => params), [{
    ExceptionDate: command.date, ShiftName: '', PlanPunchTime: '09:00', ActualPunchTime: '', ModifiedPunchTime: '09:00',
    ExceptionCode: '30', ExceptionType: 'M', ExceptionName: '上班未刷卡', ReasonId: reason.Id, Remark: command.description,
    Dept_id: '', AttachmentList: [], IsUseNewWorkflow: true, IsNewAttachment: true, WorkflowType: '', agentPersonId: 'fixture-self',
  }]);
  assert.equal(site.queue.length, 0);
  assert.deepEqual(Object.keys(site.cache), site.initialCache);
  assert.deepEqual(Object.keys(site.registry), []);
  assert.equal(site.loadModule.s, './src/app.jsx');
});

test('returns the departure correction preview without calling the submit endpoint', async () => {
  const site = fixture();
  const result = await site.call({ ...command, time: '18:00', description: ' ', submit: false });
  assert.deepEqual(result, { ok: true, prepared: true, submissionAttempted: false, summary: {
    date: command.date, time: '18:00', reason: reason.Reason, description: '漏打卡补卡', exceptionCode: '31',
  } });
  assert.deepEqual(site.writes(), []);
});

test('declines unsupported tenant settings, localization or missing selections before any write', async () => {
  for (const options of [{ configured: false }, { company: 'other-tenant' }, { showManualAudits: true },
    { translations: {} }, { responses: { [reasonPath]: [reason, { ...reason, Id: 'duplicate' }] } },
    { responses: { [minuteStepPath]: 0 } }]) {
    const site = fixture(options);
    const result = await site.call();
    assert.equal(result.error, 'API_UNAVAILABLE');
    assert.equal(result.submissionAttempted, false);
    assert.equal(result.useOfficialPage, true);
    assert.deepEqual(site.writes(), []);
  }
});

test('does not bypass a reason that explicitly disallows modifying the punch time', async () => {
  const site = fixture({ responses: { [reasonPath]: [{ ...reason, AllowedToModify: 'N' }] } });
  const result = await site.call();
  assert.equal(result.error, 'VALIDATION');
  assert.equal(result.useOfficialPage, undefined);
  assert.equal(result.submissionAttempted, false);
  assert.deepEqual(site.writes(), []);
});

test('refuses invalid windows, other hosts, and both single and batch drafts before accessing the client', async () => {
  for (const invalid of [{ date: '2026-02-31' }, { time: '17:00' }, { description: '字'.repeat(201) }, { submit: 'false' }]) {
    const site = fixture();
    assert.equal((await site.call({ ...command, ...invalid })).error, 'INVALID');
    assert.deepEqual(site.calls, []);
  }
  const wrongHost = fixture({ host: 'https://example.test' });
  assert.equal((await wrongHost.call()).error, 'INVALID');
  assert.deepEqual(wrongHost.calls, []);
  for (const hash of ['#/request-exception', '#/request-exception-batch', '#/request-sick-leave-batch']) {
    const site = fixture({ hash });
    assert.equal((await site.call()).error, 'DRAFT_OPEN');
    assert.deepEqual(site.calls, []);
  }
});

test('refuses preflight changes to account, page or deadline without any write or fallback', async () => {
  for (const [mutate, error] of [
    [state => { state.config.userInfo.PersonID = 'changed-account'; }, 'LOGIN_REQUIRED'],
    [state => { state.config.personId = 'changed-account'; }, 'LOGIN_REQUIRED'],
    [state => { state.config.formConfigParams.ExceptionAuditsVisible = '1'; }, 'PRECHECK_CHANGED'],
    [state => { state.config.cloudConfig.verEight.workflowForm[0].IsUseNewWorkflow = true; }, 'PRECHECK_CHANGED'],
    [state => { state.location.hash = '#/request-exception'; }, 'PRECHECK_CHANGED'],
    [state => state.expire(), 'EXPIRED'],
  ]) {
    const site = fixture({ onRead(route, state) { if (route === minuteStepPath) mutate(state); } });
    const result = await site.call();
    assert.equal(result.error, error);
    assert.equal(result.useOfficialPage, undefined);
    assert.equal(result.submissionAttempted, false);
    assert.deepEqual(site.writes(), []);
  }
});

test('distinguishes official write rejection from a lost response without retrying', async () => {
  const rejection = fixture({ responses: { [submitPath]() { throw { res: { result: false, errorCode: 'quota_12' } }; } } });
  const rejected = await rejection.call();
  assert.equal(rejected.error, 'VALIDATION');
  assert.equal(rejected.submissionAttempted, true);
  assert.equal(rejected.submissionRejected, true);
  assert.equal(rejected.useOfficialPage, undefined);
  assert.equal(rejection.writes().length, 1);

  const disconnected = fixture({ responses: { [submitPath]() { throw new Error('connection lost'); } } });
  const unconfirmed = await disconnected.call();
  assert.equal(unconfirmed.error, 'UNCONFIRMED');
  assert.equal(unconfirmed.submissionAttempted, true);
  assert.equal(unconfirmed.submissionRejected, undefined);
  assert.equal(unconfirmed.useOfficialPage, undefined);
  assert.equal(disconnected.writes().length, 1);
});
