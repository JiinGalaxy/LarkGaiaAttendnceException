import assert from 'node:assert/strict';
import test from 'node:test';
import { attendanceTime, buildAttendanceCalendar, buildAttendanceRows, calendarLeaveFitsSlot, calendarPagePeriod, findLeaveConflicts, planFutureLeave,
  hasCalendarSlotLeave, hasPendingLeaveForPunch, leaveDescription, planCalendarLeavePeriod, planLateTransfers, planLeavePeriod,
  punchActionTimes, punchCorrectionTimes, punchFormsForRow, sortProcessingForms } from '../we-time-model.mjs';

test('advance leave accepts later Beijing times and cross-year leave without rounding or counting shifts', () => {
  const now = Date.parse('2026-12-30T16:05:30Z');
  assert.equal(attendanceTime(now), '2026-12-31 00:05');
  const plan = (start, end, kind = 'transfer') => planFutureLeave(kind, start, end, now);
  assert.equal(plan('2026-12-30 23:55', '2026-12-31 12:00'), null);
  assert.equal(plan('2026-12-31 00:05', '2026-12-31 01:00'), null);
  assert.equal(plan('2026-12-31 00:10', '2026-12-31 00:40').minutes, 30);
  assert.equal(plan('2026-12-31 00:10', '2026-12-31 00:40', 'annual'), null);
  assert.equal(plan('2026-12-31 00:10', '2026-12-31 00:35'), null);
  assert.equal(plan('2026-12-31 09:01', '2026-12-31 11:00'), null);
  assert.equal(plan('2026-12-31 09:00', '2026-12-31 08:00'), null);
  assert.equal(plan('2026-12-31 09:00', '2027-02-29 08:00'), null);
  assert.equal(plan('2026-12-31 09:00', '2027-01-01 10:00', 'annual').end, '2027-01-01 10:00');
});

test('the first page after an attendance cycle starts the next day and rolls over months and leap years', () => {
  const cycle = { start: '2027-11-26', end: '2027-12-25' };
  assert.deepEqual(calendarPagePeriod(cycle, 0), cycle);
  assert.deepEqual(calendarPagePeriod(cycle, 1), { start: '2027-12-26', end: '2027-12-31' });
  assert.deepEqual(calendarPagePeriod(cycle, 2), { start: '2028-01-01', end: '2028-01-31' });
  assert.deepEqual(calendarPagePeriod(cycle, 3), { start: '2028-02-01', end: '2028-02-29' });
});

test('orders mixed processing forms by creation time and keeps undated cards in source order at the end', () => {
  const leaves = [
    { id: 'older-leave', createdAt: 100 },
    { id: 'undated-leave', sourceOrder: 2 },
    { id: 'latest-leave', createdAt: 300 },
  ];
  const punches = [
    { id: 'punch', createdAt: 200 },
    { id: 'undated-punch', sourceOrder: 1 },
    { id: 'punch-without-metadata' },
  ];
  assert.deepEqual(sortProcessingForms(leaves, punches).map(({ form, kind }) => [form.id, kind]), [
    ['latest-leave', 'leave'], ['punch', 'punch'], ['older-leave', 'leave'],
    ['undated-punch', 'punch'], ['undated-leave', 'leave'], ['punch-without-metadata', 'punch'],
  ]);
  assert.equal(leaves[0].id, 'older-leave');
});

test('offers the specified punch time for each eligible anomaly type', () => {
  const date = '2026-12-04';
  for (const type of ['上班未刷卡Card Unread', '上班未打卡', '迟到(次)', '迟到旷工（分钟）']) {
    assert.deepEqual(punchCorrectionTimes({ date, types: [type] }), ['09:00']);
  }
  for (const type of ['下班未刷卡Card Unread', '下班未打卡', '旷工(分钟)', '旷工早退', '早退旷工(分钟)', '早退', 'Early Departure']) {
    assert.deepEqual(punchCorrectionTimes({ date, types: [type] }), ['18:00']);
  }
  assert.deepEqual(punchCorrectionTimes({ date, types: ['迟到', '迟到旷工', '旷工早退'] }), ['09:00', '18:00']);
  assert.deepEqual(punchCorrectionTimes({ date, types: ['其他异常', '外出未打卡'] }), []);
  assert.deepEqual(punchCorrectionTimes({ date: '2026-02-31', types: ['迟到'] }), []);
});

test('lays out calendar weeks from Monday through Sunday and keeps known or unknown anomaly slots', () => {
  const date = '2026-12-31';
  const next = '2027-01-01';
  const morning = { date, id: 'late', types: ['迟到'], start: date + ' 09:00', end: date + ' 09:25' };
  const afternoon = { date, id: 'early', types: ['早退'], start: date + ' 11:55', end: date + ' 18:00' };
  const acrossNoon = { date: next, id: 'span', types: ['其他异常'], start: next + ' 11:55', end: next + ' 12:20' };
  const unknown = { date: next, id: 'unknown', types: ['其他异常'] };
  const [week] = buildAttendanceCalendar({ start: date, end: next }, [morning, afternoon, acrossNoon, unknown]);
  assert.deepEqual(week.map(day => day.date), [
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);
  assert.deepEqual(week.map(day => day.inPeriod), [false, false, false, true, true, false, false]);
  assert.deepEqual(week[3].morning, [morning]);
  assert.deepEqual(week[3].afternoon, [afternoon]);
  assert.deepEqual(week[4].morning, [acrossNoon]);
  assert.deepEqual(week[4].afternoon, [acrossNoon]);
  assert.deepEqual(week[4].unclassified, [unknown]);
  assert.deepEqual(punchActionTimes(acrossNoon), []);
  assert.deepEqual(punchActionTimes(unknown), []);
});

test('matches deduplicated leave history to its half-day including days without abnormalities', () => {
  const start = '2026-12-01';
  const end = '2026-12-02';
  const morning = { id: 'a', start: start + ' 09:00', end: start + ' 12:00', status: 'ACTIVE', createdAt: 80 };
  const afternoon = { id: 'b', start: start + ' 12:00', end: start + ' 17:00', status: 'CANCEL', createdAt: 240 };
  const overnight = { id: 'c', start: start + ' 22:00', end: end + ' 08:00', status: 'REJECT', createdAt: 160 };
  const endsAtMidnight = { id: 'd', start: start + ' 23:00', end: end + ' 00:00', status: 'COMPLETED', createdAt: 20 };
  const [week] = buildAttendanceCalendar({ start, end }, [], [morning, afternoon, overnight, endsAtMidnight, { ...afternoon }]);
  const [tuesday, wednesday] = week.slice(1, 3);
  assert.deepEqual(tuesday.morningForms, [morning]);
  assert.deepEqual(tuesday.afternoonForms, [afternoon, overnight, endsAtMidnight]);
  assert.deepEqual(wednesday.morningForms, [overnight]);
  assert.deepEqual(wednesday.afternoonForms, []);
  assert.deepEqual(week[0].morningForms, []);
});

test('blocks new leave only for highlighted forms overlapping the selected half-day', () => {
  const date = '2026-12-04';
  const morning = { date, time: '09:00' };
  const afternoon = { date, time: '18:00' };
  const morningRange = { start: date + ' 09:00', end: date + ' 12:00' };
  for (const status of ['ACTIVE', 'COMPLETING', 'COMPLETED']) {
    const forms = [{ ...morningRange, status }];
    assert.equal(hasCalendarSlotLeave(morning, forms), true, status);
    assert.equal(hasCalendarSlotLeave(afternoon, forms), false, status);
  }
  for (const status of ['CANCEL', 'REJECT', 'UNKNOWN']) {
    assert.equal(hasCalendarSlotLeave(morning, [{ ...morningRange, status }]), false, status);
  }
  const overnight = { status: 'ACTIVE', start: '2026-12-03 17:00', end: date + ' 08:00' };
  assert.equal(hasCalendarSlotLeave(morning, [overnight]), true);
  assert.equal(hasCalendarSlotLeave(afternoon, [overnight]), false);
  const shift = { start: date + ' 08:30', end: date + ' 17:30' };
  const afternoonLeave = { start: date + ' 15:00', end: date + ' 16:00', status: 'COMPLETED' };
  assert.equal(hasCalendarSlotLeave(morning, [afternoonLeave], shift), true);
  assert.equal(hasCalendarSlotLeave(morning, [{ ...afternoonLeave, status: 'CANCEL' }], shift), false);
});

test('requires a calendar leave period to stay within its original date and selected half-day', () => {
  const date = '2026-12-04';
  const morning = { date, time: '09:00' };
  const afternoon = { date, time: '18:00' };
  function range(start, end) { return { start: date + ' ' + start, end: date + ' ' + end }; }
  assert.equal(calendarLeaveFitsSlot(morning, range('11:30', '12:00')), true);
  assert.equal(calendarLeaveFitsSlot(afternoon, range('12:00', '12:30')), true);
  for (const slot of [morning, afternoon]) {
    assert.equal(calendarLeaveFitsSlot(slot, range('11:30', '12:30')), false);
    assert.equal(calendarLeaveFitsSlot(slot, range('12:00', '12:00')), false);
    assert.equal(calendarLeaveFitsSlot(slot, {
      start: date + ' 23:30', end: '2026-12-05 00:00',
    }), false);
  }
  assert.equal(calendarLeaveFitsSlot({ date, time: '12:00' }, range('12:00', '12:30')), false);
});

test('validates manual calendar leave using the leave kind duration and the picker time step', () => {
  const date = '2026-12-04';
  const morning = { date, time: '09:00' };
  const afternoon = { date, time: '18:00' };
  assert.deepEqual(planCalendarLeavePeriod(morning, 'transfer', '09:15', '09:45'), {
    start: date + ' 09:15', end: date + ' 09:45', minutes: 30, incrementMinutes: 30,
  });
  assert.equal(planCalendarLeavePeriod(morning, 'transfer', '09:15', '10:00').minutes, 45);
  assert.deepEqual(planCalendarLeavePeriod(afternoon, 'annual', '12:00', '14:00'), {
    start: date + ' 12:00', end: date + ' 14:00', minutes: 120, incrementMinutes: 60,
  });
  for (const [kind, start, end] of [
    ['transfer', '09:15', '09:40'],
    ['transfer', '09:13', '09:43'],
    ['transfer', '11:50', '12:20'],
    ['transfer', '9:00', '09:30'],
    ['annual', '09:00', '09:30'],
    ['unknown', '09:00', '10:00'],
  ]) assert.equal(planCalendarLeavePeriod(morning, kind, start, end), null);
});

test('pending leave blocks only its own punch slot while retired and completed leaves allow correction', () => {
  const date = '2026-12-04';
  const row = { date, types: ['迟到', '早退'], forms: [] };
  const morning = { start: date + ' 11:15', end: date + ' 12:00', status: 'ACTIVE' };
  const afternoon = { start: date + ' 12:00', end: date + ' 16:00', status: 'COMPLETING' };
  assert.deepEqual(punchActionTimes(row, [morning]), ['18:00']);
  assert.deepEqual(punchActionTimes(row, [afternoon]), ['09:00']);
  assert.deepEqual(punchActionTimes(row, [morning, afternoon]), []);
  assert.equal(hasPendingLeaveForPunch(row, '09:00', [afternoon]), false);
  assert.equal(hasPendingLeaveForPunch(row, '18:00', [morning]), false);
  for (const status of ['CANCEL', 'REJECT', 'COMPLETED']) {
    assert.deepEqual(punchActionTimes({ ...row, forms: [{ ...morning, status }] }), ['09:00', '18:00']);
  }
  assert.deepEqual(punchCorrectionTimes({ ...row, forms: [morning, afternoon] }), ['09:00', '18:00']);
  assert.deepEqual(punchActionTimes({ ...row, forms: [morning] }), ['18:00']);
});

test('defaults a leave description by planned transfer duration and prefers nonblank manual text', () => {
  assert.equal(leaveDescription('transfer', 29), '因为个人原因请假');
  assert.equal(leaveDescription('transfer', 30), '因交通拥堵');
  assert.equal(leaveDescription('transfer', 45), '个人原因有事耽误');
  assert.equal(leaveDescription('transfer', 60), '因为个人原因请假');
  assert.equal(leaveDescription('transfer', 90), '家里有事需要人为处理');
  assert.equal(leaveDescription('annual', 90), '因为个人原因请假');
  assert.equal(leaveDescription('transfer', 30, ' \n\t '), '因交通拥堵');
  assert.equal(leaveDescription('transfer', 90, ' 临时安排\n已与同事沟通 '), '临时安排\n已与同事沟通');
});

function missingPunch(date, direction, expected) {
  return {
    id: date + direction,
    date,
    type: direction + '未刷卡Card Unread',
    expected,
  };
}

const annualLeave = {
  id: 'annual',
  type: '法定年假Annual Leave',
  status: 'ACTIVE',
  start: '2026-02-09 09:00',
  end: '2026-02-11 18:00',
};

test('links actual punch forms by official date, time and direction independently of leaves', () => {
  const date = '2026-02-11';
  const exceptions = [
    { id: 'late', date, type: '迟到(次)', expected: '09:00', actual: '09:07' },
    { id: 'early', date, type: '早退旷工(分钟)', expected: '18:00', actual: '17:53' },
  ];
  const [morning, evening] = buildAttendanceRows(exceptions, [annualLeave]);
  const pending = Object.freeze({
    id: 'pending', date, time: '09:00', direction: 'arrival', status: 'ACTIVE', reason: '其他', description: '漏打卡补卡',
  });
  const rejected = { id: 'rejected', date, time: '09:00', status: 'REJECT' };
  const canceled = { id: 'canceled', date, time: '18:00', direction: 'departure', status: 'CANCEL' };
  const records = Object.freeze([
    canceled, { ...pending, id: 'wrong-date', date: '2026-02-10' }, pending,
    { ...pending, id: 'wrong-direction', direction: 'departure' },
    { ...canceled, id: 'wrong-time', time: '17:53' }, rejected,
  ]);
  assert.deepEqual(morning.forms.map(form => form.id), ['annual']);
  assert.deepEqual(evening.forms.map(form => form.id), ['annual']);
  assert.deepEqual(punchFormsForRow(morning, records), [pending, rejected]);
  assert.deepEqual(punchFormsForRow(evening, records), [canceled]);

  const [merged] = buildAttendanceRows([
    { ...exceptions[0], actual: '09:31' },
    { ...exceptions[1], actual: '09:30' },
  ], [annualLeave]);
  assert.deepEqual(merged.exceptionIds, ['late', 'early']);
  assert.deepEqual(punchFormsForRow(merged, records), [pending, rejected, canceled]);
  assert.deepEqual(morning.forms.map(form => form.id), ['annual']);
  assert.equal(records[0], canceled);
});

test('offers one application per day when both scheduled punches are missing', () => {
  const dates = ['2026-12-03', '2026-12-04'];
  const exceptions = dates.flatMap(date => [
    missingPunch(date, '下班', '18:00'),
    missingPunch(date, '上班', '09:00'),
  ]);
  const rows = buildAttendanceRows(exceptions, []);

  assert.deepEqual(rows.map(row => row.scheduledPunch), ['18:00', '09:00', '18:00', '09:00']);
  assert.deepEqual(rows.filter(row => row.canApply).map(row => row.date), [...dates].reverse());
  for (const row of rows.filter(row => row.canApply)) {
    const period = { start: row.date + ' 09:00', end: row.date + ' 18:00', minutes: 540, incrementMinutes: 0 };
    assert.equal(row.start, null);
    assert.deepEqual(planLeavePeriod(row, 'transfer'), period);
    assert.deepEqual(planLeavePeriod(row, 'annual'), period);
  }
});

test('blocks a proposed shift if a valid leave overlaps inside it without touching either punch', () => {
  const date = '2026-12-03';
  const punches = [missingPunch(date, '上班', '09:00'), missingPunch(date, '下班', '18:00')];
  const partial = { ...annualLeave, start: date + ' 13:00', end: date + ' 14:00' };
  const rows = buildAttendanceRows(punches, [partial]);
  assert.equal(rows.every(row => !row.canApply), true);
  assert.equal(rows[0].forms[0]?.relation, 'partial');
  assert.equal(buildAttendanceRows(punches, [{ ...partial, status: 'CANCEL' }])[0].canApply, true);
});

test('an isolated or ambiguous missed punch cannot create a shift application', () => {
  const date = '2026-12-03';
  const arrival = missingPunch(date, '上班', '09:00');
  const departure = missingPunch(date, '下班', '18:00');
  const cases = [
    [arrival],
    [arrival, { ...departure, expected: undefined }],
    [arrival, { ...departure, expected: '07:00' }],
    [arrival, { ...departure, expected: '18:02' }],
    [arrival, departure, { ...arrival, id: 'ambiguous-arrival', expected: '10:00' }],
    [arrival, { ...departure, actual: '17:30' }],
  ];
  for (const records of cases) assert.equal(buildAttendanceRows(records, []).some(row => row.canApply), false);
});

test('matches a multiday annual leave to every scheduled missing punch, including its start and end', () => {
  const exceptions = ['2026-02-09', '2026-02-10', '2026-02-11'].flatMap(date => [
    missingPunch(date, '上班', '09:00'),
    missingPunch(date, '下班', '18:00'),
  ]);
  const rows = buildAttendanceRows(exceptions, [annualLeave]);

  assert.equal(rows.length, 6);
  for (const row of rows) {
    const time = row.types[0].startsWith('上班') ? '09:00' : '18:00';
    assert.equal(row.scheduledPunch, time);
    assert.equal(row.start, null);
    assert.equal(row.end, null);
    assert.equal(row.canApply, false);
    assert.deepEqual(row.forms.map(({ id, status, relation }) => ({ id, status, relation })), [
      { id: annualLeave.id, status: 'ACTIVE', relation: 'punch' },
    ]);
  }
});

test('matches only the missing punch covered by a partial-day leave', () => {
  const day = '2026-02-09';
  const [arrival, departure] = buildAttendanceRows([
    missingPunch(day, '上班', '09:00'),
    missingPunch(day, '下班', '18:00'),
  ], [
    { ...annualLeave, id: 'before-arrival', start: day + ' 08:00', end: day + ' 09:00' },
    { ...annualLeave, id: 'morning', start: day + ' 09:00', end: day + ' 11:00' },
    { ...annualLeave, id: 'after-departure', start: day + ' 18:00', end: day + ' 20:00' },
  ]);

  assert.deepEqual(arrival.forms.map(form => form.id), ['morning']);
  assert.deepEqual(departure.forms, []);
  assert.equal(departure.canApply, false);
});

test('matches a missing punch with unknown time only when the entire day is covered', () => {
  const rows = buildAttendanceRows([
    missingPunch('2026-02-09', '上班'),
    missingPunch('2026-02-10', '上班'),
    missingPunch('2026-02-11', '下班'),
    { id: 'generic', date: '2026-02-10', type: '其他异常' },
  ], [annualLeave]);

  const covered = rows.filter(row => row.forms.length);
  assert.deepEqual(covered.map(row => row.exceptionIds[0]), ['2026-02-10上班']);
  assert.equal(covered[0].forms[0].relation, 'day');
  assert.equal(covered[0].canApply, false);
});

test('plans the minimum half-hour leave covering a short late arrival or early departure', () => {
  const date = '2026-02-11';
  const start = (time) => date + ' ' + time;
  const rows = buildAttendanceRows([
    { id: 'late', date, type: '迟到(次)', expected: '09:00', actual: '09:07' },
    { id: 'early', date, type: '早退旷工(分钟)', expected: '18:00', actual: '17:53' },
  ], []);
  assert.deepEqual(planLeavePeriod(rows[0]), {
    start: start('09:00'), end: start('09:30'), minutes: 30, incrementMinutes: 30,
  });
  assert.deepEqual(planLeavePeriod(rows[1]), {
    start: start('17:30'), end: start('18:00'), minutes: 30, incrementMinutes: 30,
  });
  assert.deepEqual(planLeavePeriod(rows[0], 'annual'), {
    start: start('09:00'), end: start('10:00'), minutes: 60, incrementMinutes: 60,
  });
  assert.deepEqual(planLeavePeriod(rows[1], 'annual'), {
    start: start('17:00'), end: start('18:00'), minutes: 60, incrementMinutes: 60,
  });
});

test('uses only the half-hour increments required to cover longer absences', () => {
  const date = '2026-02-11';
  const row = { date, end: date + ' 18:00', types: ['早退(次)', '早退旷工(分钟)'] };
  assert.deepEqual(planLeavePeriod({ ...row, start: date + ' 16:42' }), {
    start: date + ' 16:30', end: date + ' 18:00', minutes: 90, incrementMinutes: 30,
  });
  assert.deepEqual(planLeavePeriod({ ...row, start: date + ' 17:30' }), {
    start: date + ' 17:30', end: date + ' 18:00', minutes: 30, incrementMinutes: 30,
  });
  assert.deepEqual(planLeavePeriod({ ...row, start: date + ' 16:42' }, 'annual'), {
    start: date + ' 16:00', end: date + ' 18:00', minutes: 120, incrementMinutes: 60,
  });
  assert.deepEqual(planLeavePeriod({ ...row, start: date + ' 17:00' }, 'annual'), {
    start: date + ' 17:00', end: date + ' 18:00', minutes: 60, incrementMinutes: 60,
  });
});

test('plans a picker-compatible range when the scheduled time is off the five-minute grid', () => {
  const date = '2026-02-11';
  assert.deepEqual(planLeavePeriod({
    date, start: date + ' 09:07', end: date + ' 09:19', types: ['Late'],
  }), { start: date + ' 09:05', end: date + ' 09:35', minutes: 30, incrementMinutes: 30 });
  assert.deepEqual(planLeavePeriod({
    date, start: date + ' 17:43', end: date + ' 18:03', types: ['Early Departure'],
  }), { start: date + ' 17:35', end: date + ' 18:05', minutes: 30, incrementMinutes: 30 });
});

test('does not create a range from a missing punch or resize an unrelated interval', () => {
  assert.equal(planLeavePeriod(missingPunch('2026-02-11', '上班', '09:00')), null);
  assert.deepEqual(planLeavePeriod({
    start: '2026-02-11 08:00', end: '2026-02-11 08:10', types: ['其他异常'],
  }), { start: '2026-02-11 08:00', end: '2026-02-11 08:10', minutes: 10, incrementMinutes: 0 });
});

test('checks active and unknown forms against the expanded request, allowing touching boundaries', () => {
  const date = '2026-02-11';
  const original = { start: date + ' 09:00', end: date + ' 09:07', types: ['迟到'] };
  const planned = planLeavePeriod(original);
  const forms = [
    { id: 'pending', start: date + ' 09:15', end: date + ' 09:40', status: 'ACTIVE' },
    { id: 'unknown', start: date + ' 09:20', end: date + ' 09:45', status: '?' },
    { id: 'touches', start: date + ' 09:30', end: date + ' 10:00', status: 'COMPLETED' },
    { id: 'retired', start: date + ' 09:08', end: date + ' 09:14', status: 'CANCEL' },
  ];
  assert.deepEqual(findLeaveConflicts(original, forms), []);
  assert.deepEqual(findLeaveConflicts(planned, forms).map(form => form.id), ['pending', 'unknown']);
});

test('rechecks the longer annual leave against forms outside the transfer-leave plan', () => {
  const date = '2026-02-11';
  const row = { start: date + ' 09:00', end: date + ' 09:07', types: ['迟到'] };
  const forms = [
    { id: 'within-annual', start: date + ' 09:30', end: date + ' 09:50', status: 'ACTIVE' },
    { id: 'after-annual', start: date + ' 10:00', end: date + ' 11:00', status: 'COMPLETED' },
  ];
  assert.deepEqual(findLeaveConflicts(planLeavePeriod(row, 'transfer'), forms), []);
  assert.deepEqual(findLeaveConflicts(planLeavePeriod(row, 'annual'), forms).map(form => form.id), ['within-annual']);
  assert.equal(planLeavePeriod(row, 'unknown'), null);
});

test('automatic transfers use actual lateness through 60 minutes, then round each A02 plan', () => {
  const date = '2026-12-02';
  const period = { start: '2026-12-01', end: '2026-12-31' };
  const late = { date, type: '迟到(次)', expected: '09:00', actual: '09:07' };
  const rows = buildAttendanceRows([
    late, { ...late, type: '迟到旷工（分钟）' },
    { ...late, expected: '14:00', actual: '14:53' },
    { ...late, date: '2026-12-03', actual: '10:00' },
    { ...late, date: '2026-12-04', actual: '10:01' },
    { ...late, date: '2026-12-05', actual: '09:00' },
    { ...late, date: '2026-12-06', type: '早退', actual: '08:55' },
    { ...late, date: '2026-12-07', type: '上班未刷卡', actual: undefined },
    { ...late, date: '2026-12-08', type: '旷工', start: '2026-12-08 09:00', end: '2026-12-08 09:18' },
    { ...late, date: '2026-12-09', start: '2026-12-09 23:45', end: '2026-12-10 00:05' },
    { ...late, date: '2026-11-30' },
    { ...late, date: '2026-12-10', type: 'Late Arrival', start: '2026-12-10 08:33', end: '2026-12-10 09:33' },
  ].map((item, id) => ({ ...item, id })), []);
  assert.deepEqual(planLateTransfers(rows, period, []).entries.map(({ plan }) => [plan.start, plan.end, plan.minutes]), [
    ['2026-12-10 08:30', '2026-12-10 10:00', 90],
    ['2026-12-03 09:00', '2026-12-03 10:00', 60],
    ['2026-12-02 09:00', '2026-12-02 09:30', 30],
    ['2026-12-02 14:00', '2026-12-02 15:00', 60],
  ]);
});

test('automatic transfers exclude mixed anomalies and conflicts even in the rounded part of a plan', () => {
  const period = { start: '2026-12-01', end: '2026-12-31' };
  const forms = ['ACTIVE', 'COMPLETED', 'CANCEL', 'REJECT', 'COMPLETING'].map((status, id) => ({
    id, type: '年假', status, start: '2026-12-0' + (id + 1) + ' 09:15', end: '2026-12-0' + (id + 1) + ' 10:00',
  }));
  const rows = buildAttendanceRows([
    ...[1, 2, 3, 4, 5, 6].map(id => ({ id, date: '2026-12-0' + id, type: '迟到', expected: '09:00', actual: '09:05' })),
    { id: 7, date: '2026-12-03', type: '迟到', expected: '09:10', actual: '09:17' },
    { id: 8, date: '2026-12-06', type: '早退', expected: '09:08', actual: '09:04' },
  ], forms);
  assert.deepEqual(planLateTransfers(rows, period, forms).entries.map(({ plan }) => plan.start),
    ['2026-12-04 09:00', '2026-12-03 09:00']);
});

test('automatic transfers normalize labels and keep rounded leave within the attendance period', () => {
  const rows = buildAttendanceRows([
    { id: 1, date: '2026-12-01', type: ' 迟到(次) ', start: '2026-12-01 09:00', end: '2026-12-01 09:07' },
    { id: 2, date: '2026-12-31', type: '迟到', expected: '23:50', actual: '23:57' },
  ], []);
  const period = { start: '2026-12-01', end: '2026-12-31' };
  assert.deepEqual(planLateTransfers(rows, period, []).entries.map(({ plan }) => plan.end), ['2026-12-01 09:30']);
});

test('every one-click limit includes the exact minute, excludes the next minute and never includes early leave', () => {
  const date = '2026-12-02';
  const period = { start: date, end: date };
  function at(minutes) {
    return new Date(Date.UTC(2026, 11, 2, 9, minutes)).toISOString().slice(11, 16);
  }
  for (let limit = 30; limit <= 480; limit += 30) {
    for (const duration of [limit - 1, limit, limit + 1]) {
      const rows = buildAttendanceRows([
        { id: 1, date, type: '迟到(次)', expected: '09:00', actual: at(duration) },
        { id: 2, date, type: '早退(次)', expected: '18:00', actual: '17:55' },
      ], []);
      const { entries } = planLateTransfers(rows, period, [], undefined, limit);
      assert.deepEqual(entries.map(entry => entry.row.end), duration <= limit ? [date + ' ' + at(duration)] : [],
        'limit ' + limit + ', actual ' + duration);
    }
  }
  const rows = buildAttendanceRows([{ id: 1, date, type: '迟到', expected: '09:00', actual: '09:05' }], []);
  for (const invalid of [0, 20, 31, 490, 510, NaN, Infinity]) {
    assert.deepEqual(planLateTransfers(rows, period, [], undefined, invalid).entries, []);
  }
});
