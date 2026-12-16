import { isDate, weekday } from './time.mjs';

// 国务院办公厅节假日安排：
// 2025 国办发明电〔2024〕12号 https://www.gov.cn/zhengce/zhengceku/202411/content_6986383.htm
// 2026 国办发明电〔2025〕7号  https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm
// 2027 国办发明电〔2026〕10号 https://www.gov.cn/zhengce/content/202611/content_7085101.htm
// `statutory` lists the legal holiday days themselves (《全国年节及纪念日放假办法》), which are
// the days paid at the statutory-holiday overtime rate. Other days in a range are rest days.
export const HOLIDAY_SCHEDULE = [
  { name: '元旦', start: '2025-01-01', end: '2025-01-01', statutory: ['2025-01-01'], workdays: [] },
  { name: '春节', start: '2025-01-28', end: '2025-02-04', statutory: ['2025-01-28', '2025-01-29', '2025-01-30', '2025-01-31'], workdays: ['2025-01-26', '2025-02-08'] },
  { name: '清明节', start: '2025-04-04', end: '2025-04-06', statutory: ['2025-04-04'], workdays: [] },
  { name: '劳动节', start: '2025-05-01', end: '2025-05-05', statutory: ['2025-05-01', '2025-05-02'], workdays: ['2025-04-27'] },
  { name: '端午节', start: '2025-05-31', end: '2025-06-02', statutory: ['2025-05-31'], workdays: [] },
  { name: '国庆节、中秋节', start: '2025-10-01', end: '2025-10-08', statutory: ['2025-10-01', '2025-10-02', '2025-10-03', '2025-10-06'], workdays: ['2025-09-28', '2025-10-11'] },

  { name: '元旦', start: '2026-01-01', end: '2026-01-03', statutory: ['2026-01-01'], workdays: ['2026-01-04'] },
  { name: '春节', start: '2026-02-15', end: '2026-02-23', statutory: ['2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19'], workdays: ['2026-02-14', '2026-02-28'] },
  { name: '清明节', start: '2026-04-04', end: '2026-04-06', statutory: ['2026-04-05'], workdays: [] },
  { name: '劳动节', start: '2026-05-01', end: '2026-05-05', statutory: ['2026-05-01', '2026-05-02'], workdays: ['2026-05-09'] },
  { name: '端午节', start: '2026-06-19', end: '2026-06-21', statutory: ['2026-06-19'], workdays: [] },
  { name: '中秋节', start: '2026-09-25', end: '2026-09-27', statutory: ['2026-09-25'], workdays: [] },
  { name: '国庆节', start: '2026-10-01', end: '2026-10-07', statutory: ['2026-10-01', '2026-10-02', '2026-10-03'], workdays: ['2026-09-20', '2026-10-10'] },

  { name: '元旦', start: '2027-01-01', end: '2027-01-03', statutory: ['2027-01-01'], workdays: [] },
  { name: '春节', start: '2027-02-05', end: '2027-02-13', statutory: ['2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08'], workdays: ['2027-01-31', '2027-02-14'] },
  { name: '清明节', start: '2027-04-03', end: '2027-04-05', statutory: ['2027-04-05'], workdays: [] },
  { name: '劳动节', start: '2027-05-01', end: '2027-05-05', statutory: ['2027-05-01', '2027-05-02'], workdays: ['2027-05-08'] },
  { name: '端午节', start: '2027-06-09', end: '2027-06-09', statutory: ['2027-06-09'], workdays: [] },
  { name: '中秋节', start: '2027-09-15', end: '2027-09-15', statutory: ['2027-09-15'], workdays: [] },
  { name: '国庆节', start: '2027-10-01', end: '2027-10-07', statutory: ['2027-10-01', '2027-10-02', '2027-10-03'], workdays: ['2027-09-26', '2027-10-09'] },
];

export const COVERED_YEARS = [...new Set(HOLIDAY_SCHEDULE.map(item => Number(item.start.slice(0, 4))))];

/** Day categories used by the overtime engine. */
export const DAY_TYPES = {
  workday: '工作日',
  restday: '休息日',
  holiday: '法定节假日',
};

/**
 * Classifies a calendar date.
 * @returns {{ type: 'workday'|'restday'|'holiday', label: string, holiday?: string, makeup?: boolean, covered: boolean }}
 */
export function classifyDay(date) {
  if (!isDate(date)) throw new TypeError('Invalid date: ' + date);
  const covered = COVERED_YEARS.includes(Number(date.slice(0, 4)));
  for (const item of HOLIDAY_SCHEDULE) {
    if (item.workdays.includes(date)) {
      return { type: 'workday', label: `${item.name}调休上班`, holiday: item.name, makeup: true, covered };
    }
    if (item.start <= date && date <= item.end) {
      const statutory = item.statutory.includes(date);
      return { type: statutory ? 'holiday' : 'restday', label: statutory ? item.name : `${item.name}假期`, holiday: item.name, covered };
    }
  }
  const day = weekday(date);
  if (day === 0 || day === 6) return { type: 'restday', label: day === 0 ? '周日' : '周六', covered };
  return { type: 'workday', label: '工作日', covered };
}
