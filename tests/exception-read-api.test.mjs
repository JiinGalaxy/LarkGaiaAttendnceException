import assert from 'node:assert/strict';
import test from 'node:test';
import { readExceptionsApi } from '../exception-read-api.mjs';

const period = { start: '2026-12-01', end: '2026-12-31' };
const periods = { selectedPeriod: '1', periods: [
  { periodNumber: -1, startDate: '2026-11-01', endDate: '2026-11-30' },
  { periodNumber: 1, startDate: period.start, endDate: period.end },
] };
const detail = (date, expected, actual) => ({ ExceptionDate: date, PlanPunchTime: expected, ActualPunchTime: actual });
const groups = [
  { ExceptionName: '迟到(次)', num: 1, data: [detail('2026-12-07', '09:00', '09:29')] },
  { ExceptionName: '上班未刷卡Card Unread', num: '2', data: [detail('2026-12-04', '09:00', ''), detail('2026-12-03', '09:00', '')] },
  { ExceptionName: 'Early Leave', num: 1, data: [detail('2026-12-01', '2026-12-01 18:00:00', '17:41')] },
];

function fixture({ catalog = periods, details = groups, fail, onRequest } = {}) {
  const calls = [];
  return {
    calls,
    async request(command) {
      calls.push(command);
      await onRequest?.(command);
      if (fail && command.op === fail.op) return { ok: false, error: fail.error, message: fail.message };
      return { ok: true, data: command.op === 'exception-periods' ? catalog : details };
    },
  };
}

test('reads the selected H5 cycle and expands official categories into matching rows', async () => {
  const harness = fixture();
  const result = await readExceptionsApi(harness.request);
  assert.deepEqual(harness.calls, [
    { op: 'exception-periods' },
    { op: 'exception-details', period: 1, startDate: period.start, endDate: period.end },
  ]);
  assert.deepEqual(result, { period, exceptions: [
    { id: 'exception-0-0', date: '2026-12-07', type: '迟到(次)', expected: '09:00', actual: '09:29' },
    { id: 'exception-1-0', date: '2026-12-04', type: '上班未刷卡Card Unread', expected: '09:00', actual: undefined },
    { id: 'exception-1-1', date: '2026-12-03', type: '上班未刷卡Card Unread', expected: '09:00', actual: undefined },
    { id: 'exception-2-0', date: '2026-12-01', type: 'Early Leave', expected: '18:00', actual: '17:41',
      start: '2026-12-01 17:41', end: '2026-12-01 18:00' },
  ] });
});

test('uses the selected cycle and treats an explicit empty official array as complete', async () => {
  const harness = fixture({ catalog: { ...periods, selectedPeriod: '-1' }, details: [] });
  const result = await readExceptionsApi(harness.request);
  assert.deepEqual(result, { period: { start: '2026-11-01', end: '2026-11-30' }, exceptions: [] });
  assert.equal(harness.calls.at(-1).period, -1);
});

test('rejects ambiguous or invalid periods before querying detail', async () => {
  for (const catalog of [
    { ...periods, selectedPeriod: 'missing' },
    { ...periods, periods: [...periods.periods, periods.periods[1]] },
    { ...periods, periods: [{ periodNumber: 1, startDate: '2026-02-31', endDate: '2026-03-31' }] },
  ]) {
    const harness = fixture({ catalog });
    const result = await readExceptionsApi(harness.request);
    assert.equal(result.error, 'INCOMPLETE');
    assert.equal(harness.calls.length, 1);
    assert.equal(result.exceptions, undefined);
  }
});

test('rejects partial or unrecognized detail instead of presenting an empty or partial row list', async () => {
  for (const details of [null, [{ ...groups[0], num: 2 }], [{ ...groups[0], ExceptionName: '' }],
    [{ ...groups[0], data: [detail('2026-11-07', '09:00', '09:29')] }]]) {
    const harness = fixture({ details });
    const result = await readExceptionsApi(harness.request);
    assert.equal(result.error, 'INCOMPLETE');
    assert.equal(result.exceptions, undefined);
  }
});

test('preserves an expired login result from the read transport', async () => {
  const harness = fixture({ fail: { op: 'exception-details', error: 'LOGIN_REQUIRED', message: '请重新登录。' } });
  assert.deepEqual(await readExceptionsApi(harness.request), { error: 'LOGIN_REQUIRED', message: '请重新登录。' });
});

test('honors a read deadline without starting another request after a stalled cycle query', async () => {
  const harness = fixture({ onRequest: () => new Promise(() => {}) });
  const result = await readExceptionsApi(harness.request, { deadline: Date.now() + 15 });
  assert.equal(result.error, 'INCOMPLETE');
  assert.match(result.message, /超时/);
  assert.ok(harness.calls.length <= 1);
});
