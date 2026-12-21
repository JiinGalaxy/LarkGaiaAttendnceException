import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readApprovalApi, readApprovalResultApi } from '../approval-read-api.mjs';

const leave = { formType: 'PROCESSLEAVEFORM', localizedTitle: 'Leave request Form', LeaveName: '法定年假 Annual Leave',
  EmpName: '申请人', StartDate: '2026-12-07', EndDate: '2026-12-07', StartTime: '09:00', EndTime: '10:00',
  Reason: '其他', ReasonDetail: '第一行\n第二行', IsShowReason: 'Y', IsShowReasonDetail: 'Y',
  ProcessId: 'leave-process', WorkItemId: 'leave-work', ApplyDTM: '2026-12-07 10:00', ApproveState: 'ACTIVE' };
const exception = { formType: 'ExceptionHandlingprocess', localizedTitle: 'Exception application form',
  EmpName: '申请人', ExceptionName: '迟到(次)', ExceptionDate: '2026-12-07',
  ProcessId: 'exception-process', WorkItemId: 'exception-work', ApproveState: 'ACTIVE' };
const authorized = [leave.formType, exception.formType, 'Others'];
const success = data => ({ ok: true, data });

test('reads all pages and binds the legacy card identity without requiring DOM details', async () => {
  const calls = [];
  const result = await readApprovalApi(async command => {
    calls.push(command);
    if (command.op === 'approval-types') return success(authorized);
    if (command.op === 'approval-pending' && command.page === 1) return success({ count: 2, detail: [leave] });
    if (command.op === 'approval-pending') return success({ count: 2, detail: [exception] });
    return success({ formDetail: { data: [{ ProcessId: 'exception-process', ExceptionDate: '2026-12-07',
      PlanPunchTime: '09:00', ModifiedPunchTime: '2026-12-07 09:12:39' }] } });
  });
  assert.equal(result.complete, true);
  const [leaveItem, exceptionItem] = result.items;
  assert.equal(leaveItem.id, JSON.stringify(['Leave request Form - 法定年假 Annual Leave', '申请人', '', '2026-12-07 09:00 至 2026-12-07 10:00']));
  assert.equal(leaveItem.description, leave.ReasonDetail);
  assert.deepEqual(leaveItem.native, { formType: leave.formType, processId: leave.ProcessId, workItemId: leave.WorkItemId,
    taskIds: [leave.WorkItemId], isNewWorkflow: false, signTaskIds: [leave.WorkItemId] });
  assert.equal(exceptionItem.exceptionTime, '09:12');
  assert.deepEqual(calls, [{ op: 'approval-types' }, { op: 'approval-pending', page: 1, latestDateTime: '', formTypes: authorized },
    { op: 'approval-pending', page: 2, latestDateTime: leave.ApplyDTM, formTypes: authorized },
    { op: 'approval-detail', formType: exception.formType, processId: exception.ProcessId, workItemId: exception.WorkItemId }]);
});

test('does not project unsupported or duplicate cards or attach another detail to a reviewed work item', async () => {
  for (const rows of [[{ ...leave, formType: 'UNKNOWN' }], [leave, { ...leave, WorkItemId: 'different-work' }]]) {
    const result = await readApprovalApi(async ({ op }) => success(op === 'approval-types' ? authorized : { count: rows.length, detail: rows }));
    assert.equal(result.error, 'UNAVAILABLE');
  }
  const result = await readApprovalApi(async ({ op }) => {
    if (op === 'approval-types') return success(authorized);
    if (op === 'approval-pending') return success({ count: 1, detail: [exception] });
    return success({ formDetail: { ProcessId: 'wrong', data: [{ ExceptionDate: '2026-12-07', ModifiedPunchTime: '09:12' }] } });
  });
  assert.equal(result.error, 'UNAVAILABLE');
});

const unknownForm = { ...leave, formType: 'PROCESSADJUSTSHIFT', ProcessId: 'shift-process', WorkItemId: 'shift-work' };

test('retains uniquely verified cards after full pagination and reports missing headers and details separately', async () => {
  const calls = [];
  const result = await readApprovalApi(async ({ op, page }) => {
    calls.push(op);
    if (op === 'approval-types') return success(authorized);
    if (op === 'approval-pending') return success({ count: 3, detail: page === 1 ? [leave] : [unknownForm, exception] });
    return { error: 'UNAVAILABLE' };
  }, { allowPartial: true });

  assert.equal(result.complete, false);
  assert.equal(result.total, 3);
  assert.equal(result.unresolvedCount, 1);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].description, leave.ReasonDetail);
  assert.equal(result.items[1].native.workItemId, exception.WorkItemId);
  assert.deepEqual(result.missingDetails, [{ id: result.items[1].id, clock: true }]);
  assert.deepEqual(calls, ['approval-types', 'approval-pending', 'approval-pending', 'approval-detail']);
});

test('partial reads do not bless contradictory identities, incomplete pages, or expired sessions', async () => {
  for (const [count, detail, detailResponse, expected] of [
    [2, [leave, { ...unknownForm, WorkItemId: leave.WorkItemId }], null, 'UNAVAILABLE'],
    [2, [leave, { ...leave, WorkItemId: 'other-work' }], null, 'UNAVAILABLE'],
    [3, [leave], null, 'UNAVAILABLE'],
    [1, [exception], { error: 'LOGIN_REQUIRED' }, 'LOGIN_REQUIRED'],
  ]) {
    const result = await readApprovalApi(async ({ op, page }) => {
      if (op === 'approval-types') return success(authorized);
      if (op === 'approval-pending') return success({ count, detail: page === 1 ? detail : [] });
      return detailResponse;
    }, { allowPartial: true });
    assert.equal(result.error, expected);
    assert.equal(result.items, undefined);
  }
});

test('reads a scoped queue only for authorized supported types', async () => {
  const calls = [];
  const request = async command => {
    calls.push(command);
    return success(command.op === 'approval-types' ? authorized : { count: 1, detail: [leave] });
  };
  const result = await readApprovalApi(request, { formTypes: [leave.formType], includeExceptionTimes: false });
  assert.equal(result.complete, true);
  assert.equal(result.items[0].native.workItemId, leave.WorkItemId);
  assert.deepEqual(calls.map(({ op, formTypes }) => [op, formTypes]), [
    ['approval-types', undefined], ['approval-pending', [leave.formType]],
  ]);
  for (const formTypes of [[leave.formType, leave.formType], ['Others'], ['PROCESSCANCELFORM'], []]) {
    assert.equal((await readApprovalApi(request, { formTypes })).error, 'UNAVAILABLE');
  }
  assert.equal(calls.filter(({ op }) => op === 'approval-pending').length, 1);
});

test('preserves the workflow and original signing IDs for punches and leave cancellations', async () => {
  const punch = { ...exception, newWorkflow: true, subFormCount: 2, FormNumber: 'P-1', CreateEmpName: '申请人',
    PriIdInfos: 'punch-first,punch-second,punch-first' };
  const cancellation = { formType: 'PROCESSCANCELFORM', localizedTitle: 'Leave Cancellation Request Form', EmpName: '申请人',
    BeginDate: '2026-12-08', BeginTime: '09:00', EndDate: '2026-12-08', EndTime: '10:00',
    ProcessId: 52, WorkItemId: 604, ApproveState: 'ACTIVE', newWorkflow: false };
  const response = await readApprovalApi(async ({ op }) => success(op === 'approval-types'
    ? [punch.formType, cancellation.formType] : { count: 2, detail: [punch, cancellation] }),
  { includeExceptionTimes: false });

  const [punchItem, cancelItem] = response.items;
  assert.equal(punchItem.native.isNewWorkflow, true);
  assert.deepEqual(punchItem.native.signTaskIds, ['punch-first', 'punch-second']);
  assert.equal(cancelItem.native.isNewWorkflow, false);
  assert.deepEqual(cancelItem.native.taskIds, ['604']);
  assert.deepEqual(cancelItem.native.signTaskIds, [604]);
});

test('exposes exact leave codes and calendar dates without expanding grouped leave into one interval', async () => {
  const datedLeave = { ...leave, LeaveCode: ' j02 ', LeaveType: '调休假', LeaveMode: '9',
    StartDate: '2027-01-01', EndDate: '2027-01-02', StartTime: undefined, EndTime: undefined };
  const halfDay = { ...leave, WorkItemId: 'half-day', LeaveType: 'A02', LeaveMode: '1',
    halfDayHideTime: true, StartDate: '2027-01-03', EndDate: undefined };
  const singleNew = { ...leave, WorkItemId: 'new', newWorkflow: true, displayLeaveName: '调休假',
    List: [{ EmpName: leave.EmpName, Detail: [{ LeaveId: 'A02' }] }] };
  const grouped = { ...singleNew, WorkItemId: 'group', multipleLeaveEntries: true,
    StartDate: '2027-01-05', EndDate: '2027-01-06' };
  const detail = [datedLeave, halfDay, singleNew, grouped];
  const result = await readApprovalApi(async ({ op }) => success(op === 'approval-types'
    ? [leave.formType] : { count: detail.length, detail }), { includeExceptionTimes: false });

  assert.deepEqual(result.items.map(({ leaveCode, leaveStartDate, leaveEndDate }) => [leaveCode, leaveStartDate, leaveEndDate]), [
    ['J02', '2027-01-01', '2027-01-02'], ['A02', '2027-01-03', undefined], ['A02', leave.StartDate, leave.EndDate],
    [undefined, undefined, undefined],
  ]);
  assert.equal(result.items[3].leaveGrouped, true);
});

test('fills only permitted missing leave and cancellation notes from their own detail', async () => {
  const cancellation = { formType: 'PROCESSCANCELFORM', localizedTitle: 'Leave Cancellation Request Form', EmpName: '申请人',
    BeginDate: '2026-12-08', BeginTime: '09:00', EndDate: '2026-12-08', EndTime: '10:00',
    ProcessId: 'cancel-process', WorkItemId: 'cancel-work', ApproveState: 'ACTIVE' };
  const rows = [{ ...leave, ReasonDetail: '', Reason: '', IsShowReason: 'N' }, cancellation];
  const calls = [];
  const result = await readApprovalApi(async command => {
    calls.push(command);
    if (command.op === 'approval-types') return success([...authorized, cancellation.formType]);
    if (command.op === 'approval-pending') return success({ count: rows.length, detail: rows });
    return success({ formDetail: { ProcessId: command.processId, EmpName: '申请人', Reason: '不应显示的原因',
      ReasonDetail: '请假详情中的说明', Remark: '销假详情中的说明' } });
  });
  const [leaveItem, cancellationItem] = result.items;
  assert.equal(leaveItem.reason, undefined);
  assert.equal(leaveItem.detailReason, undefined);
  assert.equal(leaveItem.detailDescription, '请假详情中的说明');
  assert.equal(cancellationItem.detailDescription, '销假详情中的说明');
  assert.deepEqual(calls.filter(call => call.op === 'approval-detail').map(call => call.workItemId), ['leave-work', 'cancel-work']);
});

test('ambiguous result requires every original work item in the signed history and absent from complete pending', async () => {
  const target = { formType: leave.formType, processId: leave.ProcessId, workItemId: leave.WorkItemId, taskIds: ['one', 'two'] };
  const current = [{ ...leave, newWorkflow: true, displayLeaveName: leave.LeaveName, List: [{ EmpName: leave.EmpName }], PriIdInfos: 'one,two' }];
  const history = [{ ...leave, newWorkflow: true, PriIdInfos: 'one,two', ApproveState: 'COMPLETING' }];
  const read = (pending, signed) => command => command.op === 'approval-types' ? success(authorized) :
    success({ count: (command.op === 'approval-history' ? signed : pending).length,
      detail: command.op === 'approval-history' ? signed : pending });
  assert.equal((await readApprovalResultApi(read([], history), target)).approved, true);
  assert.equal((await readApprovalResultApi(read(current, history), target)).approved, false);
  assert.equal((await readApprovalResultApi(read([], [{ ...history[0], PriIdInfos: 'one' }]), target)).approved, false);
  assert.equal((await readApprovalResultApi(read([], [{ ...history[0], ProcessId: 'same-visible-name-different-process' }]), target)).approved, false);
});

test('confirms a rejection only from the official rejected history for all original work items', async () => {
  const target = { formType: leave.formType, processId: leave.ProcessId, workItemId: leave.WorkItemId, taskIds: ['one', 'two'] };
  const row = { ...leave, newWorkflow: true, PriIdInfos: 'one,two' };
  const rejected = { ...row, ApproveState: 'REJECT' };
  const pending = [{ ...row, displayLeaveName: leave.LeaveName, List: [{ EmpName: leave.EmpName }] }];
  const verify = (history, queue = []) => readApprovalResultApi(async command => {
    if (command.op === 'approval-types') return success(authorized);
    assert.ok(['approval-pending', 'approval-rejection-history'].includes(command.op));
    const rows = command.op === 'approval-rejection-history' ? history : queue;
    return success({ count: rows.length, detail: rows });
  }, target, { decision: 'reject' });

  const result = await verify([rejected]);
  assert.equal(result.rejected, true);
  assert.equal(result.approved, undefined);
  assert.equal((await verify([rejected], pending)).rejected, false);
  assert.equal((await verify([{ ...rejected, ApproveState: 'COMPLETED' }])).rejected, false);
  assert.equal((await verify([{ ...rejected, ProcessId: 'another-process' }])).rejected, false);
  assert.equal((await verify([{ ...rejected, PriIdInfos: 'one' }])).rejected, false);
});

test('an unrenderable form cannot prevent exact API readback or be mistaken for a complete visible queue', async () => {
  const target = { formType: leave.formType, processId: leave.ProcessId, workItemId: leave.WorkItemId, taskIds: [leave.WorkItemId] };
  const history = [{ ...leave, ApproveState: 'COMPLETED' }];
  const request = pending => async ({ op }) => {
    if (op === 'approval-types') return success(authorized);
    const detail = op === 'approval-history' ? history : pending;
    return success({ count: detail.length, detail });
  };
  const result = await readApprovalResultApi(request([unknownForm]), target);
  assert.equal(result.approved, true);
  assert.equal(result.complete, false);
  assert.equal(result.unresolvedCount, 1);
  assert.equal((await readApprovalResultApi(request([{ ...unknownForm, WorkItemId: leave.WorkItemId }]), target)).approved, false);
});

test('distinguishes explicit blanks from unreadable, hidden, missing, or populated leave notes', async () => {
  async function inspect(header, detail) {
    return readApprovalApi(async command => {
      if (command.op === 'approval-types') return success(authorized);
      if (command.op === 'approval-pending') return success({ count: 1, detail: [{ ...leave, ReasonDetail: '', ...header }] });
      return detail ? success({ formDetail: detail }) : { error: 'UNAVAILABLE' };
    }, { allowPartial: true });
  }
  const failed = await inspect({}, null);
  assert.equal(failed.complete, false);
  assert.equal(failed.items[0].detailDescription, undefined);
  assert.equal((await inspect({ ReasonDetail: undefined }, {})).items[0].detailDescription, undefined);
  assert.equal((await inspect({ IsShowReasonDetail: 'N' }, { ReasonDetail: '' })).items[0].detailDescription, undefined);
  assert.equal((await inspect({}, { ReasonDetail: null })).items[0].detailDescription, '');
  assert.equal((await inspect({}, { data: [{ ReasonDetail: '真实理由' }] })).items[0].detailDescription, '真实理由');
  assert.equal((await inspect({}, { List: [{ Detail: [{ ReasonDetail: '已填说明' }] }] })).items[0].detailDescription, '已填说明');
});
