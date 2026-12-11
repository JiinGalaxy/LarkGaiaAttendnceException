import assert from 'node:assert/strict';
import test from 'node:test';
import { adjacentChineseHolidays } from '../china-holiday-calendar.mjs';

test('matches both dates bordering a leave range in calendar order', () => {
  assert.deepEqual(adjacentChineseHolidays('2026-09-28', '2026-09-30'), [
    { date: '2026-09-27', name: '中秋节' },
    { date: '2026-10-01', name: '国庆节' },
  ]);
});

test('checks both sides of a single date and respects the announced one-day holidays', () => {
  assert.deepEqual(adjacentChineseHolidays('2027-06-08'), [{ date: '2027-06-09', name: '端午节' }]);
  assert.deepEqual(adjacentChineseHolidays('2027-06-10'), [{ date: '2027-06-09', name: '端午节' }]);
  assert.deepEqual(adjacentChineseHolidays('2027-06-07'), []);
});

test('uses civil dates across years and months and keeps the combined holiday name', () => {
  assert.deepEqual(adjacentChineseHolidays('2025-12-31'), [{ date: '2026-01-01', name: '元旦' }]);
  assert.deepEqual(adjacentChineseHolidays('2026-12-31'), [{ date: '2027-01-01', name: '元旦' }]);
  assert.deepEqual(adjacentChineseHolidays('2025-05-30'), [{ date: '2025-05-31', name: '端午节' }]);
  assert.deepEqual(adjacentChineseHolidays('2025-10-09'), [{ date: '2025-10-08', name: '国庆节、中秋节' }]);
});

test('excludes normal weekends, makeup work days, and holidays entirely inside a range', () => {
  assert.deepEqual(adjacentChineseHolidays('2026-03-06', '2026-03-09'), []);
  assert.deepEqual(adjacentChineseHolidays('2026-02-13'), []);
  assert.deepEqual(adjacentChineseHolidays('2026-01-05'), []);
  assert.deepEqual(adjacentChineseHolidays('2027-02-15'), []);
  assert.deepEqual(adjacentChineseHolidays('2026-05-01', '2026-05-05'), []);
});

test('ignores malformed, impossible, reversed, and unknown dates safely', () => {
  assert.deepEqual(adjacentChineseHolidays('2026-9-30'), []);
  assert.deepEqual(adjacentChineseHolidays('2026-02-30'), []);
  assert.deepEqual(adjacentChineseHolidays('2026-09-30T12:00:00Z'), []);
  assert.deepEqual(adjacentChineseHolidays('2026-09-30', '2026-09-28'), []);
  assert.deepEqual(adjacentChineseHolidays('2026-09-30', null), []);
  assert.deepEqual(adjacentChineseHolidays('2028-06-08'), []);
});
