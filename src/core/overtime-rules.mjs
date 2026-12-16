import { formatClock, parseClock } from './time.mjs';

/**
 * Company overtime rules. Clock strings are "HH:mm".
 *
 * - `tiers`: arrival windows checked in order. An arrival at or before `arriveBy` uses that tier's
 *   normal end and overtime start. Arrivals after the last tier are late and use the last tier.
 * - `breaks`: rest periods removed from working time.
 * - Workday overtime runs from the tier's `overtimeFrom` to the last punch.
 * - Rest days and statutory holidays count the actual working time, minus breaks.
 */
export const DEFAULT_RULES = Object.freeze({
  version: 2,
  tiers: [
    { arriveBy: '08:30', normalEnd: '17:30', overtimeFrom: '18:00', label: '标准班次' },
    { arriveBy: '09:00', normalEnd: '19:00', overtimeFrom: '19:00', label: '弹性班次' },
  ],
  breaks: [
    { name: '午休', start: '12:00', end: '13:00' },
    { name: '晚饭', start: '17:30', end: '18:30' },
  ],
  // Company rule: time before 08:30 is never counted, on any day type.
  earliestStart: '08:30',
  // The company counts on-time overtime from 18:00, inside the dinner window, so the default keeps it.
  deductBreaksFromWorkdayOvertime: false,
  deductBreaksOnRestDays: true,
  // Company rule: overtime is counted in 0.5 h units, rounded down; under 0.5 h counts as zero.
  roundingMinutes: 30,
  minimumOvertimeMinutes: 30,
  restDayMinimumMinutes: 0,
  monthlyTargetHours: 0,
});

const MAX_TIERS = 6;
export const OVERTIME_UNIT = 30;

function halfHours(value, fallback) {
  const number = Number(value);
  if (!Number.isInteger(number) || number > 480) return fallback;
  return Math.max(OVERTIME_UNIT, Math.round(number / OVERTIME_UNIT) * OVERTIME_UNIT);
}
const MAX_BREAKS = 6;

function clock(value, fallback) {
  const minutes = parseClock(value);
  return minutes === undefined ? fallback : formatClock(minutes);
}

function integer(value, fallback, min, max) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}

/**
 * Returns a complete, validated copy of rules, filling gaps from defaults.
 * Invalid tiers or breaks are dropped; an empty tier list falls back to the defaults.
 */
export function normalizeRules(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const tiers = (Array.isArray(source.tiers) ? source.tiers : DEFAULT_RULES.tiers).slice(0, MAX_TIERS)
    .map(tier => ({
      arriveBy: clock(tier?.arriveBy),
      normalEnd: clock(tier?.normalEnd),
      overtimeFrom: clock(tier?.overtimeFrom),
      label: typeof tier?.label === 'string' && tier.label.trim() ? tier.label.trim().slice(0, 20) : '班次',
    }))
    .filter(tier => tier.arriveBy && tier.normalEnd && tier.overtimeFrom &&
      parseClock(tier.normalEnd) > parseClock(tier.arriveBy) && parseClock(tier.overtimeFrom) >= parseClock(tier.normalEnd))
    .sort((a, b) => parseClock(a.arriveBy) - parseClock(b.arriveBy));
  const breaks = (Array.isArray(source.breaks) ? source.breaks : DEFAULT_RULES.breaks).slice(0, MAX_BREAKS)
    .map(item => ({
      name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 20) : '休息',
      start: clock(item?.start),
      end: clock(item?.end),
    }))
    .filter(item => item.start && item.end && parseClock(item.end) > parseClock(item.start));
  return {
    version: 2,
    tiers: tiers.length ? tiers : DEFAULT_RULES.tiers.map(tier => ({ ...tier })),
    breaks,
    earliestStart: clock(source.earliestStart) ?? DEFAULT_RULES.earliestStart,
    deductBreaksFromWorkdayOvertime: typeof source.deductBreaksFromWorkdayOvertime === 'boolean'
      ? source.deductBreaksFromWorkdayOvertime : DEFAULT_RULES.deductBreaksFromWorkdayOvertime,
    deductBreaksOnRestDays: typeof source.deductBreaksOnRestDays === 'boolean'
      ? source.deductBreaksOnRestDays : DEFAULT_RULES.deductBreaksOnRestDays,
    // Never below the company's 0.5 h unit, even for rules saved by an older version.
    roundingMinutes: halfHours(source.roundingMinutes, DEFAULT_RULES.roundingMinutes),
    minimumOvertimeMinutes: halfHours(source.minimumOvertimeMinutes, DEFAULT_RULES.minimumOvertimeMinutes),
    restDayMinimumMinutes: integer(source.restDayMinimumMinutes, DEFAULT_RULES.restDayMinimumMinutes, 0, 480),
    monthlyTargetHours: integer(source.monthlyTargetHours, DEFAULT_RULES.monthlyTargetHours, 0, 300),
  };
}

/** Converts normalized rules to minute values used by the engine. */
export function compileRules(rules) {
  const normalized = normalizeRules(rules);
  return {
    ...normalized,
    tiers: normalized.tiers.map(tier => ({
      ...tier,
      arriveByMinutes: parseClock(tier.arriveBy),
      normalEndMinutes: parseClock(tier.normalEnd),
      overtimeFromMinutes: parseClock(tier.overtimeFrom),
    })),
    breaks: normalized.breaks.map(item => ({ ...item, startMinutes: parseClock(item.start), endMinutes: parseClock(item.end) })),
    earliestStartMinutes: parseClock(normalized.earliestStart),
  };
}

/** Plain-language rule summary for the UI. */
export function describeRules(rules) {
  const { tiers, breaks, earliestStart, deductBreaksFromWorkdayOvertime, roundingMinutes, minimumOvertimeMinutes } = normalizeRules(rules);
  const lines = [`${earliestStart} 之前的打卡一律按 ${earliestStart} 计算，提早到岗不计时长（含周末和节假日）`];
  lines.push(...tiers.map((tier, index) => {
    const from = index === 0 ? `${tier.arriveBy} 前到岗` : `${tiers[index - 1].arriveBy}–${tier.arriveBy} 到岗`;
    return `${from}：${tier.normalEnd} 正常下班，${tier.overtimeFrom} 起算加班`;
  }));
  lines.push(`晚于 ${tiers.at(-1).arriveBy} 到岗记为迟到，按 ${tiers.at(-1).overtimeFrom} 起算加班`);
  lines.push('周末和节假日按实际工作时长计算加班' + (breaks.length ? `，剔除${breaks.map(item => `${item.name} ${item.start}–${item.end}`).join('、')}` : ''));
  if (deductBreaksFromWorkdayOvertime) lines.push('工作日加班时段内的休息时间也会剔除');
  lines.push(`单日加班不足 ${minimumOvertimeMinutes / 60} 小时不计，超出部分按 ${roundingMinutes / 60} 小时为单位向下取整`);
  return lines;
}
