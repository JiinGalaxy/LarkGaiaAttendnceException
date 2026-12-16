const announcedHolidays = [
  // 国办发明电〔2024〕12号 https://www.gov.cn/zhengce/zhengceku/202411/content_6986383.htm
  ['2025-01-01', '2025-01-01', '元旦'],
  ['2025-01-28', '2025-02-04', '春节'],
  ['2025-04-04', '2025-04-06', '清明节'],
  ['2025-05-01', '2025-05-05', '劳动节'],
  ['2025-05-31', '2025-06-02', '端午节'],
  ['2025-10-01', '2025-10-08', '国庆节、中秋节'],

  // 国办发明电〔2025〕7号 https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm
  ['2026-01-01', '2026-01-03', '元旦'],
  ['2026-02-15', '2026-02-23', '春节'],
  ['2026-04-04', '2026-04-06', '清明节'],
  ['2026-05-01', '2026-05-05', '劳动节'],
  ['2026-06-19', '2026-06-21', '端午节'],
  ['2026-09-25', '2026-09-27', '中秋节'],
  ['2026-10-01', '2026-10-07', '国庆节'],

  // 国办发明电〔2026〕10号 https://www.gov.cn/zhengce/content/202611/content_7085101.htm
  ['2027-01-01', '2027-01-03', '元旦'],
  ['2027-02-05', '2027-02-13', '春节'],
  ['2027-04-03', '2027-04-05', '清明节'],
  ['2027-05-01', '2027-05-05', '劳动节'],
  ['2027-06-09', '2027-06-09', '端午节'],
  ['2027-09-15', '2027-09-15', '中秋节'],
  ['2027-10-01', '2027-10-07', '国庆节'],
];

const dayMs = 86_400_000;
const dayText = time => new Date(time).toISOString().slice(0, 10);

function parseDay(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(time) && dayText(time) === date ? time : NaN;
}

export function chineseHoliday(date) {
  return announcedHolidays.find(([first, last]) => first <= date && date <= last)?.[2];
}

export function adjacentChineseHolidays(startDate, endDate = startDate) {
  const start = parseDay(startDate);
  const end = parseDay(endDate);
  if (!(start <= end)) return [];
  return [dayText(start - dayMs), dayText(end + dayMs)].flatMap(date => {
    const holiday = chineseHoliday(date);
    return holiday ? [{ date, name: holiday }] : [];
  });
}
