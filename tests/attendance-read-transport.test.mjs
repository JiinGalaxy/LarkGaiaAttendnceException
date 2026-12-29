import { tenant } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { attendanceReadRequest } from '../attendance-read-transport.mjs';

function fixture(responses, { hash = '#/dashboard', sessionId = 'mock-session', cloudSettingsLoaded = true, document, legacy = false } = {}) {
  const calls = [];
  const config = { companyCode: tenant.companyCode, sessionId, userInfo: { PersonID: 'self' },
    cloudConfig: { verSeven: { isUsedAccrual: true, isUseNewCalculate: false }, verEight: { attendanceCycle: '1',
      workflowForm: legacy ? [] : [{ FormType: 'ExceptionHandlingprocess', IsUseNewWorkflow: true }] }, verNine: { exceptionPeriod: 2 } } };
  if (!cloudSettingsLoaded) delete config.cloudConfig;
  const capture = (method, route, params) => {
    calls.push({ method, route, params: JSON.parse(JSON.stringify(params)) });
    const response = responses[route];
    if (response instanceof Error) throw response;
    return response;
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
    window: { webpackJsonp: queue }, document, URLSearchParams, crypto: { randomUUID: () => 'fixture' },
  });
  return { calls, queue, async call(command) {
    return JSON.parse(JSON.stringify(await run({ expiresAt: Date.now() + 3000, ...command }, tenant.companyCode)));
  } };
}

test('verifies a non-home WE-Time session with an authorized read and returns no user data', async () => {
  const route = '/v5/History/GetUsingAuthorizedForms';
  const site = fixture({ [route]: [{ Type: 'PROCESSLEAVEFORM' }] }, { hash: '#/work', cloudSettingsLoaded: false });
  assert.deepEqual(await site.call({ op: 'check-session' }), { ok: true, data: true });
  assert.deepEqual(site.calls, [{ method: 'GET', route, params: {} }]);
});

test('rejects expired sessions and distinguishes unrecognized responses from confirmed login expiry', async () => {
  const route = '/v5/History/GetUsingAuthorizedForms';
  const noSession = fixture({}, { sessionId: '' });
  assert.equal((await noSession.call({ op: 'check-session' })).error, 'LOGIN_REQUIRED');
  assert.deepEqual(noSession.calls, []);
  const unauthorized = fixture({ [route]: Object.assign(new Error('Unauthorized'), { xhr: { status: 401 } }) });
  assert.equal((await unauthorized.call({ op: 'check-session' })).error, 'LOGIN_REQUIRED');
  const unknown = fixture({ [route]: { unrelated: true } });
  assert.equal((await unknown.call({ op: 'check-session' })).error, 'UNAVAILABLE');
});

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

test('estimate reads only personal punch times, strips location and rejects malformed dates', async () => {
  const sheet = '/Exception/GetEmployeePunchTimeInfoNew', day = '/Card/GetPunchCardUserInfo';
  const date = '2026-12-12';
  const site = fixture({[sheet]:[{CALENDARDATE:date,TimeTo:'19:00',personId:'ignored'}],
    [day]:{pushCardList:[{punchDateTime:date+' 19:00:00',punchAddress:'private'}]}});
  assert.deepEqual((await site.call({op:'punch-sheet',beginDate:date,endDate:date})).data,[{CALENDARDATE:date,TimeTo:'19:00'}]);
  assert.deepEqual((await site.call({op:'daily-punches',punchDate:date})).data,[date+' 19:00:00']);
  assert.equal((await site.call({op:'daily-punches',punchDate:'2026-12-32'})).error,'UNAVAILABLE');
  assert.deepEqual(site.calls.map(row=>row.route),[sheet,day]);
});

const detailRoute = '/v5.2/History/GetMyFormDetailInfo';
const nodeRoute = '/History/GetFormApprovalNode';
const approverQuery = { op: 'current-approvers', processId: 'P', formType: 'PROCESSLEAVEFORM' };
test('personal detail reads only current legacy approvers, excluding previous and future reviewers', async () => {
  const site = fixture({ [detailRoute]: { formDetail: { ProcessId: 'P', ApproveState: 'ACTIVE',
    ApprovalInfoList: [
      { Approver: '上一位', FlowStatusCode: 'Complete' },
      { Approver: '待处理甲', FlowStatusCode: 'Under Approval', Comment: 'private' },
      { Approver: '待处理乙', FlowStatus: '审批中' },
      { Approver: '下一位', FlowStatusCode: 'Pending for review' },
    ] } } });
  assert.deepEqual(await site.call(approverQuery), { ok: true, data: { names: ['待处理甲', '待处理乙'] } });
  assert.equal(site.calls[0].params.RequestSource, 0);
  assert.equal(site.calls.length, 1);
});

test('personal detail uses only active workflow nodes and outstanding participants', async () => {
  const site = fixture({ [detailRoute]: { formDetail: { ProcessId: 'P', WorkItemId: 'work', ApproveState: 'COMPLETING' } },
    [nodeRoute]: { approveHistory: [
      { nodeStatus: 'COMPLETED', approveDetail: [{ personName: '已处理' }] },
      { nodeStatus: 'WAIT_APPROVE', approveDetail: [
        { personName: '已签', approveStatus: 'COMPLETED' },
        { personName: '待会签', approveStatus: 'WAIT_APPROVE', photo: 'private' },
        { approveDetail: [{ personName: '待会签' }, { personName: '待复核' }] },
      ] }, { approveDetail: [{ personName: '未开始' }] }, { nodeStatus: 'endEvent' },
    ] } });
  assert.deepEqual(await site.call({ ...approverQuery, formType: 'ExceptionHandlingprocess', workItemId: 'work' }),
    { ok: true, data: { names: ['待会签', '待复核'] } });
  assert.deepEqual(site.calls[1], { method: 'GET', route: nodeRoute, params: { processId: 'P', isTransForm: false } });
});

test('no guesses for mismatched, closed, empty or unsupported approval queries', async () => {
  const site = fixture({});
  for (const params of [{ formType: 'OTHER' }, { processId: '../1' }]) {
    assert.equal((await site.call({ ...approverQuery, ...params })).error, 'UNAVAILABLE');
  }
  assert.equal(site.calls.length, 0);
  for (const detail of [{ ProcessId: 'other' }, { formType: 'OTHER' }, { ApproveState: 'CANCEL' }, { WorkItemId: 'other' }]) {
    const one = fixture({ [detailRoute]: { formDetail: { ProcessId: 'P', ApprovalInfoList: [
      { FlowStatusCode: 'Under Approval', Approver: '不应返回' }], ...detail } } });
    const res = await one.call({ ...approverQuery, workItemId: 'work' });
    assert.ok(res.error || res.data.ended);
    assert.equal(one.calls.length, 1);
  }
});

const correctionQuery = { ...approverQuery, formType: 'ExceptionHandlingprocess', workItemId: 'P|1' };
test('compound work items are scoped to their process and passed through on both read routes', async () => {
  const site = fixture({ [detailRoute]: { formDetail: { ProcessId: 'P', WorkItemId: 'P|1' } },
    [nodeRoute]: { approveHistory: [{ approveDetail: [
      { approveStatus: '审批中', personName: '甲' }, { approveStatus: 'WAIT_APPROVE', personName: '乙' },
      { personName: '未开始' }, { approveStatus: '发起', personName: '发起者' },
    ] }, { nodeStatus: 'COMPLETED', approveDetail: [{ personName: '已结束', approveStatus: 'WAIT_APPROVE' }] }] } });
  for (const workItemId of ['X|1', 'P|1|1', 'P|x', 'P|1&extra=1']) {
    assert.equal((await site.call({ ...correctionQuery, workItemId })).error, 'UNAVAILABLE');
  }
  assert.equal(site.calls.length, 0);
  assert.deepEqual(await site.call(correctionQuery), { ok: true, data: { names: ['甲', '乙'] } });
  assert.equal((await site.call({ ...correctionQuery, op: 'punch-detail' })).ok, true);
  assert.deepEqual(site.calls.filter(c => c.method === 'POST').map(c => c.params.workItemId), ['P|1', 'P|1']);
});

test('falls back to the localized current participant in the personal detail when workflow history is absent', async () => {
  for (const history of [{ approveHistory: [] }, new Error('unavailable')]) {
    const site = fixture({ [nodeRoute]: history, [detailRoute]: { formDetail: { ProcessId: 'P',
      ApprovalInfoList: [
        { Approver: '发起者', FlowStatus: '发起' }, { Approver: '前一位', FlowStatus: '已通过' },
        { Approver: '甲', FlowStatus: '审批中', FlowStatusCode: '审批中' },
        { Approver: '未来', FlowStatusCode: 'Pending for review' },
      ] } } });
    assert.deepEqual(await site.call(correctionQuery), { ok: true, data: { names: ['甲'] } });
  }
});

test('visible fallback uses only the name beside an approving status on the matching personal detail', async () => {
  const hash = '#/form-detail?formType=ExceptionHandlingprocess&processId=P&workItemId=P%7C1&isApprove=false';
  const rows = [['发起者', '发起'], ['前一位', '已通过'], ['甲', '审批中'], ['乙', 'Under Approval'],
    ['甲', '审核中'], ['未来', 'Pending for review'], ['隐藏', '审批中']].map(([person, state]) => ({
    getClientRects: () => person === '隐藏' ? [] : [{}],
    querySelector: name => ({ innerText: name === '.approveState .approveStatus' ? state :
      name === '.name-date .name:not(.is-hidden-node)' ? person : '' }),
  }));
  const document = { querySelectorAll: selector => selector === '.form-detail-page .single-approval-person > .top' ? rows : [] };
  const routes = { [detailRoute]: { formDetail: { ProcessId: 'P', ApproveState: 'ACTIVE' } } };
  const run = (current, responses = routes) => fixture(responses, { hash: current, document }).call(correctionQuery);
  assert.deepEqual(await run(hash), { ok: true, data: { names: ['甲', '乙'] } });
  assert.deepEqual((await run(hash, { [detailRoute]: new Error('offline') })).data, { names: ['甲', '乙'] });
  const expired = Object.assign(new Error('expired'), { xhr: { status: 401 } });
  assert.equal((await run(hash, { [detailRoute]: expired })).error, 'LOGIN_REQUIRED');
  for (const other of [hash.replace('=P&', '=Q&'), hash.replace('false', 'true'), hash.replace('7C1', '7C2'),
    hash + '&processId=P', hash.replace('ExceptionHandlingprocess', 'PROCESSLEAVEFORM')]) {
    assert.deepEqual((await run(other)).data.names, []);
  }
  assert.deepEqual((await run(hash, { [detailRoute]: { formDetail: { ProcessId: 'P', ApproveState: 'CANCEL' } } })).data, { ended: true });
  assert.equal((await run(hash, { [detailRoute]: { formDetail: { ProcessId: 'other' } } })).error, 'UNAVAILABLE');
});

test('personal correction reads the outer approval list used by WE-Time even from the home tab', async () => {
  const site = fixture({ [detailRoute]: {
    formType: 'ExceptionHandlingprocess', ProcessId: 'P', WorkItemId: 'P|1',
    ApprovalInfoList: [
      { FlowStatusCode: 'Initiate', FlowStatus: '发起', Approver: '发起人' },
      { FlowStatusCode: 'Under Approval', FlowStatus: '审批中', Approver: '当前人员', Comment: '私密' },
    ],
    formDetail: { data: [{ ExceptionDate: '2026-12-28' }] },
  } }, { legacy: true });
  assert.deepEqual(await site.call(correctionQuery), { ok: true, data: { names: ['当前人员'] } });
  assert.equal(site.calls.length, 1);
});

test('a single matching subform can supply the approval list, unrelated or ambiguous ones cannot', async () => {
  const child = { ProcessId: 'P', WorkItemId: 'P|1', ApprovalInfoList: [{ Approver: '甲', FlowStatus: '审批中' }] };
  for (const [Detail, names] of [[[child], ['甲']], [[{ ...child, ProcessId: 'Q' }], []],
    [[child, { ...child, WorkItemId: 'P|2' }], []]]) {
    const site = fixture({ [detailRoute]: { formDetail: { ProcessId: 'P', ApprovalInfoList: [], List: [{ Detail }] } } });
    assert.deepEqual((await site.call(correctionQuery)).data.names, names);
  }
});

test('a closed correction never revives an outer approval list or requests further nodes', async () => {
  const site = fixture({ [detailRoute]: { ApproveState: 'CANCEL', formDetail: { ProcessId: 'P' },
    ApprovalInfoList: [{ FlowStatus: '审批中', Approver: '过期' }] } });
  assert.deepEqual((await site.call(correctionQuery)).data, { ended: true });
  assert.equal(site.calls.length, 1);
});
