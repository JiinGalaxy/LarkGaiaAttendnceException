import { tenant } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { attendanceReadRequest } from '../attendance-read-transport.mjs';

function fixture(responses, { hash = '#/dashboard' } = {}) {
  const calls = [];
  const config = { companyCode: tenant.companyCode, sessionId: 'mock-session', userInfo: { PersonID: 'self' },
    cloudConfig: { verSeven: { isUsedAccrual: true, isUseNewCalculate: false }, verEight: { attendanceCycle: '1',
      workflowForm: [{ FormType: 'ExceptionHandlingprocess', IsUseNewWorkflow: true }] }, verNine: { exceptionPeriod: 2 } } };
  const capture = (method, route, params) => {
    calls.push({ method, route, params: JSON.parse(JSON.stringify(params)) });
    return responses[route];
  };
  const ajax = {
    preprocess() { return '/api/mobileCloud/api/'; },
    get(route, params) { return capture('GET', route, params); },
    post(route, params) { return capture('POST', route, params); },
  };
  const cache = {
    './src/app.jsx': { exports: {} }, './src/global.js': { exports: { default: config } },
    './node_modules/@gaiaworks/walle/src/js/ajax.js': { exports: { default: ajax } },
  };
  const registry = {};
  const runtime = Object.assign(id => {
    const module = { exports: {} };
    cache[id] = module;
    registry[id](module, module.exports, runtime);
  }, { c: cache, m: registry, s: './src/app.jsx' });
  const queue = [];
  queue.push = entry => {
    Array.prototype.push.call(queue, entry);
    Object.assign(registry, entry[1]);
    for (const [key] of entry[2]) runtime(runtime.s = key);
  };
  const run = vm.runInNewContext(`(${attendanceReadRequest.toString()})`, {
    location: { origin: 'https://feishu30.gaiaworkforce.com', pathname: '/', hash },
    window: { webpackJsonp: queue }, crypto: { randomUUID: () => 'fixture' },
  });
  return { calls, queue, async call(command) {
    return JSON.parse(JSON.stringify(await run({ expiresAt: Date.now() + 3000, ...command }, tenant.companyCode)));
  } };
}

test('queries the same signed-in exception cycle and requests its official detail fields', async () => {
  const startDate = '2026-12-01';
  const endDate = '2026-12-31';
  const periods = '/Exception/GetAttendancePeriodNew';
  const details = '/schedule/getEmployeeExceptionList';
  const site = fixture({ [periods]: [{ periodNumber: 1, startDate, endDate }],
    [details]: [{ ExceptionName: '迟到(次)', num: 1,
      data: [{ ExceptionDate: '2026-12-07', PlanPunchTime: '09:00', ActualPunchTime: '09:29', unneeded: 'omit' }] }] });

  assert.deepEqual(await site.call({ op: 'exception-periods' }),
    { ok: true, data: { selectedPeriod: '1', periods: [{ periodNumber: 1, startDate, endDate }] } });
  const result = await site.call({ op: 'exception-details', period: 1, startDate, endDate });
  assert.deepEqual(result, { ok: true, data: [{ ExceptionName: '迟到(次)', num: 1,
    data: [{ ExceptionDate: '2026-12-07', PlanPunchTime: '09:00', ActualPunchTime: '09:29' }] }] });
  assert.deepEqual(site.calls.map(({ method, route }) => [method, route]), [['POST', periods], ['GET', details]]);
  assert.equal(site.calls[1].params.ioname, '/Exception/GetEmployeeExceptionList');
  assert.match(site.calls[1].params.value, /period=1.*endDate=2026-12-31&startDate=2026-12-01&agentPersonId=self$/);
  assert.ok(!JSON.stringify(result).includes('mock-session'));
  assert.equal(site.queue.length, 0);
});

test('reads All personal forms and a self-service punch detail without requesting other employees', async () => {
  const heads = '/v5.1/History/GetMyFormsHeadInfo';
  const detail = '/v5.2/History/GetMyFormDetailInfo';
  const site = fixture({ [heads]: { count: '0' }, [detail]: { formDetail: { ProcessId: 'P1', EmpName: 'omit',
    data: [{ ExceptionDate: '2026-12-07', ModifiedPunchTime: '09:00', PlanPunchTime: '10:00' }] } } });
  assert.deepEqual(await site.call({ op: 'form-heads', formTypes: ['PROCESSLEAVEFORM', 'Others'], page: 1, latestDateTime: '' }),
    { ok: true, data: { count: 0, detail: [] } });
  assert.deepEqual(await site.call({ op: 'punch-detail', processId: 'P1' }), { ok: true, data: { formDetail: {
    ProcessId: 'P1', data: [{ ExceptionDate: '2026-12-07', ModifiedPunchTime: '09:00' }],
  } } });
  assert.equal(site.calls[0].params.formStatus, 'All');
  assert.equal(site.calls[0].params.IsApplyDate, false);
  assert.equal(site.calls[1].params.RequestSource, 0);
  assert.equal(site.calls[1].params.formType, 'ExceptionHandlingprocess');
  assert.equal(site.calls[1].params.IsUseNewWorkflow, true);
  assert.equal(site.calls[1].params.workItemId, '');
});

test('does not dispatch unrecognized operations, query URL overrides, or malformed date ranges', async () => {
  const site = fixture({});
  assert.equal((await site.call({ op: 'submit', route: '/Leave/SubmitEmployeeLeaveFormRequestNew' })).ok, undefined);
  assert.equal((await site.call({ op: 'exception-details', period: '1&agentPersonId=other',
    startDate: '2026-12-01', endDate: '2026-12-31' })).ok, undefined);
  assert.equal((await site.call({ op: 'form-heads', formTypes: ['PROCESSLEAVEFORM|other'], page: 1, latestDateTime: '' })).ok, undefined);
  assert.deepEqual(site.calls, []);

  const draft = fixture({}, { hash: '#/request-leave' });
  assert.equal((await draft.call({ op: 'exception-periods' })).error, 'DRAFT_OPEN');
  assert.deepEqual(draft.calls, []);
});

test('projects the personal leave reason and its visibility flag independently of the description', async () => {
  const site = fixture({ '/v5.1/History/GetMyFormsHeadInfo': { count: 1, detail: [{
    formType: 'PROCESSLEAVEFORM', formDetail: {
      ProcessId: 'P1', Reason: '就医', IsShowReason: 'Y', ReasonDetail: '预约', EmpName: 'omit',
    },
  }] } });
  const result = await site.call({ op: 'form-heads', formTypes: ['PROCESSLEAVEFORM'], page: 1, latestDateTime: '' });
  assert.deepEqual(result.data.detail[0].formDetail, {
    ProcessId: 'P1', Reason: '就医', IsShowReason: 'Y', ReasonDetail: '预约',
  });
});
