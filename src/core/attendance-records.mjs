import { dateRange, isDate, parseDateValue, parseTimeOnDate, today } from './time.mjs';

const EXCEPTION_CODES = { F: '迟到', G: '早退', M: '未打卡', H: '旷工' };

/**
 * Picks the attendance period to show from WE-Time's period list.
 * @returns {{ number: number, start: string, end: string, label: string }[]}
 */
export function normalizePeriods(raw) {
  const list = Array.isArray(raw?.periods) ? raw.periods : [];
  return list.map(item => ({
    number: Number(item.periodNumber),
    start: parseDateValue(String(item.startDate ?? '')),
    end: parseDateValue(String(item.endDate ?? '')),
    label: typeof item.periodName === 'string' ? item.periodName : '',
  })).filter(item => Number.isInteger(item.number) && item.start && item.end && item.start <= item.end)
    .map(item => ({ ...item, label: item.label || `${item.start} 至 ${item.end}` }))
    .sort((a, b) => b.start.localeCompare(a.start));
}

/** The period that contains `date`, else the most recent one. */
export function currentPeriod(periods, date = today()) {
  return periods.find(item => item.start <= date && date <= item.end) ?? periods[0] ?? null;
}

/** A calendar-month fallback period when WE-Time does not return periods. */
export function monthPeriod(date = today()) {
  const [year, month] = date.split('-').map(Number);
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { number: 0, start, end: `${start.slice(0, 8)}${String(last).padStart(2, '0')}`, label: `${year} 年 ${month} 月` };
}

/** Converts raw punch records for one date ("punchDateTime") to minutes on that date. */
export function rawPunchMinutes(records, date) {
  if (!Array.isArray(records)) return [];
  return records.map(item => parseTimeOnDate(String(item?.punchDateTime ?? ''), date)).filter(Number.isFinite);
}

/** Converts a punch-summary row to { date, punches, exceptions }. */
export function summaryRow(row) {
  const date = parseDateValue(String(row?.CALENDARDATE ?? ''));
  if (!date) return null;
  const punches = [];
  const exceptions = [];
  for (const [timeField, typeField] of [['TimeFrom', 'FromType'], ['TimeSecondFrom', 'FromSecondType'], ['TimeSecondTo', 'ToSecondType'], ['TimeTo', 'ToType']]) {
    const minutes = parseTimeOnDate(String(row[timeField] ?? ''), date);
    if (Number.isFinite(minutes)) punches.push(minutes);
    const code = String(row[typeField] ?? '');
    if (EXCEPTION_CODES[code]) exceptions.push(EXCEPTION_CODES[code]);
  }
  // A clock-out earlier than the clock-in means the shift ended after midnight.
  if (punches.length >= 2 && punches.at(-1) < punches[0] && punches.at(-1) < 12 * 60) punches[punches.length - 1] += 1440;
  const shift = ['ClassName', 'ShiftName', 'TimeClassName'].map(field => row[field]).find(value => typeof value === 'string' && value.trim());
  return { date, punches, exceptions: [...new Set(exceptions)], ...(shift ? { shift: shift.trim() } : {}) };
}

/**
 * Merges WE-Time punch data with the user's manual overrides.
 * Raw punch records win over the summary because they hold every swipe.
 * @param {{ start: string, end: string }} period
 * @param {{ summary?: object[], raw?: Record<string, object[]>, overrides?: Record<string, object> }} sources
 * @returns {import('./overtime-engine.mjs').DayInput[]}
 */
export function buildDayInputs(period, { summary = [], raw = {}, overrides = {} } = {}) {
  const summaryByDate = new Map();
  for (const row of summary) {
    const parsed = summaryRow(row);
    if (parsed) summaryByDate.set(parsed.date, parsed);
  }
  return dateRange(period.start, period.end).map(date => {
    const fromSummary = summaryByDate.get(date);
    const rawPunches = ownPunches(raw, date);
    let punches = rawPunches.length ? rawPunches : fromSummary?.punches ?? [];
    const source = rawPunches.length ? 'raw' : fromSummary?.punches.length ? 'api' : '';
    const override = overrides[date];
    const input = { date, punches, source, exceptions: fromSummary?.exceptions ?? [], shift: fromSummary?.shift };
    if (override && typeof override === 'object') {
      if (Array.isArray(override.punches)) {
        input.punches = override.punches.filter(Number.isFinite);
        input.source = 'manual';
      }
      if (['workday', 'restday', 'holiday'].includes(override.dayType)) input.dayType = override.dayType;
      if (override.excluded === true) input.excluded = true;
      if (typeof override.note === 'string') input.note = override.note.slice(0, 200);
    }
    return input;
  });
}

function nextDate(date) {
  return new Date(Date.parse(date + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
}

const CARRY_OVER_LIMIT = 5 * 60;

// Punches before 05:00 close the previous day's shift when that day has punches of its own.
function ownPunches(raw, date) {
  const previous = previousDate(date);
  const carried = rawPunchMinutes(raw[previous], previous).length > 0;
  const own = rawPunchMinutes(raw[date], date).filter(minute => !carried || minute >= CARRY_OVER_LIMIT);
  if (!own.length) return [];
  const next = nextDate(date);
  return [...own, ...rawPunchMinutes(raw[next], next).filter(minute => minute < CARRY_OVER_LIMIT).map(minute => minute + 1440)];
}

function previousDate(date) {
  return new Date(Date.parse(date + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
}
/** Which dates need raw punch records: every elapsed date in the period. */
export function datesToFetch(period, now = today()) {
  return dateRange(period.start, period.end < now ? period.end : now).filter(isDate);
}
