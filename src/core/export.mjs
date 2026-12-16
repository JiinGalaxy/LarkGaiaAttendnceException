import { DAY_TYPES } from './workday-calendar.mjs';
import { STATUS_LABELS } from './overtime-engine.mjs';
import { WEEKDAY_NAMES, formatClock, toHours, weekday } from './time.mjs';

function cell(value) {
  const text = String(value ?? '');
  // Prevent spreadsheet formula injection and quote separators.
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** CSV (UTF-8 with BOM for Excel) of one analyzed period. */
export function toCsv(view) {
  const header = ['日期', '星期', '日类型', '上班打卡', '下班打卡', '班次', '加班起算', '在岗工时(小时)', '加班(小时)', '迟到(分钟)', '早退(分钟)', '状态', '官方异常', '数据来源', '备注'];
  const rows = view.days.map(day => [
    day.date, WEEKDAY_NAMES[weekday(day.date)], day.calendar?.makeup ? day.calendar.label : DAY_TYPES[day.dayType],
    Number.isFinite(day.first) ? formatClock(day.first) : '', Number.isFinite(day.last) ? formatClock(day.last) : '',
    day.tier?.label ?? '', Number.isFinite(day.overtimeFrom) ? formatClock(day.overtimeFrom) : day.restDay ? '全天' : '',
    toHours(day.workMinutes), toHours(day.overtime), day.lateMinutes || '', day.earlyMinutes || '',
    STATUS_LABELS[day.status] ?? day.status, (day.exceptions ?? []).join('、'),
    { raw: '打卡明细', api: '打卡汇总', manual: '手动修正' }[day.source] ?? '', day.note,
  ]);
  const s = view.summary;
  rows.push([]);
  rows.push(['合计', '', '', '', '', '', '', toHours(s.workMinutes), toHours(s.overtime), s.lateMinutes || '', '', '', '', '', '']);
  rows.push(['工作日加班', toHours(s.overtimeByType.workday), '休息日加班', toHours(s.overtimeByType.restday), '节假日加班', toHours(s.overtimeByType.holiday)]);
  return '\uFEFF' + [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n');
}
