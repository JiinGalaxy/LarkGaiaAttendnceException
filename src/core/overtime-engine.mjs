import { compileRules } from './overtime-rules.mjs';
import { classifyDay } from './workday-calendar.mjs';
import { formatClock, formatDuration, minutesOnDate, overlap, today as todayOf } from './time.mjs';

/**
 * @typedef {object} DayInput
 * @property {string} date               YYYY-MM-DD
 * @property {number[]} punches          minutes after the date's midnight (>= 1440 for next day)
 * @property {'workday'|'restday'|'holiday'} [dayType]  manual override of the calendar
 * @property {boolean} [excluded]        ignore this day in totals (e.g. business trip)
 * @property {string} [note]
 * @property {string} [source]           'api' | 'raw' | 'manual' | 'import'
 */

export const STATUS_LABELS = {
  normal: '正常',
  late: '迟到',
  early: '早退',
  'late-early': '迟到早退',
  missing: '缺卡',
  absent: '无打卡',
  ongoing: '进行中',
  pending: '待打卡',
  rest: '休息',
  future: '未开始',
  excluded: '不计入',
};

function breakOverlap(rules, from, to) {
  return rules.breaks.reduce((sum, item) => sum + overlap(from, to, item.startMinutes, item.endMinutes), 0);
}

function inBreak(rules, minute) {
  return rules.breaks.find(item => item.startMinutes <= minute && minute < item.endMinutes);
}

function roundOvertime(minutes, rules, minimum) {
  if (!(minutes > 0)) return 0;
  const rounded = Math.floor(minutes / rules.roundingMinutes) * rules.roundingMinutes;
  return rounded >= minimum ? rounded : 0;
}

function pickTier(rules, first) {
  const index = rules.tiers.findIndex(tier => first <= tier.arriveByMinutes);
  const tier = rules.tiers[index === -1 ? rules.tiers.length - 1 : index];
  return { tier, late: index === -1 };
}

function segmentsFor(rules, { first, last, restDay, tier }) {
  const points = new Set([first, last]);
  for (const item of rules.breaks) points.add(item.startMinutes).add(item.endMinutes);
  if (!restDay) points.add(tier.normalEndMinutes).add(tier.overtimeFromMinutes);
  const sorted = [...points].filter(point => point >= first && point <= last).sort((a, b) => a - b);
  const segments = [];
  for (let index = 0; index < sorted.length - 1; index++) {
    const from = sorted[index];
    const to = sorted[index + 1];
    if (to <= from) continue;
    const pause = inBreak(rules, from);
    let kind;
    if (restDay) kind = pause && rules.deductBreaksOnRestDays ? 'break' : 'overtime';
    else if (from >= tier.overtimeFromMinutes) kind = pause && rules.deductBreaksFromWorkdayOvertime ? 'break' : 'overtime';
    else if (pause) kind = 'break';
    else kind = from >= tier.normalEndMinutes ? 'buffer' : 'work';
    const previous = segments.at(-1);
    if (previous?.kind === kind && previous.to === from) previous.to = to;
    else segments.push({ kind, from, to, ...(kind === 'break' && pause ? { name: pause.name } : {}) });
  }
  return segments;
}

/**
 * Computes one attendance day.
 * @param {DayInput} input
 * @param {object} rules  raw or normalized rules
 * @param {{ now?: Date }} [options]
 */
export function computeDay(input, rules, { now = new Date() } = {}) {
  const compiled = rules?.tiers?.[0]?.arriveByMinutes !== undefined ? rules : compileRules(rules);
  const { date } = input;
  const calendar = classifyDay(date);
  const dayType = input.dayType ?? calendar.type;
  const restDay = dayType !== 'workday';
  const punches = [...new Set((input.punches ?? []).filter(Number.isFinite).map(Math.round))].sort((a, b) => a - b);
  const currentDate = todayOf(now);
  const isToday = date === currentDate;
  const nowMinutes = isToday ? minutesOnDate(now, date) : undefined;
  const base = {
    date, dayType, calendar, restDay, punches, note: input.note ?? '', source: input.source ?? '',
    excluded: Boolean(input.excluded), first: undefined, last: undefined, tier: null,
    normalEnd: undefined, overtimeFrom: undefined, workMinutes: 0, rawOvertime: 0, overtime: 0,
    lateMinutes: 0, earlyMinutes: 0, provisional: false, segments: [], explanation: [],
  };

  if (!punches.length) {
    const status = date > currentDate ? 'future' : restDay ? 'rest' : isToday ? 'pending' : 'absent';
    return { ...base, status, explanation: [restDay ? `${calendar.label}，无打卡记录` : isToday ? '今日尚未打卡' : '工作日没有打卡记录'] };
  }

  // Arriving early earns nothing: any punch before the counting start is treated as that time.
  const actualFirst = punches[0];
  const countFrom = compiled.earliestStartMinutes;
  let first = Math.max(actualFirst, countFrom);
  let last = Math.max(punches.at(-1), first);
  let provisional = false;
  const clampNote = actualFirst < countFrom ? `${formatClock(actualFirst)} 打卡，早于 ${compiled.earliestStart} 的时间不计，按 ${compiled.earliestStart} 计算` : '';
  if (punches.length === 1) {
    if (isToday && nowMinutes > actualFirst) {
      last = Math.max(nowMinutes, first);
      provisional = true;
    } else {
      const status = isToday ? 'ongoing' : 'missing';
      const tierInfo = restDay ? null : pickTier(compiled, first);
      return {
        ...base, status, first, actualFirst, last: undefined, provisional: isToday,
        tier: tierInfo?.tier ?? null, normalEnd: tierInfo?.tier.normalEndMinutes, overtimeFrom: tierInfo?.tier.overtimeFromMinutes,
        explanation: [`仅有一次打卡（${formatClock(actualFirst)}），无法计算工作时长`],
      };
    }
  }

  const span = last - first;
  const pauses = breakOverlap(compiled, first, last);
  const workMinutes = Math.max(0, span - pauses);
  const explanation = clampNote ? [clampNote] : [];
  let result;

  if (restDay) {
    const raw = Math.max(0, span - (compiled.deductBreaksOnRestDays ? pauses : 0));
    const counted = roundOvertime(raw, compiled, Math.max(compiled.minimumOvertimeMinutes, compiled.restDayMinimumMinutes));
    explanation.push(`${calendar.label}：${formatClock(first)} 到岗，${formatClock(last)}${provisional ? '（当前时间）' : ' 离岗'}`);
    explanation.push(`实际在岗 ${formatDuration(span)}` + (compiled.deductBreaksOnRestDays && pauses ? `，剔除休息 ${formatDuration(pauses)}` : '') + `，加班 ${formatDuration(counted)}`);
    result = { ...base, status: provisional ? 'ongoing' : 'normal', first, actualFirst, last, workMinutes, rawOvertime: raw, overtime: counted, provisional, explanation };
  } else {
    const { tier, late } = pickTier(compiled, first);
    const lateMinutes = late ? first - tier.arriveByMinutes : 0;
    const earlyMinutes = provisional ? 0 : Math.max(0, tier.normalEndMinutes - last);
    const otSpan = Math.max(0, last - tier.overtimeFromMinutes);
    const otPause = compiled.deductBreaksFromWorkdayOvertime ? breakOverlap(compiled, tier.overtimeFromMinutes, Math.max(last, tier.overtimeFromMinutes)) : 0;
    const raw = Math.max(0, otSpan - otPause);
    const counted = roundOvertime(raw, compiled, compiled.minimumOvertimeMinutes);
    let status = late && earlyMinutes ? 'late-early' : late ? 'late' : earlyMinutes ? 'early' : 'normal';
    if (provisional) status = 'ongoing';
    explanation.push(`${formatClock(first)} 到岗 → ${tier.label}${late ? `（迟到 ${formatDuration(lateMinutes)}）` : ''}，${tier.normalEnd} 正常下班，${tier.overtimeFrom} 起算加班`);
    explanation.push(provisional
      ? `当前 ${formatClock(last)}，${last >= tier.overtimeFromMinutes ? `已加班 ${formatDuration(counted)}` : `距离加班起算还有 ${formatDuration(tier.overtimeFromMinutes - last)}`}`
      : `${formatClock(last)} 离岗` + (earlyMinutes ? `，早于正常下班 ${formatDuration(earlyMinutes)}` : '') + `，加班 ${formatDuration(counted)}`);
    if (otPause) explanation.push(`加班时段内剔除休息 ${formatDuration(otPause)}`);
    result = {
      ...base, status, first, actualFirst, last, tier, normalEnd: tier.normalEndMinutes, overtimeFrom: tier.overtimeFromMinutes,
      workMinutes, rawOvertime: raw, overtime: counted, lateMinutes, earlyMinutes, provisional, explanation,
    };
  }
  if (result.overtime < result.rawOvertime) {
    explanation.push(`按规则取整：${formatDuration(result.rawOvertime)} → ${formatDuration(result.overtime)}`);
  }
  result.segments = segmentsFor(compiled, { first, last, restDay, tier: result.tier });
  if (base.excluded) {
    result.status = 'excluded';
    result.explanation.unshift('此日已设为不计入统计');
  }
  return result;
}

function average(values) {
  return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : undefined;
}

/**
 * Aggregates computed days.
 * @param {ReturnType<typeof computeDay>[]} days
 */
export function summarize(days) {
  const counted = days.filter(day => !day.excluded);
  const byType = { workday: 0, restday: 0, holiday: 0 };
  for (const day of counted) byType[day.dayType] += day.overtime;
  const completeWorkdays = counted.filter(day => !day.restDay && Number.isFinite(day.first) && Number.isFinite(day.last) && !day.provisional);
  const overtimeDays = counted.filter(day => day.overtime > 0);
  const peak = overtimeDays.reduce((best, day) => (!best || day.overtime > best.overtime ? day : best), null);
  return {
    days: days.length,
    overtime: byType.workday + byType.restday + byType.holiday,
    overtimeByType: byType,
    rawOvertime: counted.reduce((sum, day) => sum + day.rawOvertime, 0),
    workMinutes: counted.reduce((sum, day) => sum + day.workMinutes, 0),
    attendanceDays: counted.filter(day => day.punches.length > 0).length,
    workdays: counted.filter(day => !day.restDay && day.status !== 'future').length,
    restDaysWorked: counted.filter(day => day.restDay && day.punches.length > 0).length,
    overtimeDays: overtimeDays.length,
    lateCount: counted.filter(day => day.lateMinutes > 0).length,
    lateMinutes: counted.reduce((sum, day) => sum + day.lateMinutes, 0),
    earlyCount: counted.filter(day => day.earlyMinutes > 0).length,
    missingCount: counted.filter(day => day.status === 'missing').length,
    absentCount: counted.filter(day => day.status === 'absent').length,
    averageArrival: average(completeWorkdays.map(day => day.first)),
    averageDeparture: average(completeWorkdays.map(day => day.last)),
    averageWorkdayOvertime: average(completeWorkdays.map(day => day.overtime)),
    peak: peak ? { date: peak.date, overtime: peak.overtime } : null,
  };
}

/** Groups days by ISO week (Monday start) and sums overtime. */
export function weeklyTotals(days) {
  const weeks = new Map();
  for (const day of days) {
    if (day.excluded) continue;
    const monday = mondayOf(day.date);
    const entry = weeks.get(monday) ?? { week: monday, overtime: 0, workMinutes: 0, days: 0 };
    entry.overtime += day.overtime;
    entry.workMinutes += day.workMinutes;
    if (day.punches.length) entry.days++;
    weeks.set(monday, entry);
  }
  return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week));
}

function mondayOf(date) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7));
  return value.toISOString().slice(0, 10);
}
