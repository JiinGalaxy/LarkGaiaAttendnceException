import assert from 'node:assert/strict';
import test from 'node:test';
import { approvalBody, hasVerifiedApproval, isOrdinaryLeave, matchPendingLeave } from '../approval-api-records.mjs';

const leaveName = '调休假Transfer Leave';
const oldSettings = { isNewWorkflow: false, leaveTitle: 'Leave request Form' };
const newSettings = { ...oldSettings, isNewWorkflow: true };
const answer = { title: `Leave request Form - ${leaveName}`, applicant: '测试人', employeeNumber: 'E1',
  period: '2026-12-01 09:00 至 2026-12-01 10:00', reason: '其他', description: '第一行\n第二行' };
const row = { formType: 'PROCESSLEAVEFORM', ProcessId: 98, WorkItemId: 173,
  EmpName: '测试人', employeeId: 'E1', LeaveName: leaveName, StartDate: '2026-12-01', EndDate: '2026-12-01',
  StartTime: '09:00', EndTime: '10:00', Reason: '其他', ReasonDetail: '第一行\n第二行',
  IsShowReason: 'Y', IsShowReasonDetail: 'Y' };

function reviewed(extras = {}, number = '') {
  const record = { ...answer, ...extras };
  return { ...record, id: JSON.stringify([record.title, record.applicant, number, record.period]) };
}

test('routes known leave titles without including cancellation or other form types', () => {
  assert.equal(isOrdinaryLeave(reviewed()), true);
  assert.equal(isOrdinaryLeave({ title: '请假申请单 - 法定年假' }), true);
  assert.equal(isOrdinaryLeave({ title: 'Leave Cancellation Request Form' }), false);
  assert.equal(isOrdinaryLeave({ title: '销假申请单' }), false);
});

test('maps one exact old-workflow row and preserves numeric IDs in the signing body', () => {
  const target = matchPendingLeave(reviewed(), [row], oldSettings);
  assert.deepEqual(target, { processId: 98, workItemId: 173, taskIds: [173], isNewWorkflow: false });
  assert.deepEqual(approvalBody(target, '同意'), {
    SignFormInfosByNewWorkFlow: null,
    SignFormInfosByOldWorkFlow: [{ WorkItemId: 173, Comment: '同意', SignType: 'A', OTType: false,
      OTParams: null, ProcessHisApproversId: null }],
  });
});

test('rejects changed reviewed details and ambiguous matches without relying on title keywords', () => {
  for (const changed of [{ LeaveName: '年假' }, { EmpName: '其他人' }, { employeeId: 'E2' }, { EndTime: '11:00' },
    { Reason: '事假' }, { ReasonDetail: '变更了' }, { formType: 'PROCESSLEAVEDECLINEFORM' }]) {
    assert.equal(matchPendingLeave(reviewed(), [{ ...row, ...changed }], oldSettings), null);
  }
  assert.equal(matchPendingLeave(reviewed(), [row, { ...row, WorkItemId: 174 }], oldSettings), null);
  assert.equal(matchPendingLeave(reviewed(), [row, { ...row, WorkItemId: 174, Reason: '事假' }], oldSettings), null);
  assert.equal(matchPendingLeave(reviewed(), [row, { ...row, WorkItemId: 174, ReasonDetail: '变更了' }], oldSettings), null);
  assert.equal(matchPendingLeave(reviewed(), [row, { ...row, EmpName: '其他人' }], oldSettings), null);
  assert.equal(matchPendingLeave(reviewed(), [row], {}), null);
});

test('matches the official new-workflow display name and deduplicates exact grouped work item IDs', () => {
  const newRow = { ...row, EmpName: '其他人', List: [{ EmpName: '测试人' }], subFormCount: 1,
    LeaveName: '内部名称', DisplayLeaveName: leaveName, PriIdInfos: 'part-one,part-two,part-one' };
  const target = matchPendingLeave(reviewed(), [newRow], newSettings);
  assert.deepEqual(target, { processId: 98, workItemId: 173, taskIds: ['part-one', 'part-two'], isNewWorkflow: true });
  assert.deepEqual(approvalBody(target, '同意').SignFormInfosByNewWorkFlow.map(item => item.WorkItemId), ['part-one', 'part-two']);
  assert.equal(matchPendingLeave(reviewed(), [{ ...newRow, PriIdInfos: 'part-one,,part-two' }], newSettings), null);
});

test('matches date-only leave modes in both workflow variants', () => {
  const datesOnly = { ...row, EndDate: '2026-12-02', LeaveMode: '9', DisplayLeaveName: leaveName,
    subFormCount: 1, List: [{ EmpName: '测试人' }] };
  const reviewedDates = reviewed({ period: '2026-12-01 至 2026-12-02' });
  assert.ok(matchPendingLeave(reviewedDates, [datesOnly], oldSettings));
  assert.ok(matchPendingLeave(reviewedDates, [datesOnly], newSettings));
});

test('requires the exact visible form number and creator for grouped cards without a period', () => {
  const groupRow = { ...row, subFormCount: 2, CreateEmpName: '测试创建人', FormNumber: 'F-1', PriIdInfos: 'part-one,part-two' };
  const group = { title: 'Leave request Form', applicant: '测试创建人', period: '', employeeNumber: undefined,
    reason: undefined, description: undefined };
  assert.ok(matchPendingLeave(reviewed(group, 'F-1'), [groupRow], newSettings));
  assert.equal(matchPendingLeave(reviewed(group), [groupRow], newSettings), null);
  assert.equal(matchPendingLeave(reviewed(group, 'F-9'), [groupRow], newSettings), null);
});

test('requires the same process and work item in the approved history and absence from pending', () => {
  const target = matchPendingLeave(reviewed(), [row], oldSettings);
  const completed = { ...row, ApproveState: 'COMPLETED', WorkItemId: '173' };
  assert.equal(hasVerifiedApproval(target, [completed], []), true);
  assert.equal(hasVerifiedApproval(target, [completed], [row]), false);
  assert.equal(hasVerifiedApproval(target, [{ ...completed, ProcessId: 111 }], []), false);
  assert.equal(hasVerifiedApproval(target, [{ ...completed, WorkItemId: 'wrong' }], []), false);
  assert.equal(hasVerifiedApproval(target, [{ ...completed, ApproveState: 'ACTIVE' }], []), true);
  assert.equal(hasVerifiedApproval(target, [{ ...completed, ApproveState: 'ACTIVE' }], [row]), false);
  assert.equal(hasVerifiedApproval(target, [{ ...completed, ApproveState: 'REJECT' }], []), false);
  assert.equal(hasVerifiedApproval(target, [completed, completed], []), false);
});

test('confirms the exact signed work item while the rest of the process is still completing', () => {
  const target = matchPendingLeave(reviewed(), [row], oldSettings);
  const completing = { ...row, ApproveState: 'COMPLETING' };
  assert.equal(hasVerifiedApproval(target, [completing], []), true);
  assert.equal(hasVerifiedApproval(target, [completing], [row]), false);
});

test('a returned row with a terminal approval status cannot be used as a pending task', () => {
  for (const ApproveState of ['COMPLETED', 'REJECT', 'CANCEL', 'Skip', 'AutoCompleted', 'ForceCompleted']) {
    assert.equal(matchPendingLeave(reviewed(), [{ ...row, ApproveState }], oldSettings), null);
  }
});

test('requires completed evidence for every submitted member of a new-workflow group', () => {
  const target = { processId: 98, workItemId: 173, taskIds: ['part-one', 'part-two'], isNewWorkflow: true };
  const complete = { ...row, ApproveState: 'COMPLETED' };
  const group = { ...complete, PriIdInfos: 'part-one,part-two' };
  const partOne = { ...complete, WorkItemId: 'part-one' };
  const partTwo = { ...complete, WorkItemId: 'part-two' };
  assert.equal(hasVerifiedApproval(target, [group], []), true);
  assert.equal(hasVerifiedApproval(target, [partOne, partTwo], []), true);
  assert.equal(hasVerifiedApproval(target, [complete], []), false);
  assert.equal(hasVerifiedApproval(target, [partOne], []), false);
  assert.equal(hasVerifiedApproval(target, [partOne, partTwo], [{ ...partTwo, ApproveState: 'ACTIVE' }]), false);
  assert.equal(hasVerifiedApproval(target, [group, { ...partTwo, ApproveState: 'REJECT' }], []), false);
  assert.equal(hasVerifiedApproval(target, [{ ...group, PriIdInfos: 'part-one,part-two,part-three' }], []), false);
});
