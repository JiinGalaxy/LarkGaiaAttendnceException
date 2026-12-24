import { tenant } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { approvalReadRequest } from '../approval-read-transport.mjs';

const types = '/v5/History/GetUsingAuthorizedForms';
const pending = '/v5.2/Approve/GetDirectorToBeSingnedFormsHeadInfo';
const history = '/v5.3/Approve/GetDirectorSignedHistoryFormsHeadInfo';
const detail = '/v5.2/History/GetMyFormDetailInfo';
const cancellation = '/History/GetEmployeeLeaveDecline';
const leave = 'PROCESSLEAVEFORM';
const exception = 'ExceptionHandlingprocess';
const cancel = 'PROCESSCANCELFORM';
const startDate = '2025-12-01';
const endDate = '2026-01-31';
const deadline = new Date(2026, 0, 1, 12, 0, 10).getTime();
const pageOne = { formTypes: [leave, exception, cancel, 'Others'], page: 1, latestDateTime: '' };

function fixture(responses, { hash = '#/dashboard', matchingTenant = true, cancellationDurationLabel = '销假编号',
  exceptionNewWorkflow = false } = {}) {
  const calls = [];
  const location = { origin: 'https://feishu30.gaiaworkforce.com', pathname: '/', hash };
  const config = { companyCode: matchingTenant ? tenant.companyCode : 'other', appVersion: 'test-app', userInfo: { PersonID: 'self' },
    cloudConfig: {
      verSeven: { isUsedAccrual: true, isUseNewCalculate: false },
      verEight: { workflowForm: [{ FormType: leave, IsUseNewWorkflow: true },
        { FormType: exception, IsUseNewWorkflow: exceptionNewWorkflow }] },
      originConfig: { isEnableTimeWhenHalfDayLeave: { configEnable: false } },
    }, formConfigParams: { istickGpsExamine: 'Y', istickWeChatLook: 'Y' },
  };
  const capture = (method, route, params) => {
    calls.push({ method, route, params: JSON.parse(JSON.stringify(params)) });
    const response = responses[route];
    return typeof response === 'function' ? response({ location, config }) : response;
  };
  const ajax = {
    preprocess() { return '/api/mobileCloud/api/'; },
    get(route, params) { return capture('GET', route, params); },
    post(route, params) { return capture('POST', route, params); },
  };
  const i18n = { t: key => ({ 'form.leaveApplyForm': '请假申请单', 'form.cancelApplyForm': '销假申请单',
    'form.exceptionApplyForm': '异常申诉单', 'form.leaveTime.H': '请假时长', 'form.leaveTime.D': '请假天数',
    'form.cancelNumber': cancellationDurationLabel, repeatHowManyTimes: '共 2 次' })[key] ?? key };
  const utils = { getLeaveName: id => id === 'L1' ? '调休' : undefined };
  const cache = {
    './src/app.jsx': { exports: {} }, './src/global.js': { exports: { default: config } },
    './src/assets/utils.js': { exports: { default: utils } },
    './node_modules/@gaiaworks/walle/src/js/ajax.js': { exports: { default: ajax } },
    './node_modules/@gaiaworks/walle/src/js/i18n.js': { exports: { default: i18n } },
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
  const run = vm.runInNewContext(`(${approvalReadRequest.toString()})`, {
    location, window: { webpackJsonp: queue }, crypto: { randomUUID: () => 'fixture' },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [2026, 0, 1, 12])); }
      static now() { return new Date(2026, 0, 1, 12).getTime(); }
    },
  });
  return { calls, queue, cache, registry, runtime, async call(command) {
    return JSON.parse(JSON.stringify(await run({ expiresAt: deadline, ...command }, tenant.companyCode)));
  } };
}

test('reads the same authorized type set as the official Pending and Approved pages', async () => {
  const site = fixture({ [types]: [{ Type: leave }, { Type: 'PROCESSFLEXIBLEOFFICEFORM' }, { Type: exception },
    { Type: 'Others' }, { Type: leave }] });
  assert.deepEqual(await site.call({ op: 'approval-types' }), { ok: true, data: [leave, exception, 'Others'] });
  assert.deepEqual(site.calls, [{ method: 'GET', route: types, params: {} }]);
  assert.equal(site.queue.length, 0);
  assert.deepEqual(Object.keys(site.registry), []);
  assert.equal(site.runtime.s, './src/app.jsx');
});

test('uses the H5 default dates, paging cursor, and matching workflow configuration for each list', async () => {
  const site = fixture({ [pending]: { count: '0' }, [history]: '' });
  assert.deepEqual(await site.call({ op: 'approval-pending', ...pageOne }), { ok: true, data: { count: 0, detail: [] } });
  assert.deepEqual(await site.call({ op: 'approval-history', ...pageOne, page: 2, latestDateTime: '2026-01-01 10:00' }),
    { ok: true, data: { count: 0, detail: [] } });
  const [first, approved] = site.calls;
  assert.deepEqual(site.calls.map(({ method, route }) => [method, route]), [['POST', pending], ['POST', history]]);
  assert.equal(first.params.formType, pageOne.formTypes.join('|'));
  assert.equal(first.params.size, 10);
  assert.equal(first.params.page, 1);
  assert.equal(first.params.startDate, startDate);
  assert.equal(first.params.endDate, endDate);
  assert.equal(first.params.IsApplyDate, false);
  assert.equal(first.params.IsAcceptHighVersion, true);
  assert.equal(first.params.isShowWeChatChangedForm, true);
  assert.ok(first.params.formUseWorkflowInfos.some(item => item.FormType === 'CPROCESSBATCHOVERTIMEFORM'));
  assert.equal(approved.params.formStatus, 'Completed');
  assert.equal(approved.params.page, 2);
  assert.equal(approved.params.latestDateTime, '2026-01-01 10:00');
  assert.equal(approved.params.IsAcceptHighVersion, undefined);
  assert.deepEqual(approved.params.formUseWorkflowInfos, [
    { FormType: leave, IsUseNewWorkflow: true }, { FormType: exception, IsUseNewWorkflow: false },
  ]);
});

test('uses the official Reject history filter for the original form type', async () => {
  const site = fixture({ [history]: { count: 1, detail: [{ formType: cancel, WorkItemId: 19, formDetail: {
    ProcessId: 'original-process', ApproveState: 'REJECT',
  } }] } });
  const result = await site.call({ op: 'approval-rejection-history', ...pageOne, formTypes: [cancel] });
  assert.equal(result.ok, true);
  assert.equal(result.data.detail[0].ApproveState, 'REJECT');
  assert.equal(result.data.detail[0].WorkItemId, 19);
  assert.deepEqual(site.calls.map(({ method, route, params }) => [method, route, params.formType, params.formStatus]),
    [['POST', history, cancel, 'Reject']]);
});

test('preserves approval identities, official titles, and original multiline descriptions without other private fields', async () => {
  const site = fixture({ [pending]: { count: 1, detail: [{ formType: leave, WorkItemId: 'W1', formDetail: {
    ProcessId: 'P1', ApplyDTM: '2026-01-01 10:00', subFormCount: 1, employeeId: 'E1', StartDate: '2026-01-01',
    StartTime: '09:00', Reason: '其他', ReasonDetail: '第一行\n第二行', LeaveUnit: 'H', LeaveHours: 2, FixedCount: 2,
    List: [{ EmpName: '测试', phoneNumber: 'omit', Detail: [{ LeaveId: 'L1', Private: 'omit' }] }],
    AttachmentList: ['omit'],
  } }] } });
  const result = await site.call({ op: 'approval-pending', ...pageOne });
  const [row] = result.data.detail;
  assert.equal(row.ProcessId, 'P1');
  assert.equal(row.WorkItemId, 'W1');
  assert.equal(row.localizedTitle, '请假申请单');
  assert.equal(row.displayLeaveName, '调休');
  assert.equal(row.newWorkflow, true);
  assert.equal(row.halfDayHideTime, true);
  assert.equal(row.displayHoursUnit, '请假时长');
  assert.equal(row.repeatText, '共 2 次');
  assert.equal(row.displaySummary, '2(共 2 次)');
  assert.equal(row.ReasonDetail, '第一行\n第二行');
  assert.deepEqual(row.List, [{ EmpName: '测试', Detail: [{ LeaveId: 'L1' }] }]);
  assert.ok(!JSON.stringify(result).includes('omit'));
});

test('retains explicit leave code fields and reports when the header contains multiple leave entries', async () => {
  const site = fixture({ [pending]: { count: 1, detail: [{ formType: leave, WorkItemId: 'W1', formDetail: {
    ProcessId: 'P1', LeaveCode: 'A02', LeaveType: '调休假', StartDate: '2026-01-01', EndDate: '2026-01-02',
    List: [{ EmpName: '测试', Detail: [{ LeaveId: 'L1', LeaveCode: 'J02', LeaveType: '其他', Private: 'omit' }, { LeaveCode: 'A02' }] }],
  } }] } });
  const result = await site.call({ op: 'approval-pending', ...pageOne });
  const [row] = result.data.detail;
  assert.equal(row.LeaveCode, 'A02');
  assert.equal(row.LeaveType, '调休假');
  assert.equal(row.StartDate, '2026-01-01');
  assert.equal(row.EndDate, '2026-01-02');
  assert.equal(row.multipleLeaveEntries, true);
  assert.deepEqual(row.List[0].Detail, [{ LeaveId: 'L1', LeaveCode: 'J02', LeaveType: '其他' }]);
});

test('projects a duration only when its localized label matches the native card parser', async () => {
  const responses = { [pending]: { count: 3, detail: [
    { formType: leave, formDetail: { LeaveUnit: 'D', LeaveHours: 2, subFormCount: 1 } },
    { formType: leave, formDetail: { LeaveUnit: 'H', LeaveHours: 7, subFormCount: 2 } },
    { formType: cancel, formDetail: { Hours: 2, leaveUnit: '1' } },
  ] } };
  const unrecognized = fixture(responses);
  const recognized = fixture(responses, { cancellationDurationLabel: '时长' });
  const hidden = await unrecognized.call({ op: 'approval-pending', ...pageOne });
  const visible = await recognized.call({ op: 'approval-pending', ...pageOne });
  assert.deepEqual(hidden.data.detail.map(row => row.displaySummary), [undefined, undefined, undefined]);
  assert.deepEqual(visible.data.detail.map(row => row.displaySummary), [undefined, undefined, '2H']);
});

test('queries the bound pending detail and preserves exact reported exception time, not planned time', async () => {
  const site = fixture({ [detail]: { formType: exception, formDetail: { ProcessId: 'P1', WorkItemId: 'W1',
    data: [{ ExceptionDate: '2026-01-01', ModifiedPunchTime: '09:21', PlanPunchTime: '09:00', ActualPunchTime: '09:20' }],
  } } });
  const response = await site.call({ op: 'approval-detail', formType: exception, processId: 'P1', workItemId: 'W1' });
  assert.equal(response.ok, true);
  assert.equal(response.data.formDetail.data[0].ModifiedPunchTime, '09:21');
  assert.equal(response.data.formDetail.data[0].PlanPunchTime, undefined);
  assert.equal(site.calls[0].params.formType, exception);
  assert.equal(site.calls[0].params.processId, 'P1');
  assert.equal(site.calls[0].params.workItemId, 'W1');
  assert.equal(site.calls[0].params.RequestSource, 1);
  assert.equal(site.calls[0].params.IsUseNewWorkflow, false);
});

test('preserves new-workflow child clocks and applicant while declining an oversized bundled detail', async () => {
  const child = { ExceptionDate: '2026-01-01', ExceptionName: '早退', ModifiedPunchTime: '18:05', Reason: '测试', Other: 'omit' };
  const groups = [{ EmpName: '测试', Detail: [child] }];
  const commands = { op: 'approval-detail', formType: exception, processId: 'P1', workItemId: 'W1' };
  const good = fixture({ [detail]: { formDetail: { ProcessId: 'P1', List: groups } } }, { exceptionNewWorkflow: true });
  const response = await good.call(commands);
  assert.deepEqual(response.data.formDetail.List, [{ EmpName: '测试', Detail: [
    { ExceptionDate: '2026-01-01', ExceptionName: '早退', ModifiedPunchTime: '18:05', Reason: '测试' },
  ] }]);
  assert.equal(good.calls[0].params.IsUseNewWorkflow, true);
  const oversized = fixture({ [detail]: { formDetail: { ProcessId: 'P1', List: [
    { Detail: Array.from({ length: 400 }, () => child) }, { Detail: Array.from({ length: 200 }, () => child) },
  ] } } });
  assert.equal((await oversized.call(commands)).error, 'UNAVAILABLE');
});

test('queries cancellation details via the dedicated H5 route and refuses conflicting response identities', async () => {
  const site = fixture({ [cancellation]: { formType: cancel, formDetail: { ProcessId: 'P1', WorkItemId: 7, Remark: '记录' } },
    [detail]: { formType: leave, formDetail: { ProcessId: 'wrong', WorkItemId: 'W1' } } });
  const result = await site.call({ op: 'approval-detail', formType: cancel, processId: 'P1', workItemId: 7 });
  assert.equal(result.data.formDetail.Remark, '记录');
  assert.equal(site.calls[0].route, cancellation);
  assert.equal(site.calls[0].params.appVersion, 'test-app');
  assert.equal(site.calls[0].params.companyCode, tenant.companyCode);
  assert.equal((await site.call({ op: 'approval-detail', formType: leave, processId: 'P1', workItemId: 'W1' })).error,
    'UNAVAILABLE');
});

test('dispatches no invalid writes, route overrides, expired requests or reads from another tenant or open draft', async () => {
  const site = fixture({});
  assert.equal((await site.call({ op: 'approval-sign' })).error, 'UNAVAILABLE');
  assert.equal((await site.call({ op: 'approval-history', ...pageOne, route: '/v1/Approve/SignOffEmployeeFormRequest' })).error,
    'UNAVAILABLE');
  assert.equal((await site.call({ op: 'approval-pending', ...pageOne, formTypes: ['A|B'] })).error, 'UNAVAILABLE');
  assert.equal((await site.call({ op: 'approval-types', expiresAt: 0 })).error, 'EXPIRED');
  assert.equal((await fixture({}, { matchingTenant: false }).call({ op: 'approval-types' })).error, 'UNAVAILABLE');
  assert.equal((await fixture({}, { hash: '#/request-exception' }).call({ op: 'approval-types' })).error, 'DRAFT_OPEN');
  assert.deepEqual(site.calls, []);
});

test('does not publish a completed read from a changed route or another signed-in account', async () => {
  const site = fixture({ [pending]: ({ location }) => { location.hash = '#/other'; return { count: 0 }; } });
  assert.equal((await site.call({ op: 'approval-pending', ...pageOne })).error, 'UNAVAILABLE');
  const switched = fixture({ [pending]: ({ config }) => { config.userInfo.PersonID = 'another'; return { count: 0 }; } });
  assert.equal((await switched.call({ op: 'approval-pending', ...pageOne })).error, 'LOGIN_REQUIRED');
});

test('monthly history uses the calendar month, signed status filters and history detail source', async () => {
  const site = fixture({ [history]: '', [detail]: { formDetail: {} } });
  assert.deepEqual(await site.call({ op: 'monthly-context' }), { ok: true, approver: 'self' });
  assert.equal(site.calls.length, 0);
  for (const op of ['monthly-approved', 'monthly-rejected']) {
    assert.equal((await site.call({ op, ...pageOne })).approver, 'self');
  }
  assert.equal((await site.call({ op: 'monthly-detail', formType: exception, processId: 'P', workItemId: 'W' })).approver, 'self');
  assert.deepEqual(site.calls.slice(0, 2).map(c => c.params.formStatus), ['Completed', 'Reject']);
  for (const { params } of site.calls.slice(0, 2)) {
    assert.deepEqual(params.dateRange, ['2026-01-01', '2026-01-31']);
    assert.equal(params.startDate, '2026-01-01');
    assert.equal(params.endDate, '2026-01-31');
    assert.equal(params.IsApplyDate, false);
    assert.equal(params.monthIndex, 0);
    assert.equal(params.size, 10);
  }
  assert.equal(site.calls[2].params.RequestSource, 2);
});

test('leave detail preserves explicitly null notes as blank without inventing a missing field', async () => {
  const query = { op: 'approval-detail', formType: leave, processId: 'P1', workItemId: 'W1' };
  const read = async fields => (await fixture({ [detail]: { formDetail: fields } }).call(query)).data.formDetail;
  assert.equal((await read({ ReasonDetail: null })).ReasonDetail, '');
  assert.equal((await read({ Reason: '其他' })).ReasonDetail, undefined);
});
