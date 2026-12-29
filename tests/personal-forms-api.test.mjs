import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPersonalFormsApi } from '../personal-forms-api.mjs';

const leaveType = 'PROCESSLEAVEFORM';
const punchType = 'ExceptionHandlingprocess';
const otherType = 'PROCESSOVERTIMEFORM';
const availableTypes = [leaveType, punchType, otherType];
const stamp = '2026-12-07 10:12:23';
const createdAt = Date.parse('2026-12-07T10:12:23+08:00');

function card(formType, id, fields = {}) {
  return { formType, formDetail: {
    ProcessId: id, WorkItemId: `work-${id}`, ApplyDTM: stamp, ApproveState: 'ACTIVE', ...fields,
  } };
}

function leave(id, fields = {}) {
  return card(leaveType, id, { StartDate: '2026-12-07', StartTime: '09:00:00',
    EndDate: '2026-12-07', EndTime: '09:30:00', LeaveName: '调休假Transfer Leave', ...fields });
}

function fixture(pages, types = availableTypes.map(Type => ({ Type }))) {
  const calls = [];
  const request = async op => {
    calls.push(op);
    return op.op === 'form-types' ? { ok: true, data: types } : pages[op.page - 1];
  };
  return { calls, request };
}

function page(count, detail) {
  return { ok: true, data: { count, detail } };
}

test('paginates the complete official count with the first card ApplyDTM as a stable cursor', async () => {
  const first = [leave('first', { ReasonDetail: '交通拥堵' }), ...Array.from({ length: 9 }, (_, i) => card(otherType, `other-${i}`))];
  first[9].formDetail.ApplyDTM = '2026-12-03 08:00:00';
  const source = fixture([page(11, first), page(11, [card(punchType, 'actual', {
    ExceptionDate: '2026-12-04', ExceptionName: '下班未刷卡Card Unread', ItemCounts: '1', ApproveState: 'CANCEL',
    Reason: '其他', ReasonDetail: '漏刷卡',
  })])]);

  assert.deepEqual(await readPersonalFormsApi(source.request), { forms: [{ id: 'first', processId: 'first',
    workItemId: 'work-first', type: '调休假Transfer Leave',
    status: 'ACTIVE', start: '2026-12-07 09:00', end: '2026-12-07 09:30', description: '交通拥堵', createdAt }], formCount: 11,
  punchCandidates: [{ id: 'actual', processId: 'actual', workItemId: 'work-actual', status: 'CANCEL',
    date: '2026-12-04', direction: 'departure', reason: '其他', description: '漏刷卡', createdAt }] });
  assert.deepEqual(source.calls, [{ op: 'form-types' },
    { op: 'form-heads', formTypes: [...availableTypes, 'Others'], page: 1, latestDateTime: '' },
    { op: 'form-heads', formTypes: [...availableTypes, 'Others'], page: 2, latestDateTime: stamp }]);
});

test('normalizes a multi-day leave and treats a multi-date punch head as a detail lookup range', async () => {
  const annual = leave(123, { LeaveName: '', LeaveType: '法定年假 Annual Leave', ApproveState: 'COMPLETED',
    StartDate: '2026-12-09', EndDate: '2026-12-11', StartTime: '9:00', EndTime: '18:00', ReasonDetail: '—' });
  const multiPunch = card(punchType, 'batch', { ExceptionDate: '2026-12-04 至 2026-12-07', ItemCounts: '2',
    ExceptionName: '下班未刷卡Card Unread' });
  const source = fixture([page(2, [annual, multiPunch])]);

  assert.deepEqual(await readPersonalFormsApi(source.request), { formCount: 2, forms: [{
    id: '123', processId: '123', workItemId: 'work-123', type: '法定年假 Annual Leave', status: 'COMPLETED',
    start: '2026-12-09 09:00', end: '2026-12-11 18:00', createdAt,
  }], punchCandidates: [{ id: 'batch', processId: 'batch', workItemId: 'work-batch', status: 'ACTIVE',
    startDate: '2026-12-04', endDate: '2026-12-07', createdAt }] });
});

test('keeps the official leave reason separate from its description and omits unavailable reasons', async () => {
  const source = fixture([page(4, [
    leave('visible', { Reason: '  就医  ', ReasonDetail: '个人事务' }),
    leave('blank', { Reason: '—', Remark: '预约' }),
    leave('hidden', { Reason: '就医', IsShowReason: 'N' }),
    leave('unspecified', { ReasonDetail: '临时安排' }),
  ])]);
  const { forms } = await readPersonalFormsApi(source.request);
  assert.deepEqual(forms.map(({ reason }) => reason), ['就医', undefined, undefined, undefined]);
  assert.deepEqual(forms.map(({ description }) => description), ['个人事务', '预约', undefined, '临时安排']);
  assert.ok(forms.slice(1).every(form => !Object.hasOwn(form, 'reason')));
});

test('preserves the official new-workflow name and a punch process without a work item', async () => {
  const leaveHead = leave('calendar', { LeaveName: 'J01', DisplayLeaveName: '法定年假 Annual Leave' });
  const punchHead = card(punchType, 'closed', { WorkItemId: '', ApproveState: 'COMPLETED',
    ExceptionName: '上班未刷卡', ExceptionDate: '2026-12-01', ItemCounts: 1 });
  const source = fixture([page(2, [leaveHead, punchHead])]);

  const response = await readPersonalFormsApi(source.request);
  assert.equal(response.forms?.[0].type, '法定年假 Annual Leave');
  assert.deepEqual(response.punchCandidates, [{ id: 'closed', processId: 'closed', status: 'COMPLETED',
    date: '2026-12-01', direction: 'arrival', createdAt }]);
});

test('prefers creation timestamps and keeps the list position when the official timestamp is missing', async () => {
  const actualCreation = 1796608800000;
  const source = fixture([page(5, [
    { ...leave('created'), CreateDTM: '2026-12-07T10:00:00.000+08:00' },
    leave('seconds', { ApplyDTM: actualCreation / 1000 }),
    leave('millis', { ApplyDTM: String(actualCreation) }),
    leave('unknown', { ApplyDTM: '2026-02-30 09:00:00' }),
    card(punchType, 'unknown-punch', { ApplyDTM: '', ExceptionDate: '2026-12-07', ItemCounts: 1 }),
  ])]);
  const response = await readPersonalFormsApi(source.request);
  assert.deepEqual(response.forms.map(form => form.createdAt), [actualCreation, actualCreation, actualCreation, undefined]);
  assert.equal(response.forms[3].sourceOrder, 3);
  assert.equal(response.punchCandidates[0].createdAt, undefined);
  assert.equal(response.punchCandidates[0].sourceOrder, 4);
});

test('distinguishes a verified empty result from a missing or contradictory response', async () => {
  assert.deepEqual(await readPersonalFormsApi(fixture([page(0, [])]).request), { forms: [], formCount: 0, punchCandidates: [] });
  for (const result of [page(0, undefined), page(1, []), page(0, [leave('contradiction')]), page('unavailable', [])]) {
    assert.equal((await readPersonalFormsApi(fixture([result]).request)).error, 'INCOMPLETE');
  }
  assert.equal((await readPersonalFormsApi(fixture([], [{ UnexpectedField: 'abc' }]).request)).error, 'UNAVAILABLE');
});

test('never reports a partial, repeated, or moving result as a complete set', async () => {
  const first = [leave('first')];
  for (const second of [page(2, [leave('first', { WorkItemId: 'changed' })]), page(2, []), page(3, [leave('last')])]) {
    const source = fixture([page(2, first), second]);
    assert.equal((await readPersonalFormsApi(source.request)).error, 'INCOMPLETE');
    assert.equal(source.calls.length, 3);
  }
});

test('fails closed on unreadable relevant leave rows and preserves login-required status across pages', async () => {
  const incomplete = fixture([page(1, [leave('bad', { EndTime: '', ApproveState: 'PENDING_UNKNOWN' })])]);
  assert.equal((await readPersonalFormsApi(incomplete.request)).error, 'INCOMPLETE');
  const signedOut = fixture([page(2, [leave('first')]), { ok: false, error: 'LOGIN_REQUIRED' }]);
  assert.equal((await readPersonalFormsApi(signedOut.request)).error, 'LOGIN_REQUIRED');
});

test('does not request another page after the read deadline', async () => {
  const source = fixture([page(20, [leave('first')])]);
  const response = await readPersonalFormsApi(source.request, { deadline: Date.now() - 1 });
  assert.equal(response.error, 'INCOMPLETE');
  assert.deepEqual(source.calls, []);
});

test('forwards an explicitly requested period and keeps unscoped reads unchanged', async () => {
  const source = fixture([page(0, [])]);
  const period = { start: '2026-11-26', end: '2026-12-25' };
  const response = await readPersonalFormsApi(source.request, { period });
  assert.equal(response.formCount, 0);
  assert.deepEqual(source.calls.at(-1), { op: 'form-heads', formTypes: [...availableTypes, 'Others'],
    page: 1, latestDateTime: '', period });
});

test('reads only authorized leave forms, without changing the official submission window', async () => {
  const source = fixture([page(2, [leave('first')]), page(2, [leave('last')])]);
  const response = await readPersonalFormsApi(source.request, { leaveOnly: true });
  assert.deepEqual(response.forms.map(form => form.processId), ['first', 'last']);
  assert.deepEqual(source.calls, [{ op: 'form-types' },
    { op: 'form-heads', formTypes: [leaveType], page: 1, latestDateTime: '' },
    { op: 'form-heads', formTypes: [leaveType], page: 2, latestDateTime: stamp }]);

  const unauthorized = fixture([], [{ Type: punchType }]);
  const unexpectedType = fixture([page(1, [card(punchType, 'unrelated')])]);
  assert.equal((await readPersonalFormsApi(unauthorized.request, { leaveOnly: true })).error, 'LEAVE_TYPE_UNAVAILABLE');
  assert.deepEqual(unauthorized.calls, [{ op: 'form-types' }]);
  assert.equal((await readPersonalFormsApi(unexpectedType.request, { leaveOnly: true })).error, 'INCOMPLETE');
});


test('preserves a personal form’s own compound work item from the card or the detail', async () => {
  const result = await readPersonalFormsApi(fixture([page(2, [
    { ...leave('A', { WorkItemId: '' }), ProcessId: 'A', WorkItemId: 'A|1' },
    card(punchType, 'B', { WorkItemId: 'B|2', ExceptionDate: '2026-12-07' }),
  ])]).request);
  assert.equal(result.forms[0].workItemId, 'A|1');
  assert.equal(result.punchCandidates[0].workItemId, 'B|2');
  for (const work of ['other|1', 'B|x', 'B|1&other=1', 'B|', 'B|2|3']) {
    const other = await readPersonalFormsApi(fixture([page(1, [card(punchType, 'B', { WorkItemId: work })])]).request);
    assert.ok(other.error);
  }
});
