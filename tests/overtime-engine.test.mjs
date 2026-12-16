import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDay, summarize, weeklyTotals } from '../src/core/overtime-engine.mjs';
import { DEFAULT_RULES, describeRules, normalizeRules } from '../src/core/overtime-rules.mjs';
import { classifyDay } from '../src/core/workday-calendar.mjs';
import { parseTimeOnDate } from '../src/core/time.mjs';

const at = clock => parseTimeOnDate(clock, '2026-12-01');
const past = new Date('2026-12-20T12:00:00+08:00');
const day = (punches, extra = {}) => computeDay({ date: '2026-12-01', punches: punches.map(at), ...extra }, DEFAULT_RULES, { now: past });

test('on-time arrival counts overtime from 18:00', () => {
  const result = day(['08:25', '20:00']);
  assert.equal(result.tier.label, '标准班次');
  assert.equal(result.normalEnd, at('17:30'));
  assert.equal(result.overtimeFrom, at('18:00'));
  assert.equal(result.overtime, 120);
  assert.equal(result.status, 'normal');
});

test('arrival at exactly 08:30 is still on time', () => {
  assert.equal(day(['08:30', '18:45']).overtime, 30);
});

test('flex arrival between 08:30 and 09:00 counts overtime from 19:00', () => {
  const result = day(['08:31', '20:30']);
  assert.equal(result.tier.label, '弹性班次');
  assert.equal(result.normalEnd, at('19:00'));
  assert.equal(result.overtime, 90);
  assert.equal(day(['09:00', '19:00']).overtime, 0);
});

test('flex arrival leaving at 18:30 is early leave without overtime', () => {
  const result = day(['08:50', '18:30']);
  assert.equal(result.overtime, 0);
  assert.equal(result.earlyMinutes, 30);
  assert.equal(result.status, 'early');
});

test('arrival after 09:00 is late and uses the flex overtime start', () => {
  const result = day(['09:12', '21:00']);
  assert.equal(result.lateMinutes, 12);
  assert.equal(result.status, 'late');
  assert.equal(result.overtime, 120);
});

test('leaving between 17:30 and 18:00 on time gives no overtime and no early leave', () => {
  const result = day(['08:10', '17:50']);
  assert.equal(result.overtime, 0);
  assert.equal(result.earlyMinutes, 0);
});

test('work time excludes lunch and dinner breaks', () => {
  const result = day(['08:30', '20:00']);
  // 11.5h span minus 1h lunch and 1h dinner
  assert.equal(result.workMinutes, 570);
});

test('weekend overtime equals actual working time minus breaks', () => {
  const result = computeDay({ date: '2026-12-05', punches: ['09:00', '18:00'].map(clock => parseTimeOnDate(clock, '2026-12-05')) }, DEFAULT_RULES, { now: past });
  assert.equal(result.dayType, 'restday');
  // 9h minus 1h lunch minus 30m of dinner window
  assert.equal(result.overtime, 450);
});

test('statutory holiday is categorised separately and a makeup Saturday is a workday', () => {
  assert.equal(classifyDay('2026-10-01').type, 'holiday');
  assert.equal(classifyDay('2026-10-05').type, 'restday');
  assert.equal(classifyDay('2026-10-10').type, 'workday');
  assert.equal(classifyDay('2026-10-10').makeup, true);
  const makeup = computeDay({ date: '2026-10-10', punches: [8 * 60 + 20, 19 * 60] }, DEFAULT_RULES, { now: past });
  assert.equal(makeup.overtime, 60);
});

test('overtime past midnight is counted', () => {
  const result = day(['08:20', '2026-12-02 01:30:00']);
  assert.equal(result.last, 1440 + 90);
  assert.equal(result.overtime, 7 * 60 + 30);
});

test('a single punch on a past day is a missing punch with no overtime', () => {
  const result = day(['08:20']);
  assert.equal(result.status, 'missing');
  assert.equal(result.overtime, 0);
});

test('today with only an arrival shows provisional overtime up to now', () => {
  const now = new Date('2026-12-01T20:15:00+08:00');
  const result = computeDay({ date: '2026-12-01', punches: [at('08:40')] }, DEFAULT_RULES, { now });
  assert.equal(result.status, 'ongoing');
  assert.equal(result.provisional, true);
  assert.equal(result.overtime, 60);
});

test('rounding and minimum thresholds apply', () => {
  const rules = normalizeRules({ ...DEFAULT_RULES, roundingMinutes: 30, minimumOvertimeMinutes: 60 });
  assert.equal(computeDay({ date: '2026-12-01', punches: [at('08:00'), at('19:20')] }, rules, { now: past }).overtime, 60);
  assert.equal(computeDay({ date: '2026-12-01', punches: [at('08:00'), at('18:50')] }, rules, { now: past }).overtime, 0);
});

test('optional deduction of breaks inside workday overtime', () => {
  const rules = normalizeRules({ ...DEFAULT_RULES, deductBreaksFromWorkdayOvertime: true });
  assert.equal(computeDay({ date: '2026-12-01', punches: [at('08:00'), at('19:00')] }, rules, { now: past }).overtime, 30);
});

test('segments describe the day for the timeline', () => {
  const kinds = day(['08:25', '20:00']).segments.map(segment => segment.kind);
  assert.deepEqual(kinds, ['work', 'break', 'work', 'break', 'overtime']);
  const flex = day(['08:45', '20:00']).segments.map(segment => segment.kind);
  assert.deepEqual(flex, ['work', 'break', 'work', 'break', 'work', 'overtime']);
});

test('absent, rest and future days', () => {
  assert.equal(day([]).status, 'absent');
  assert.equal(computeDay({ date: '2026-12-06', punches: [] }, DEFAULT_RULES, { now: past }).status, 'rest');
  assert.equal(computeDay({ date: '2026-12-30', punches: [] }, DEFAULT_RULES, { now: past }).status, 'future');
});

test('summary totals by category and excludes ignored days', () => {
  const days = [
    day(['08:25', '20:00']),
    day(['09:10', '20:00'], { date: '2026-12-02' }),
    computeDay({ date: '2026-12-05', punches: [540, 720] }, DEFAULT_RULES, { now: past }),
    day(['08:00', '22:00'], { date: '2026-12-03', excluded: true }),
  ];
  const summary = summarize(days);
  assert.equal(summary.overtimeByType.workday, 120 + 60);
  assert.equal(summary.overtimeByType.restday, 180);
  assert.equal(summary.lateCount, 1);
  assert.equal(summary.overtimeDays, 3);
  assert.equal(weeklyTotals(days)[0].overtime, 360);
});

test('normalizeRules drops invalid tiers and keeps defaults when empty', () => {
  assert.equal(normalizeRules({ tiers: [{ arriveBy: 'x' }] }).tiers.length, 2);
  assert.equal(normalizeRules({ roundingMinutes: 0 }).roundingMinutes, 30);
  assert.ok(describeRules(DEFAULT_RULES).some(line => line.includes('18:00 起算加班')));
});

test('parseTimeOnDate handles common WE-Time formats', () => {
  assert.equal(parseTimeOnDate('08:05', '2026-12-01'), 485);
  assert.equal(parseTimeOnDate('2026-12-01T08:05:00', '2026-12-01'), 485);
  assert.equal(parseTimeOnDate('2026/12/02 00:30', '2026-12-01'), 1470);
  assert.equal(parseTimeOnDate('00:30+1', '2026-12-01'), 1470);
  assert.equal(parseTimeOnDate('', '2026-12-01'), undefined);
});

test('a day with less than 30 minutes of overtime counts as zero by default', () => {
  assert.equal(day(['08:20', '18:29']).overtime, 0);
  assert.equal(day(['08:20', '18:30']).overtime, 30);
  assert.equal(day(['08:45', '19:20']).overtime, 0);
  const weekend = computeDay({ date: '2026-12-05', punches: [9 * 60, 9 * 60 + 25] }, DEFAULT_RULES, { now: past });
  assert.equal(weekend.overtime, 0);
});

test('every counted overtime is a whole number of half hours, even with rules saved by an older version', () => {
  const legacy = normalizeRules({ ...DEFAULT_RULES, version: 1, roundingMinutes: 1, minimumOvertimeMinutes: 0 });
  assert.equal(legacy.roundingMinutes, 30);
  assert.equal(legacy.minimumOvertimeMinutes, 30);
  for (const rules of [DEFAULT_RULES, legacy]) {
    for (let leave = 17 * 60; leave <= 26 * 60; leave += 7) {
      for (const arrive of [8 * 60, 8 * 60 + 40, 9 * 60 + 15]) {
        for (const date of ['2026-12-01', '2026-12-05']) {
          const { overtime } = computeDay({ date, punches: [arrive, leave] }, rules, { now: past });
          assert.equal(overtime % 30, 0, `${date} ${arrive}-${leave} gave ${overtime}`);
        }
      }
    }
  }
  assert.equal(day(['08:20', '20:47']).overtime, 150);
  assert.ok(describeRules(DEFAULT_RULES).some(line => line.includes('不足 0.5 小时不计')));
});
test('time before 08:30 is never counted: early punches are treated as 08:30 on every day type', () => {
  const saturday = computeDay({ date: '2026-12-05', punches: [7 * 60 + 40, 12 * 60] }, DEFAULT_RULES, { now: past });
  assert.equal(saturday.first, 8 * 60 + 30);
  assert.equal(saturday.actualFirst, 7 * 60 + 40);
  assert.equal(saturday.overtime, 210);
  assert.equal(saturday.workMinutes, 210);
  assert.match(saturday.explanation[0], /07:40 打卡.*按 08:30 计算/);
  assert.equal(saturday.segments[0].from, 8 * 60 + 30);

  const holiday = computeDay({ date: '2026-10-01', punches: [6 * 60, 8 * 60 + 20] }, DEFAULT_RULES, { now: past });
  assert.equal(holiday.overtime, 0);
  assert.equal(holiday.workMinutes, 0);

  const workday = day(['07:50', '20:00']);
  assert.equal(workday.first, 8 * 60 + 30);
  assert.equal(workday.workMinutes, 570);
  assert.equal(workday.tier.label, '标准班次');
  assert.equal(workday.overtime, 120);
  assert.ok(describeRules(DEFAULT_RULES)[0].includes('08:30 之前的打卡一律按 08:30 计算'));
});
