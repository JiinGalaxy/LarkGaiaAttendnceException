// Date and clock helpers. All calendar dates are local "YYYY-MM-DD" strings;
// clock values are minutes after the midnight that starts the attendance date
// (values >= 1440 mean the next calendar day).

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_PATTERN = /^([01]?\d|2[0-3])[:：]([0-5]\d)(?:[:：]([0-5]\d)(?:\.\d+)?)?$/;
const STAMP_PATTERN = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]+(\d{1,2})[:：](\d{2})(?:[:：](\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** @returns {boolean} true for a real calendar date in YYYY-MM-DD form. */
export function isDate(value) {
  if (typeof value !== 'string') return false;
  const match = value.match(DAY_PATTERN);
  if (!match) return false;
  const time = Date.UTC(+match[1], +match[2] - 1, +match[3]);
  return new Date(time).toISOString().slice(0, 10) === value;
}

const pad = value => String(value).padStart(2, '0');

/** Formats a Date as a local calendar date. */
export function toDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Today's local calendar date. */
export function today(now = new Date()) {
  return toDate(now);
}

function utcDay(date) {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

/** Adds whole days to a calendar date. */
export function addDays(date, days) {
  return new Date(utcDay(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Day difference `to - from`. */
export function daysBetween(from, to) {
  return Math.round((utcDay(to) - utcDay(from)) / 86_400_000);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date) {
  return new Date(utcDay(date)).getUTCDay();
}

export const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** Inclusive list of dates. */
export function dateRange(start, end) {
  const dates = [];
  if (!isDate(start) || !isDate(end) || start > end) return dates;
  for (let date = start; date <= end && dates.length < 400; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** Monday of the week that contains `date`. */
export function weekStart(date) {
  return addDays(date, -((weekday(date) + 6) % 7));
}

/** Parses "HH:mm[:ss]" into minutes, or undefined. */
export function parseClock(value) {
  if (typeof value !== 'string') return undefined;
  const match = value.trim().match(CLOCK_PATTERN);
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

/**
 * Parses a WE-Time time value relative to an attendance date.
 * Accepts "HH:mm", "YYYY-MM-DD HH:mm[:ss]", ISO stamps and "HH:mm+1" (next day).
 * @returns {number|undefined} minutes after the attendance date's midnight.
 */
export function parseTimeOnDate(value, date) {
  if (Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const nextDay = text.match(/^(.+?)\s*(?:\+1|次日)$/);
  if (nextDay) {
    const clock = parseClock(nextDay[1]);
    return clock === undefined ? undefined : clock + 1440;
  }
  const clock = parseClock(text);
  if (clock !== undefined) return clock;
  const stamp = text.match(STAMP_PATTERN);
  if (!stamp || stamp[4] === undefined) return undefined;
  const stampDate = `${stamp[1]}-${pad(stamp[2])}-${pad(stamp[3])}`;
  if (!isDate(stampDate) || !isDate(date)) return undefined;
  const hour = Number(stamp[4]);
  const minute = Number(stamp[5]);
  if (hour > 23 || minute > 59) return undefined;
  return daysBetween(date, stampDate) * 1440 + hour * 60 + minute;
}

/** Extracts a calendar date from "YYYY-MM-DD…", "YYYY/M/D…" or an ISO stamp. */
export function parseDateValue(value) {
  if (typeof value !== 'string') return undefined;
  const stamp = value.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!stamp) return undefined;
  const date = `${stamp[1]}-${pad(stamp[2])}-${pad(stamp[3])}`;
  return isDate(date) ? date : undefined;
}

/** Formats minutes after midnight as "HH:mm", adding "次日" past midnight. */
export function formatClock(minutes, { nextDayLabel = '次日 ' } = {}) {
  if (!Number.isFinite(minutes)) return '--:--';
  const day = Math.floor(minutes / 1440);
  const rest = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const text = `${pad(Math.floor(rest / 60))}:${pad(rest % 60)}`;
  return day > 0 ? nextDayLabel + text : text;
}

/** Formats a duration: 135 → "2小时15分". */
export function formatDuration(minutes, { zero = '0', compact = false } = {}) {
  if (!Number.isFinite(minutes) || minutes <= 0) return zero;
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (compact) return rest ? `${hours}h${pad(rest)}m` : `${hours}h`;
  if (!hours) return `${rest}分`;
  return rest ? `${hours}小时${rest}分` : `${hours}小时`;
}

/** Minutes as decimal hours with two decimals at most: 135 → 2.25. */
export function toHours(minutes) {
  return Math.round((minutes / 60) * 100) / 100;
}

/** Overlap length between [a1,a2) and [b1,b2). */
export function overlap(a1, a2, b1, b2) {
  return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
}

/** Minutes after midnight of `date` for a Date instant (local time). */
export function minutesOnDate(instant, date) {
  return daysBetween(date, toDate(instant)) * 1440 + instant.getHours() * 60 + instant.getMinutes();
}
