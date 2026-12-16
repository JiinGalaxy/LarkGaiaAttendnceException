import { chineseHoliday } from './china-holiday-calendar.mjs';
import { readPersonalFormsApi } from './personal-forms-api.mjs';
import { transferLeaveName } from './we-time-model.mjs';

const iso = ms => new Date(ms).toISOString().slice(0, 10);
const oneDay = 86400000;

export function estimatePeriod(now = Date.now()) {
  const end = iso(now + 8 * 3600000);
  const [year, month, day] = end.split('-').map(Number);
  const last = new Date(Date.UTC(year, month - 2, 0)).getUTCDate();
  return {
    start: iso(Date.UTC(year, month - 3, Math.min(day, last))), end,
    monthStart: end.slice(0, 8) + '01', monthEnd: iso(Date.UTC(year, month, 0)),
  };
}

function restDay(date) {
  const day = new Date(date).getUTCDay();
  return day === 0 || day === 6 || Boolean(chineseHoliday(date));
}

function clock(value, date) {
  if (value == null || value === '' || value === '--:--') return null;
  const match = String(value).trim().match(/^(?:(\d{4}-\d\d-\d\d)[ T])?([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?$/);
  if (!match) throw new Error(date + ' 的打卡时间无法识别，请核对 WE-Time。');
  if (match[1] && match[1] !== date) return null;
  return Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] || 0);
}

export function overtimeHours(date, punches) {
  const seconds = punches.map(value => clock(value, date)).filter(value => value != null);
  if (!seconds.length) return 0;
  const from = restDay(date) ? Math.min(...seconds) : 18.5 * 3600;
  return Math.floor(Math.max(0, Math.max(...seconds) - from) / 1800) / 2;
}

export async function leaveDeductions(forms, period, request) {
  let approved = 0, pending = 0;
  for (const form of forms) {
    if (form.leaveCode ? form.leaveCode.toUpperCase() !== 'A02' : !transferLeaveName.test(form.type)) continue;
    const done = form.status === 'COMPLETED';
    if (!done && !['ACTIVE', 'COMPLETING'].includes(form.status)) continue;
    const first = done ? period.start : period.monthStart;
    const last = done ? period.end : period.monthEnd;
    const start = form.start.slice(0, 10), end = form.end.slice(0, 10);
    if (end < first || start > last) continue;
    if (start < first || end > last) throw new Error(start + ' 的调休跨越统计边界，无法拆分实际计假时长。');
    let { leaveHours, leaveUnit } = form;
    if (leaveHours == null || leaveHours === '') {
      const detail = await request({ op: 'leave-hours', processId: form.processId, workItemId: form.workItemId ?? '' });
      if (!detail?.ok || (detail.data?.ApproveState && detail.data.ApproveState !== form.status)) {
        throw new Error(start + ' 的调休单详情无法核对，请重新估算。');
      }
      leaveHours = detail.data?.LeaveHours;
      leaveUnit = detail.data?.LeaveUnit;
    }
    const hours = Number(leaveHours);
    if (!Number.isFinite(hours) || hours <= 0 || !['H', '1', '小时', ''].includes(String(leaveUnit ?? '').toUpperCase())) {
      throw new Error(start + ' 的调休单未返回有效小时数，暂时无法估算。');
    }
    if (done) approved += hours;
    else pending += hours;
  }
  return { approved, pending };
}

async function readMonth(request, dates) {
  const result = await request({ op: 'punch-sheet', beginDate: dates[0], endDate: dates.at(-1) });
  const error = '未读齐 ' + dates[0].slice(0, 7) + ' 的打卡记录，请稍后重试。';
  if (!result?.ok || !Array.isArray(result.data)) throw new Error(result?.message || error);
  const days = new Map();
  for (const row of result.data) {
    const date = String(row?.CALENDARDATE).slice(0, 10);
    if (!dates.includes(date)) continue;
    if (days.has(date) || !('TimeFrom' in row || 'TimeTo' in row)) throw new Error(error);
    days.set(date, row);
  }
  if (days.size !== dates.length) throw new Error(error);
  return dates.map(date => {
    const row = days.get(date);
    return { date, times: [row.TimeFrom, row.TimeSecondFrom, row.TimeSecondTo, row.TimeTo] };
  });
}

export async function readTransferEstimate(request, period, deadline) {
  const months = new Map();
  for (let time = Date.parse(period.start); time <= Date.parse(period.end); time += oneDay) {
    const date = iso(time), month = date.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(date);
  }
  const [history, ...sheets] = await Promise.all([
    readPersonalFormsApi(request, { deadline, leaveOnly: true, period: { start: period.start, end: period.monthEnd } }),
    ...Array.from(months.values(), dates => readMonth(request, dates)),
  ]);
  if (history.error) throw new Error(history.message);
  const { approved, pending } = await leaveDeductions(history.forms, period, request);
  const days = sheets.flat();
  // The shift summary can miss unscheduled punches. Read the entire natural day on rest days.
  const rest = days.filter(day => restDay(day.date));
  for (let i = 0; i < rest.length; i += 3) {
    await Promise.all(rest.slice(i, i + 3).map(async day => {
      const result = await request({ op: 'daily-punches', punchDate: day.date });
      if (!result?.ok || !Array.isArray(result.data) || result.data.some(t => !t)) {
        throw new Error(day.date + ' 的打卡流水未读齐，请稍后重试。');
      }
      if (result.data.length) day.times = result.data;
    }));
  }
  const earned = days.reduce((sum, day) => sum + overtimeHours(day.date, day.times), 0);
  return { earned, approved, pending, available: Math.max(0, earned - approved - pending) };
}
