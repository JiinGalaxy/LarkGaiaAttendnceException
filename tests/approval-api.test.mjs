import assert from 'node:assert/strict';
import test from 'node:test';
import { submitBoundApproval, submitLeaveApproval } from '../approval-api.mjs';

const paths = {
  authorized: '/v5/History/GetUsingAuthorizedForms',
  pending: '/v5.2/Approve/GetDirectorToBeSingnedFormsHeadInfo',
  history: '/v5.3/Approve/GetDirectorSignedHistoryFormsHeadInfo',
  opinion: '/Approve/GetFormParameters',
  sign: '/v1/Approve/SignOffEmployeeFormRequest',
};
const formType = 'PROCESSLEAVEFORM';
const title = 'Leave request Form - 调休假Transfer Leave';
const period = '2026-12-01 09:00 至 2026-12-01 10:00';
const record = { id: JSON.stringify([title, '测试员工', '', period]), title, applicant: '测试员工', period, reason: '其他', employeeNumber: 'test-1' };
const pending = {
  formType, WorkItemId: 'test-task', ProcessId: 'test-process', employeeId: 'test-1', EmpName: '测试员工',
  DisplayLeaveName: '调休假Transfer Leave', LeaveName: '调休假Transfer Leave', Reason: '其他',
  ApproveState: 'ACTIVE', IsShowReason: 'Y', FormNumber: 'test-form',
  StartDate: '2026-12-01', StartTime: '09:00', EndDate: '2026-12-01', EndTime: '10:00', ApplyDTM: '2026-12-01 08:30:00',
};
const signed = { ...pending, ApproveState: 'COMPLETED' };

function mock({ pendingBefore = [pending], pendingAfter = [], historyAfter = [signed], signResult,
  approveOpinionMode = '1', signThrows = false, defaultComment = '同意（官方默认）', historyDisconnects = 0 } = {}) {
  const calls = [];
  let writes = 0;
  const list = detail => ({ ok: true, data: { count: detail.length, detail } });
  return { calls, run: options => submitLeaveApproval(record, async request => {
    calls.push(request);
    if (request.operation === 'settings') {
      return { ok: true, data: { workflows: [{ FormType: formType, IsUseNewWorkflow: false }],
        isNewWorkflow: false, leaveTitle: 'Leave request Form', approveOpinionMode } };
    }
    if (request.route === paths.authorized) return { ok: true, data: [{ Type: formType }] };
    if (request.route === paths.pending) return list(writes ? pendingAfter : pendingBefore);
    if (request.route === paths.history) {
      if (!writes || historyDisconnects-- > 0) throw Object.assign(new Error('simulated injection error'), {
        code: 'SOURCE_EXECUTION_FAILED',
      });
      const history = typeof historyAfter === 'function' ? historyAfter(request.params) : historyAfter;
      return Array.isArray(history) ? list(history) : { ok: true, data: history };
    }
    if (request.route === paths.opinion) return { ok: true, data: { ApproveComment: defaultComment } };
    if (request.route === paths.sign) {
      writes++;
      if (signThrows) throw new Error('simulated connection loss');
      return signResult ?? { ok: true, submissionAttempted: true };
    }
    assert.fail(`unexpected route ${request.route}`);
  }, { opinion: '同意', expiresAt: Date.now() + 59_000, ...options }), get writes() { return writes; } };
}

test('submits the reviewed work item once and requires official signed and pending readback', async () => {
  const api = mock();
  const result = await api.run();
  assert.equal(result.status, 'approved');
  assert.equal(api.writes, 1);
  const signedRequest = api.calls.find(call => call.route === paths.sign);
  assert.deepEqual(signedRequest.params, { SignFormInfosByNewWorkFlow: null, SignFormInfosByOldWorkFlow: [
    { WorkItemId: 'test-task', SignType: 'A', Comment: '同意', OTType: false, OTParams: null, ProcessHisApproversId: null },
  ] });
  assert.equal(api.calls.some(call => call.route === paths.opinion), false);
  assert.equal(api.calls.at(-1).route, paths.pending);
  const historyRequest = api.calls.find(call => call.route === paths.history);
  assert.ok(api.calls.indexOf(historyRequest) > api.calls.indexOf(signedRequest));
  assert.equal(historyRequest.params.SearchCriteria, 'test-form');
  assert.equal(historyRequest.params.formStatus, 'Completed');
  assert.equal(historyRequest.params.formUseWorkflowInfos.length, 1);
});

test('signals a normal write receipt once and never uses a successful read as the receipt', async () => {
  for (const signThrows of [false, true]) {
    const api = mock({ signThrows });
    const steps = [];
    await api.run({ onProgress: phase => steps.push(phase), onAccepted: () => steps.push('accepted') });
    assert.deepEqual(steps, signThrows ? ['pending', 'submit', 'verify'] : ['pending', 'submit', 'accepted', 'verify']);
  }
});

test('deferred verification returns an accepted receipt without any per-record readback', async () => {
  const api = mock();
  const steps = [];
  const result = await api.run({ deferVerification: true,
    onProgress: phase => steps.push(phase), onAccepted: () => steps.push('accepted'),
  });
  assert.equal(result.id, record.id);
  assert.equal(result.status, 'accepted');
  assert.equal(api.writes, 1);
  assert.equal(api.calls.at(-1).route, paths.sign);
  assert.deepEqual(steps, ['pending', 'submit', 'accepted']);
});

test('deferred verification keeps a lost receipt unconfirmed and exposes read-only recovery', async () => {
  const api = mock({ signThrows: true });
  let recheck;
  const result = await api.run({ deferVerification: true, onAccepted: () => assert.fail('receipt was lost'),
    onDispatch(callback, target) {
      assert.equal(target.workItemId, pending.WorkItemId);
      recheck = callback;
    },
  });
  assert.equal(result.status, 'unconfirmed');
  assert.equal(api.calls.at(-1).route, paths.sign);
  const before = api.calls.length;
  assert.equal(await recheck(Date.now() + 10_000), true);
  assert.ok(api.calls.slice(before).every(call => [paths.history, paths.pending].includes(call.route)));
  assert.equal(api.writes, 1);
});

test('accepts the current approver’s signed work item while the full leave workflow remains active', async () => {
  const api = mock({ historyAfter: [{ ...signed, ApproveState: 'ACTIVE' }] });
  assert.equal((await api.run()).status, 'approved');
  assert.equal(api.writes, 1);
  assert.equal(api.calls.find(call => call.route === paths.history).params.formStatus, 'Completed');
});

test('rechecks every unfiltered approved page when form number and applicant searches miss an exact signed task', async () => {
  const otherRows = Array.from({ length: 10 }, (_, index) => ({
    ...signed, WorkItemId: `other-task-${index}`, ProcessId: `other-process-${index}`,
  }));
  const api = mock({ historyAfter(params) {
    if (params.SearchCriteria !== '') return [];
    const detail = params.page === 1 ? otherRows : [{ ...signed, ApproveState: 'ACTIVE' }];
    return { count: 11, detail };
  } });
  assert.equal((await api.run()).status, 'approved');
  assert.equal(api.writes, 1);
  const history = api.calls.filter(call => call.route === paths.history).map(call => call.params);
  assert.deepEqual(history.map(({ SearchCriteria, page }) => [SearchCriteria, page]),
    [['test-form', 1], ['测试员工', 1], ['', 1], ['', 2]]);
  assert.ok(history.every(({ formStatus }) => formStatus === 'Completed'));
  assert.equal(history.at(-1).latestDateTime, signed.ApplyDTM);
  assert.equal(api.calls.at(-1).route, paths.pending);
});

test('read-only recheck can recover a delayed unfiltered history match without resubmitting', async () => {
  let ready = false;
  const api = mock({ signThrows: true, historyAfter: params =>
    ready && params.SearchCriteria === '' ? [{ ...signed, ApproveState: 'ACTIVE' }] : [] });
  let recheck;
  const result = await api.run({ onDispatch(callback, target) {
    assert.equal(target?.workItemId, signed.WorkItemId);
    assert.equal(target?.processId, signed.ProcessId);
    recheck = callback;
  } });
  assert.equal(result.status, 'unconfirmed');
  ready = true;
  const before = api.calls.length;
  assert.equal(await recheck(Date.now() + 10_000), true);
  assert.equal(api.writes, 1);
  assert.ok(api.calls.slice(before).every(call => [paths.history, paths.pending].includes(call.route)));
});

test('does not write if the reviewed person/time match multiple authoritative pending tasks', async () => {
  const api = mock({ pendingBefore: [pending, { ...pending, WorkItemId: 'another-task', ProcessId: 'different-process' }] });
  assert.equal((await api.run()).status, 'not-submitted');
  assert.equal(api.writes, 0);
});

test('does not sign a task absent from the fresh pending response', async () => {
  const api = mock({ pendingBefore: [] });
  assert.equal((await api.run()).status, 'not-submitted');
  assert.equal(api.writes, 0);
});

test('retries a disconnected history read after signing without repeating the write', async () => {
  const api = mock({ historyDisconnects: 1 });
  const progress = [];
  assert.equal((await api.run({ onProgress: stage => progress.push(stage) })).status, 'approved');
  assert.equal(api.writes, 1);
  assert.equal(api.calls.filter(call => call.route === paths.history).length, 2);
  assert.deepEqual(progress, ['pending', 'submit', 'verify']);
});

test('keeps a conflicting signed status or a task still in pending unconfirmed', async () => {
  const conflicting = mock({ historyAfter: [{ ...signed, ApproveState: 'REJECT' }] });
  assert.equal((await conflicting.run()).status, 'unconfirmed');
  const stillPending = mock({ pendingAfter: [pending] });
  assert.equal((await stillPending.run()).status, 'unconfirmed');
  assert.equal(conflicting.writes, 1);
  assert.equal(stillPending.writes, 1);
});

test('does not retry a lost write and confirms only when exact official readback proves the change', async () => {
  const lost = mock({ signThrows: true, historyAfter: [{ ...signed, WorkItemId: 'unrelated-task' }] });
  assert.equal((await lost.run()).status, 'unconfirmed');
  assert.equal(lost.writes, 1);
  const completed = mock({ signThrows: true });
  assert.equal((await completed.run()).status, 'approved');
  assert.equal(completed.writes, 1);
});

test('rechecks the originally dispatched work item after a lost response without signing again', async () => {
  const historyAfter = [{ ...signed, WorkItemId: 'same-process-next-task' }];
  const pendingAfter = [pending];
  const api = mock({ signThrows: true, historyAfter, pendingAfter });
  let recheck;
  const result = await api.run({ onDispatch(callback) {
    assert.equal(api.writes, 0);
    recheck = callback;
  } });
  assert.equal(result.status, 'unconfirmed');
  assert.equal(typeof recheck, 'function');

  const before = api.calls.length;
  assert.equal(await recheck(Date.now() - 1), false);
  assert.equal(api.calls.length, before);
  pendingAfter.length = 0;
  assert.equal(await recheck(Date.now() + 10_000), false);
  historyAfter[0] = signed;
  pendingAfter.push(pending);
  assert.equal(await recheck(Date.now() + 10_000), false);
  pendingAfter.length = 0;
  assert.equal(await recheck(Date.now() + 10_000), true);
  assert.equal(api.writes, 1);
  const rereads = api.calls.slice(before);
  assert.ok(rereads.some(call => call.route === paths.history && call.params.formStatus === 'Completed'));
  assert.ok(rereads.some(call => call.route === paths.pending));
  assert.ok(rereads.every(call => [paths.history, paths.pending].includes(call.route)));
});

test('retains WE-Time defaults when the tenant does not show an opinion box', async () => {
  const api = mock({ approveOpinionMode: '0' });
  assert.equal((await api.run()).status, 'approved');
  assert.equal(api.calls.filter(call => call.route === paths.opinion).length, 1);
  assert.equal(api.calls.find(call => call.route === paths.sign).params.SignFormInfosByOldWorkFlow[0].Comment, '同意（官方默认）');
});

test('uses the reviewed opinion when WE-Time returns a configuration without a default', async () => {
  const api = mock({ approveOpinionMode: '0', defaultComment: null });
  assert.equal((await api.run()).status, 'approved');
  assert.equal(api.calls.find(call => call.route === paths.sign).params.SignFormInfosByOldWorkFlow[0].Comment, '同意');
});

test('legacy leave rejection preserves the reviewed opinion and recovers only through rejected history', async () => {
  const api = mock({ approveOpinionMode: '0', signThrows: true, historyAfter(params) {
    return params.formStatus === 'Reject' ? [{ ...signed, ApproveState: 'REJECT' }] : [];
  } });
  let recheck;
  const result = await api.run({ decision: 'reject', opinion: '不同意', deferVerification: true,
    onDispatch(callback) { recheck = callback; },
  });
  assert.equal(result.status, 'unconfirmed');
  assert.equal(api.calls.some(call => call.route === paths.opinion), false);
  assert.equal(await recheck(Date.now() + 5_000), true);
  assert.equal(api.writes, 1);
  assert.deepEqual(api.calls.find(call => call.route === paths.sign).params.SignFormInfosByOldWorkFlow[0],
    { WorkItemId: pending.WorkItemId, Comment: '不同意', SignType: 'R', OTType: false, OTParams: null, ProcessHisApproversId: null });
  assert.ok(api.calls.filter(call => call.route === paths.history).every(call => call.params.formStatus === 'Reject'));
});

test('an expired command has no official side effects', async () => {
  const api = mock();
  assert.equal((await api.run({ expiresAt: Date.now() - 10 })).status, 'not-submitted');
  assert.equal(api.calls.length, 0);
});

const punchApprovalType = 'ExceptionHandlingprocess';
const cancellationApprovalType = 'PROCESSCANCELFORM';
const boundPunch = { formType: punchApprovalType, processId: 'punch-process', workItemId: '173', taskIds: ['173'],
  signTaskIds: [173], isNewWorkflow: false };
const boundCancellation = { formType: cancellationApprovalType, processId: 'cancel-process', workItemId: 'cancel-group',
  taskIds: ['cancel-1', 'cancel-2'], signTaskIds: ['cancel-1', 'cancel-2'], isNewWorkflow: true };

function boundMock({ workflows = [{ FormType: cancellationApprovalType, IsUseNewWorkflow: true }],
  approveOpinionMode = '1', signResult = { ok: true }, signError } = {}) {
  const calls = [];
  return { calls, run: (target = boundPunch, options = {}) => {
    const expiresAt = options.expiresAt ?? Date.now() + 10_000;
    return submitBoundApproval(target, (command, behavior) => {
      calls.push({ ...command, readOnly: behavior?.readOnly === true });
      if (command.operation === 'settings') {
        return { ok: true, data: { workflows, approveOpinionMode } };
      }
      if (command.route === paths.opinion) return { ok: true, data: { ApproveComment: '官方意见' } };
      assert.equal(command.route, paths.sign);
      if (signError) throw signError;
      return signResult;
    }, { opinion: '同意', expiresAt, ...options });
  } };
}

test('bound punch uses the original numeric work item and the old workflow when no type setting exists', async () => {
  const api = boundMock();
  const stages = [];
  const result = await api.run(boundPunch, {
    onProgress: stage => stages.push(stage), onDispatch() {
      assert.equal(api.calls.length, 1);
      stages.push('dispatched');
    }, onAccepted: () => stages.push('accepted'),
  });
  assert.equal(result.status, 'accepted');
  assert.deepEqual(stages, ['pending', 'submit', 'dispatched', 'accepted']);
  assert.deepEqual(api.calls.map(command => [command.operation ?? command.route, command.readOnly]),
    [['settings', true], [paths.sign, false]]);
  assert.deepEqual(api.calls[1].params, { SignFormInfosByNewWorkFlow: null, SignFormInfosByOldWorkFlow: [
    { WorkItemId: 173, Comment: '同意', SignType: 'A', OTType: false, OTParams: null, ProcessHisApproversId: null },
  ] });
});

test('bound cancellation submits all exact child work items once and applies the official default opinion', async () => {
  const api = boundMock({ approveOpinionMode: '0' });
  const result = await api.run(boundCancellation);
  assert.equal(result.status, 'accepted');
  assert.deepEqual(api.calls.map(command => command.operation ?? command.route), ['settings', paths.opinion, paths.sign]);
  assert.deepEqual(api.calls[1].params, { formType: 'ALL' });
  assert.equal(api.calls[1].readOnly, true);
  const params = api.calls[2].params;
  assert.equal(params.SignFormInfosByOldWorkFlow, null);
  assert.deepEqual(params.SignFormInfosByNewWorkFlow.map(row => [row.WorkItemId, row.Comment]),
    [['cancel-1', '官方意见'], ['cancel-2', '官方意见']]);
});

test('bound rejection sends the reviewed opinion for all supported forms without substituting the official default', async () => {
  for (const target of [boundPunch, boundCancellation, { ...boundPunch, formType }]) {
    const api = boundMock({ approveOpinionMode: '0' });
    const result = await api.run(target, { decision: 'reject', opinion: '资料不齐，需补充' });
    assert.equal(result.status, 'accepted');
    assert.deepEqual(api.calls.map(command => command.operation ?? command.route), ['settings', paths.sign]);
    const body = api.calls.at(-1).params;
    const items = target.isNewWorkflow ? body.SignFormInfosByNewWorkFlow : body.SignFormInfosByOldWorkFlow;
    assert.deepEqual(items.map(row => [row.WorkItemId, row.SignType, row.Comment]),
      target.signTaskIds.map(id => [id, 'R', '资料不齐，需补充']));
  }
});

test('a rejection requires an opinion and does not authorize a page fallback', async () => {
  const blank = boundMock();
  assert.equal((await blank.run(boundPunch, { decision: 'reject', opinion: ' ' })).status, 'not-submitted');
  assert.equal(blank.calls.some(call => call.route === paths.sign), false);
  const signResult = { error: 'INVALID_REQUEST', submissionAttempted: false };
  const bound = await boundMock({ signResult }).run(boundPunch, { decision: 'reject', opinion: '不同意' });
  const leave = await mock({ signResult }).run({ decision: 'reject', opinion: '不同意' });
  for (const result of [bound, leave]) {
    assert.equal(result.status, 'not-submitted');
    assert.equal(result.useOfficialPage, undefined);
  }
});

test('bound approval fails closed on wrong types, mismatched or duplicate IDs, and changed workflow settings', async () => {
  for (const target of [{ ...boundPunch, formType }, { ...boundPunch, processId: 'undefined' },
    { ...boundPunch, workItemId: 'wrong-task' }, { ...boundPunch, signTaskIds: [174] },
    { ...boundCancellation, signTaskIds: ['cancel-2', 'cancel-1'] },
    { ...boundCancellation, taskIds: ['cancel-1', 'cancel-1'], signTaskIds: ['cancel-1', 'cancel-1'] }]) {
    const api = boundMock();
    assert.equal((await api.run(target)).status, 'not-submitted');
    assert.equal(api.calls.some(call => call.route === paths.sign), false);
  }
  for (const workflows of [[{ FormType: punchApprovalType, IsUseNewWorkflow: true }],
    [{ FormType: punchApprovalType, IsUseNewWorkflow: false }, { FormType: punchApprovalType, IsUseNewWorkflow: false }],
    [{ FormType: punchApprovalType, IsUseNewWorkflow: 'false' }]]) {
    const api = boundMock({ workflows });
    assert.equal((await api.run()).status, 'not-submitted');
    assert.equal(api.calls.some(call => call.route === paths.sign), false);
  }
});

test('bound approval never retries a possible write and only allows fallback on explicit prewrite transport rejection', async () => {
  for (const [options, status, useOfficialPage] of [[{ signError: new Error('lost receipt') }, 'unconfirmed', undefined],
    [{ signResult: { error: 'INVALID_REQUEST', submissionAttempted: true } }, 'unconfirmed', undefined],
    [{ signResult: { error: 'INVALID_REQUEST', submissionAttempted: false } }, 'not-submitted', true],
    [{ signResult: { error: 'CLIENT_UNAVAILABLE', submissionAttempted: false } }, 'not-submitted', undefined]]) {
    const api = boundMock(options);
    const result = await api.run(boundCancellation, { onAccepted: () => assert.fail('receipt did not confirm success') });
    assert.equal(result.status, status);
    assert.equal(result.useOfficialPage, useOfficialPage);
    assert.equal(api.calls.filter(call => call.route === paths.sign).length, 1);
  }
});

test('bound approval cannot dispatch after the deadline or if the workbench guard rejects it', async t => {
  const expired = boundMock();
  assert.equal((await expired.run(boundPunch, { expiresAt: 0 })).status, 'not-submitted');
  assert.equal(expired.calls.length, 0);
  const abort = boundMock();
  assert.equal((await abort.run(boundPunch, { onDispatch() { throw new Error('Workbench moved'); } })).status, 'not-submitted');
  assert.equal(abort.calls.some(call => call.route === paths.sign), false);
  let now = 1_000;
  t.mock.method(Date, 'now', () => now);
  const delayed = boundMock();
  const result = await delayed.run(boundPunch, { expiresAt: 2_000, onDispatch() { now = 2_000; } });
  assert.equal(result.status, 'not-submitted');
  assert.equal(delayed.calls.some(call => call.route === paths.sign), false);
});
