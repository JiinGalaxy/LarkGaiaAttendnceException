import assert from 'node:assert/strict';
import test from 'node:test';
import { readPunchRecordsApi } from '../punch-read-api.mjs';

const firstDate = '2026-12-07';
const secondDate = '2026-12-08';

function head(processId, date = firstDate, fields = {}) {
  return { id: processId, processId, date, status: 'ACTIVE', ...fields };
}

function legacy(processId, ...data) {
  return { ok: true, data: { formDetail: { ProcessId: processId, data } } };
}

test('reads selected legacy correction details using only the official modified punch time', async () => {
  const calls = [];
  const candidates = [
    head('matching', firstDate, { workItemId: 'work-1', direction: 'arrival' }),
    head('unrelated', secondDate),
    head('retired', firstDate, { status: 'CANCEL' }),
    head('rejected', firstDate, { status: 'REJECT' }),
  ];
  const result = await readPunchRecordsApi(async command => {
    calls.push(command);
    return legacy(command.processId, {
      ExceptionDate: firstDate, ActualPunchTime: '08:55', PlanPunchTime: '08:45', ModifiedPunchTime: '9:00',
    });
  }, candidates, { dates: [firstDate] });

  assert.deepEqual(calls, [{ op: 'punch-detail', processId: 'matching', workItemId: 'work-1' }]);
  assert.deepEqual(result, {
    punchForms: [{ id: 'matching', date: firstDate, time: '09:00', status: 'ACTIVE', direction: 'arrival' }],
    complete: true, completeDates: [firstDate],
  });
});

test('displays a canceled nested correction using its head status and detail reason', async () => {
  const createdAt = Date.parse('2026-12-09T10:00:00+08:00');
  const result = await readPunchRecordsApi(async command => {
    assert.deepEqual(command, { op: 'punch-detail', processId: 'canceled' });
    return { ok: true, data: { formDetail: { formType: 'ExceptionHandlingprocess', ProcessId: 'canceled', List: [{ Detail: [{
      ExceptionDate: `${secondDate}T00:00:00.000`, ModifiedPunchTime: `${secondDate} 18:00:00`,
      ExceptionName: '下班未刷卡Card Unread', ApproveState: 'ACTIVE', Reason: '其他', ReasonDetail: '已重新核对',
    }] }] } } };
  }, [head('canceled', secondDate, { status: 'CANCEL', reason: '旧原因', description: '旧说明', createdAt })], {
    dates: [secondDate], forDisplay: true,
  });

  assert.deepEqual(result, { punchForms: [{ id: 'canceled', date: secondDate, time: '18:00', status: 'CANCEL',
    direction: 'departure', reason: '其他', description: '已重新核对', createdAt }], complete: true, completeDates: [secondDate] });
});

test('uses individual process identifiers in a multi-entry official application', async () => {
  const result = await readPunchRecordsApi(async () => ({ ok: true, data: { formDetail: { List: [
    { Detail: [{ ProcessId: 'entry-2', ExceptionDate: secondDate, ModifiedPunchTime: '18:00' }] },
    { Detail: [{ ProcessId: 'entry-1', ExceptionDate: firstDate, ModifiedPunchTime: '09:00' }] },
  ] } } }), [{ processId: 'parent', status: 'COMPLETED', startDate: firstDate, endDate: secondDate }], {
    dates: [firstDate, secondDate],
  });

  assert.deepEqual(result, {
    punchForms: [{ id: 'entry-2', date: secondDate, time: '18:00', status: 'COMPLETED' },
      { id: 'entry-1', date: firstDate, time: '09:00', status: 'COMPLETED' }],
    complete: true, completeDates: [firstDate, secondDate],
  });
});

test('display records retain the parent approval identifiers for multi-entry punches', async () => {
  const { punchForms } = await readPunchRecordsApi(async () => legacy('parent',
    { ProcessId: 'entry-1', ExceptionDate: firstDate, ModifiedPunchTime: '09:00' },
    { ProcessId: 'entry-2', ExceptionDate: firstDate, ModifiedPunchTime: '18:00' }),
  [head('parent', firstDate, { workItemId: 'work' })], { dates: [firstDate], forDisplay: true });
  assert.deepEqual(punchForms.map(form => [form.id, form.processId, form.workItemId]), [
    ['entry-1', 'parent', 'work'], ['entry-2', 'parent', 'work'],
  ]);
});

test('leaves an unreadable date incomplete while preserving verified dates and records', async () => {
  const result = await readPunchRecordsApi(async ({ processId }) => processId === 'incomplete'
    ? legacy(processId, { ExceptionDate: firstDate, PlanPunchTime: '09:00' })
    : legacy(processId, { ExceptionDate: secondDate, ModifiedPunchTime: '09:00' }),
  [head('incomplete'), head('verified', secondDate)], { dates: [firstDate, secondDate], forDisplay: true });

  assert.deepEqual(result, { punchForms: [{ id: 'verified', date: secondDate, time: '09:00', status: 'ACTIVE' }],
    complete: false, completeDates: [secondDate] });
});

test('fails closed when the detail identity, declared date or direction changes', async () => {
  for (const detail of [
    legacy('another-id', { ExceptionDate: firstDate, ModifiedPunchTime: '09:00' }),
    legacy('expected', { ExceptionDate: secondDate, ModifiedPunchTime: '09:00' }),
    legacy('expected', { ExceptionDate: firstDate, ModifiedPunchTime: `${secondDate}T09:00:00` }),
    legacy('expected', { ExceptionDate: firstDate, ModifiedPunchTime: '18:00', ExceptionName: '下班未刷卡' }),
  ]) {
    const result = await readPunchRecordsApi(async () => detail, [head('expected', firstDate, { direction: 'arrival' })],
      { dates: [firstDate] });
    assert.deepEqual(result, { punchForms: [], complete: false, completeDates: [] });
  }
});

test('distinguishes a verified empty day from missing, expired or unidentifiable records', async () => {
  const request = () => assert.fail('no detail should be dispatched');
  const options = { dates: [firstDate, secondDate] };
  assert.deepEqual(await readPunchRecordsApi(request, [], options), {
    punchForms: [], complete: true, completeDates: [firstDate, secondDate],
  });
  assert.deepEqual(await readPunchRecordsApi(request, undefined, options), {
    punchForms: [], complete: false, completeDates: [],
  });
  for (const [candidate, extraOptions] of [
    [head('late'), { deadline: 0 }],
    [head('unknown', firstDate, { status: 'UNKNOWN' }), {}],
    [{ id: 'missing-process', date: firstDate, status: 'ACTIVE' }, {}],
  ]) {
    assert.deepEqual(await readPunchRecordsApi(request, [candidate], { ...options, ...extraOptions }), {
      punchForms: [], complete: false, completeDates: [secondDate],
    });
  }
});

test('an unresolved date can be cleared by official detail but a read failure cannot clear it', async () => {
  const candidate = { processId: 'no-listed-day', status: 'ACTIVE' };
  const options = { dates: [firstDate] };
  const unrelated = legacy(candidate.processId, { ExceptionDate: secondDate, ModifiedPunchTime: '18:00' });
  assert.deepEqual(await readPunchRecordsApi(async () => unrelated, [candidate], options), {
    punchForms: [], complete: true, completeDates: [firstDate],
  });
  assert.deepEqual(await readPunchRecordsApi(async () => { throw Error('offline'); }, [candidate], options), {
    punchForms: [], complete: false, completeDates: [],
  });
});

test('settles a timed-out detail without losing coverage for a day without candidates', async () => {
  const result = await readPunchRecordsApi(() => new Promise(() => {}), [head('pending')], {
    dates: [firstDate, secondDate], deadline: Date.now() + 20,
  });
  assert.deepEqual(result, { punchForms: [], complete: false, completeDates: [secondDate] });
});

test('retains the exact workflow item for correction details in list and calendar views', async () => {
  const calls = [];
  const result = await readPunchRecordsApi(async command => {
    calls.push(command);
    const data = legacy('P', { ExceptionDate: firstDate, ModifiedPunchTime: '09:00' });
    data.data.formDetail.WorkItemId = 'P|1';
    return data;
  }, [head('P', firstDate, { workItemId: 'P|1' })], { dates: [firstDate], forDisplay: true });
  assert.equal(calls[0].workItemId, 'P|1');
  assert.equal(result.punchForms[0].workItemId, 'P|1');
});
