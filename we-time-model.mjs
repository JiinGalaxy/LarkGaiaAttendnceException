export const transferLeaveName = /^(?:A02|(?:A02\s*[-–—:：]?\s*)?(?:调休假?(?:\s*Transfer Leave)?|Transfer Leave)(?:\s*[（(]A02[）)])?)$/i;

export const STATUS_LABELS = Object.freeze({
  __proto__: null,
  ACTIVE: '审核中',
  COMPLETING: '审核中',
  COMPLETED: '已通过',
  REJECT: '已驳回',
  CANCEL: '已撤销',
});

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validTime(value) {
  return typeof value === 'string' && clockTime.test(value);
}

function validTimestamp(value) {
  return typeof value === 'string' && value.length === 16 && value[10] === ' ' &&
    validDate(value.slice(0, 10)) && validTime(value.slice(11));
}

function validId(value) {
  return typeof value === 'string' ? value.trim().length > 0 : Number.isSafeInteger(value);
}

const lateType = /^(?:迟到(?:旷工)?|旷工迟到|late(?: arrival)?|tardy)$/i;

function normalizedType(type) {
  return type.trim().replace(/\s*[(（]\s*(?:次|分钟|times?|min(?:ute)?s?)\s*[)）]$/i, '').trim();
}

function exceptionInterval(exception) {
  const { start, end, date, expected, actual, type } = exception;
  if (validTimestamp(start) && validTimestamp(end) && start < end) return [start, end];
  if (start || end || !validTime(expected) || !validTime(actual)) return [null, null];
  if ((type.startsWith('迟到') || lateType.test(normalizedType(type))) && expected < actual) {
    return [`${date} ${expected}`, `${date} ${actual}`];
  }
  if (type.startsWith('早退') && actual < expected) return [`${date} ${actual}`, `${date} ${expected}`];
  return [null, null];
}

function toExceptionRow(exception) {
  if (!exception || !validId(exception.id) || !validDate(exception.date) ||
    typeof exception.type !== 'string' || !exception.type.trim()) {
    throw new TypeError('考勤异常缺少有效的编号、日期或类型。');
  }
  const [start, end] = exceptionInterval(exception);
  const punchDirection = /^(上班|下班)未[刷打]卡/.exec(exception.type)?.[1];
  const scheduledPunch = punchDirection && validTime(exception.expected) ? exception.expected : null;
  return { date: exception.date, start, end, punchDirection, scheduledPunch, hasActualPunch: validTime(exception.actual),
    types: [exception.type], exceptionIds: [exception.id] };
}

function pairedPunchShifts(rows) {
  const byDate = new Map();
  for (const row of rows) {
    if (!row.punchDirection) continue;
    if (!byDate.has(row.date)) byDate.set(row.date, []);
    byDate.get(row.date).push(row);
  }
  const shifts = new Map();
  for (const punches of byDate.values()) {
    if (punches.length !== 2 || punches.some(row => row.start || row.hasActualPunch ||
      !row.scheduledPunch || Number(row.scheduledPunch.slice(-2)) % 5 !== 0)) continue;
    const arrival = punches.find(row => row.punchDirection === '上班');
    const departure = punches.find(row => row.punchDirection === '下班');
    if (!arrival || !departure || arrival.scheduledPunch >= departure.scheduledPunch) continue;
    const shift = {
      start: `${arrival.date} ${arrival.scheduledPunch}`,
      end: `${departure.date} ${departure.scheduledPunch}`,
    };
    shifts.set(arrival, shift);
    shifts.set(departure, shift);
  }
  return shifts;
}

function inChronologicalOrder(left, right) {
  const dateDifference = right.date.localeCompare(left.date);
  if (dateDifference !== 0) return dateDifference;
  if (!left.start || !right.start) return Number(!left.start) - Number(!right.start);
  return left.start.localeCompare(right.start);
}

function overlaps(left, right) {
  return Boolean(left.start && right.start && left.start < right.end && right.start < left.end);
}

function matchRelation(row, form) {
  if (row.start) {
    if (!overlaps(row, form)) return null;
    return form.start <= row.start && form.end >= row.end ? 'covered' : 'partial';
  }
  if (!row.punchDirection) return null;
  if (!row.scheduledPunch) {
    const coversDay = form.start <= row.date + ' 00:00' && form.end.slice(0, 10) > row.date;
    return coversDay ? 'day' : null;
  }

  const point = row.date + ' ' + row.scheduledPunch;
  const covered = row.punchDirection === '上班'
    ? form.start <= point && point < form.end
    : form.start < point && point <= form.end;
  return covered ? 'punch' : null;
}

function validateForm(form) {
  if (!form || !validId(form.id) || typeof form.type !== 'string' || !form.type.trim()) {
    throw new TypeError('请假单缺少有效的编号或类型。');
  }
  if (!validTimestamp(form.start) || !validTimestamp(form.end) || form.start >= form.end) {
    throw new TypeError('请假单时段无效，无法核对重复申请。');
  }
}

function isRetired(form) {
  return form.status === 'REJECT' || form.status === 'CANCEL';
}

export function isPendingLeave(form) {
  return form?.status === 'ACTIVE' || form?.status === 'COMPLETING';
}

function normalizedExceptionTypes(row) {
  return (row.types ?? []).filter(type => typeof type === 'string').map(normalizedType);
}

const arrivalType = /^(?:上班未[刷打]卡(?:\s*Card Unread)?|(?:Clock[- ]in|In) (?:Card Unread|Missing Punch)|Missing Clock[- ]in)$/i;
const departureType = /^(?:下班未[刷打]卡(?:\s*Card Unread)?|(?:下班)?早退(?:旷工)?|旷工早退|提前下班|early (?:leave|departure)|(?:Clock[- ]out|Out) (?:Card Unread|Missing Punch)|Missing Clock[- ]out)$/i;
const absenceType = /^(?:旷工|absence|absenteeism)$/i;

function explicitPunchDirections(row, types) {
  return {
    morning: row.punchDirection === '上班' || types.some(type => arrivalType.test(type) || lateType.test(type)),
    afternoon: row.punchDirection === '下班' || types.some(type => departureType.test(type)),
  };
}

export function punchCorrectionTimes(row) {
  if (!validDate(row?.date) || !Array.isArray(row.types)) return [];
  const types = normalizedExceptionTypes(row);
  const { morning, afternoon } = explicitPunchDirections(row, types);
  return [
    ...(morning ? ['09:00'] : []),
    ...(afternoon || types.some(type => absenceType.test(type)) ? ['18:00'] : []),
  ];
}

function hasTimeRange(record) {
  return validTimestamp(record?.start) && validTimestamp(record?.end) && record.start < record.end;
}

function overlapsClockSlot({ start, end }, date, time) {
  const noon = date + ' 12:00';
  return time === '09:00'
    ? start < noon && end > date + ' 00:00'
    : start.slice(0, 10) <= date && end > noon;
}

function validCalendarSlot(slot) {
  return validDate(slot?.date) && (slot.time === '09:00' || slot.time === '18:00');
}

export function hasCalendarSlotLeave(slot, forms, shift) {
  if (!validCalendarSlot(slot) || !Array.isArray(forms)) return false;
  return forms.some(form => (isPendingLeave(form) || form?.status === 'COMPLETED') &&
    hasTimeRange(form) && (overlapsClockSlot(form, slot.date, slot.time) || (shift && overlaps(shift, form))));
}

export function hasPendingLeaveForPunch(row, time, forms = row?.forms) {
  if (!validDate(row?.date) || (time !== '09:00' && time !== '18:00') || !Array.isArray(forms)) return false;
  return forms.some(form => isPendingLeave(form) && hasTimeRange(form) && overlapsClockSlot(form, row.date, time));
}

export function punchActionTimes(row, forms = row?.forms) {
  return punchCorrectionTimes(row).filter(time => !hasPendingLeaveForPunch(row, time, forms));
}

function calendarDirections(row) {
  const types = normalizedExceptionTypes(row);
  const directions = explicitPunchDirections(row, types);
  if (directions.morning || directions.afternoon) return directions;
  if (validTime(row.scheduledPunch)) {
    return { morning: row.scheduledPunch < '12:00', afternoon: row.scheduledPunch >= '12:00' };
  }
  if (hasTimeRange(row)) {
    const morning = overlapsClockSlot(row, row.date, '09:00');
    const afternoon = overlapsClockSlot(row, row.date, '18:00');
    if (morning || afternoon) return { morning, afternoon };
  }
  return { morning: false, afternoon: types.some(type => absenceType.test(type)) };
}

const dayLength = 86_400_000;

// The workbench and WE-Time use Beijing wall time, including on a Mac abroad.
export function attendanceTime(now = Date.now()) {
  return new Date(now + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
}

export function calendarPagePeriod(period, page) {
  if (page === 0) return period;
  const first = new Date(Date.parse(period.end + 'T00:00:00Z') + dayLength);
  const month = first.getUTCMonth() + page - 1;
  const date = (offset, day) => new Date(Date.UTC(first.getUTCFullYear(), month + offset, day)).toISOString().slice(0, 10);
  return { start: date(0, page === 1 ? first.getUTCDate() : 1), end: date(1, 0) };
}

export function hasCalendarSlotException(slot, rows) {
  if (!validCalendarSlot(slot)) return false;
  const direction = slot.time === '09:00' ? 'morning' : 'afternoon';
  return rows.some(row => row.date === slot.date && calendarDirections(row)[direction]);
}

export function buildAttendanceCalendar(period, rows, forms = []) {
  if (!validDate(period?.start) || !validDate(period.end) || period.start > period.end) return [];
  const rowsByDate = new Map();
  let firstDate = period.start;
  let lastDate = period.end;
  for (const row of rows) {
    if (!validDate(row?.date)) continue;
    const day = rowsByDate.get(row.date) ?? { morning: [], afternoon: [], unclassified: [] };
    const { morning, afternoon } = calendarDirections(row);
    if (morning) day.morning.push(row);
    if (afternoon) day.afternoon.push(row);
    if (!morning && !afternoon) day.unclassified.push(row);
    rowsByDate.set(row.date, day);
    if (row.date < firstDate) firstDate = row.date;
    if (row.date > lastDate) lastDate = row.date;
  }

  const byFormId = new Map();
  for (const form of forms) {
    if (hasTimeRange(form) && validId(form.id) && !byFormId.has(form.id)) byFormId.set(form.id, form);
  }
  const orderedForms = sortProcessingForms([...byFormId.values()], []).map(({ form }) => form);
  const firstDay = new Date(firstDate + 'T00:00:00Z');
  // Advance calendar dates in UTC so the browser's time zone and daylight-saving transitions cannot move a column.
  const monday = firstDay.getTime() - ((firstDay.getUTCDay() + 6) % 7) * dayLength;
  const end = Date.parse(lastDate + 'T00:00:00Z');
  const weeks = [];
  for (let stamp = monday; stamp <= end; stamp += 7 * dayLength) {
    weeks.push(Array.from({ length: 7 }, (_, offset) => {
      const date = new Date(stamp + offset * dayLength).toISOString().slice(0, 10);
      const inPeriod = date >= period.start && date <= period.end;
      const day = rowsByDate.get(date);
      const relevant = inPeriod || day ? orderedForms : [];
      return {
        date, inPeriod,
        morning: day?.morning ?? [],
        afternoon: day?.afternoon ?? [],
        unclassified: day?.unclassified ?? [],
        morningForms: relevant.filter(form => overlapsClockSlot(form, date, '09:00')),
        afternoonForms: relevant.filter(form => overlapsClockSlot(form, date, '18:00')),
      };
    }));
  }
  return weeks;
}

export function punchFormsAt(records, date, time, direction = time === '09:00' ? 'arrival' : 'departure') {
  if (!Array.isArray(records)) return [];
  return records.filter(form => form?.date === date && form.time === time &&
    (!form.direction || form.direction === direction));
}

export function isEffectivePunch(form) {
  return isPendingLeave(form) || form?.status === 'COMPLETED';
}

export function punchFormsForRow(row, punchForms) {
  return punchCorrectionTimes(row).flatMap(time => punchFormsAt(punchForms, row.date, time));
}

export function sortProcessingForms(leaveForms, punchForms) {
  const records = [
    ...leaveForms.map(form => ({ form, kind: 'leave' })),
    ...punchForms.map(form => ({ form, kind: 'punch' })),
  ];
  return records.sort(({ form: left }, { form: right }) => {
    const leftTime = Number.isFinite(left.createdAt) ? left.createdAt : -Infinity;
    const rightTime = Number.isFinite(right.createdAt) ? right.createdAt : -Infinity;
    if (leftTime !== rightTime) return rightTime - leftTime;
    if (leftTime !== -Infinity) return 0;
    return (left.sourceOrder ?? Infinity) - (right.sourceOrder ?? Infinity) || 0;
  });
}

function leaveIncrementMinutes(kind) {
  return kind === 'annual' ? 60 : kind === 'transfer' ? 30 : 0;
}

export function calendarLeaveFitsSlot(slot, plan) {
  if (!validCalendarSlot(slot) || !hasTimeRange(plan) ||
    plan.start.slice(0, 10) !== slot.date || plan.end.slice(0, 10) !== slot.date) return false;
  const noon = slot.date + ' 12:00';
  return slot.time === '09:00' ? plan.end <= noon : plan.start >= noon;
}

export function planCalendarLeavePeriod(slot, kind, startClock, endClock) {
  if (!validCalendarSlot(slot) || !validTime(startClock) || !validTime(endClock)) return null;
  const start = slot.date + ' ' + startClock;
  const end = slot.date + ' ' + endClock;
  if (!calendarLeaveFitsSlot(slot, { start, end })) return null;
  return manualLeavePeriod(kind, start, end);
}

export function planFutureLeave(kind, start, end, now = Date.now()) {
  if (!hasTimeRange({ start, end }) || start <= attendanceTime(now)) return null;
  return manualLeavePeriod(kind, start, end);
}

function manualLeavePeriod(kind, start, end) {
  const incrementMinutes = leaveIncrementMinutes(kind);
  const minutes = (toTime(end) - toTime(start)) / 60_000;
  if (!incrementMinutes || Number(start.slice(-2)) % 5 || Number(end.slice(-2)) % 5 || minutes < incrementMinutes) return null;
  return { start, end, minutes, incrementMinutes };
}

// WE-Time uses wall-clock values. Browser time zones must not change the duration.
const toTime = value => Date.parse(value.replace(' ', 'T') + 'Z');

export function planLeavePeriod(row, kind = 'transfer') {
  const period = row?.shiftLeave ?? row;
  if (!hasTimeRange(period)) return null;
  const incrementMinutes = leaveIncrementMinutes(kind);
  if (!incrementMinutes) return null;

  const toTimestamp = value => new Date(value).toISOString().slice(0, 16).replace('T', ' ');
  const start = toTime(period.start);
  const end = toTime(period.end);
  const minute = 60_000;
  const step = 5 * minute;
  const increment = incrementMinutes * minute;
  const types = normalizedExceptionTypes(row);
  const isLate = types.some(type => /^(?:迟到|旷工迟到|(?:late|tardy)\b)/i.test(type));
  const isEarly = types.some(type => /^(?:早退|early (?:leave|departure)\b)/i.test(type));
  if (row.shiftLeave || (!isLate && !isEarly)) {
    return { start: period.start, end: period.end, minutes: (end - start) / minute, incrementMinutes: 0 };
  }

  // Keep the scheduled side fixed when the picker supports it, and cover the full absence.
  const anchorAtEnd = isEarly && !isLate;
  const anchor = anchorAtEnd ? Math.ceil(end / step) * step : Math.floor(start / step) * step;
  const uncovered = anchorAtEnd ? anchor - start : end - anchor;
  const duration = Math.ceil(uncovered / increment) * increment;
  const plannedStart = toTimestamp(anchorAtEnd ? anchor - duration : anchor);
  const plannedEnd = toTimestamp(anchorAtEnd ? anchor : anchor + duration);
  if (!validTimestamp(plannedStart) || !validTimestamp(plannedEnd)) return null;
  return { start: plannedStart, end: plannedEnd, minutes: duration / minute, incrementMinutes };
}

export function leaveDescription(kind, minutes, manual = '') {
  const override = typeof manual === 'string' ? manual.trim() : '';
  if (override) return override;
  if (kind === 'transfer') {
    if (minutes === 30) return '因交通拥堵';
    if (minutes > 30 && minutes < 60) return '个人原因有事耽误';
    if (minutes > 60) return '家里有事需要人为处理';
  }
  return '因为个人原因请假';
}

export function findLeaveConflicts(period, forms) {
  return forms.filter(form => !isRetired(form) && overlaps(period, form));
}

export const lateTransferLimits = Object.freeze(Array.from({ length: 16 }, (_, index) => (index + 1) * 30));
export const defaultLateTransferLimit = 60;

export function lateMinutes(row) {
  return (toTime(row.end) - toTime(row.start)) / 60_000;
}

export function planLateTransfers(rows, period, forms, checkCorrection = () => '', maxLateMinutes = defaultLateTransferLimit) {
  const entries = [];
  const skipped = [];
  if (!lateTransferLimits.includes(maxLateMinutes)) return { entries, skipped };
  for (const row of rows) {
    if (!row.canApply || row.shiftLeave || !hasTimeRange(row) ||
        row.date < period.start || row.date > period.end ||
        row.start.slice(0, 10) !== row.date || row.end.slice(0, 10) !== row.date) continue;
    const types = normalizedExceptionTypes(row);
    if (!types.length || !types.every(type => lateType.test(type))) continue;
    // Apply the lateness limit before rounding to the A02 leave increment.
    if (lateMinutes(row) > maxLateMinutes) continue;
    const plan = planLeavePeriod(row, 'transfer');
    if (!plan || findLeaveConflicts(plan, forms).length) continue;
    const reason = checkCorrection(row) ||
      (plan.end.slice(0, 10) > period.end ? '调休时段超出本周期' :
        entries.some(entry => overlaps(entry.plan, plan)) ? '取整后与另一笔调休重叠' : '');
    if (reason) skipped.push({ row, reason });
    else entries.push({ row, plan });
  }
  return { entries, skipped };
}

export function buildAttendanceRows(exceptions, forms) {
  forms.forEach(validateForm);

  const rows = exceptions.map(toExceptionRow).sort(inChronologicalOrder);
  const shifts = pairedPunchShifts(rows);
  const merged = [];
  for (const row of rows) {
    const previous = merged.at(-1);
    if (previous?.date === row.date && overlaps(previous, row)) {
      if (row.end > previous.end) previous.end = row.end;
      if (!previous.types.includes(row.types[0])) previous.types.push(row.types[0]);
      previous.exceptionIds.push(row.exceptionIds[0]);
    } else {
      merged.push(row);
    }
  }

  return merged.map(row => {
    const pairedShift = shifts.get(row);
    const shiftLeave = row.punchDirection === '上班' ? pairedShift : undefined;
    const matchingForms = [];
    for (const form of forms) {
      const relation = matchRelation(row, form) || (shiftLeave && matchRelation(shiftLeave, form));
      if (relation) matchingForms.push({
        ...form,
        relation,
        canCancel: form.canCancel === true && (form.status === 'ACTIVE' || form.status === 'COMPLETED'),
      });
    }
    return {
      ...row,
      id: JSON.stringify([row.date, row.start, row.end, row.exceptionIds]),
      forms: matchingForms,
      ...(shiftLeave ? { shiftLeave } : pairedShift ? { pairedDeparture: true } : {}),
      canApply: Boolean(row.start || shiftLeave) && matchingForms.every(isRetired),
    };
  });
}
