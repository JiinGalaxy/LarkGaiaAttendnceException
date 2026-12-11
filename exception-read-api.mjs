function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function clock(value) {
  if (typeof value !== 'string') return undefined;
  const match = value.match(/(?:^|[^\d])([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)/);
  return match ? match[1].padStart(2, '0') + ':' + match[2] : undefined;
}

function exactInteger(value) {
  if (typeof value === 'string' && /^-?\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) ? value : undefined;
}

function officialException(row, type, period, id) {
  const date = typeof row?.ExceptionDate === 'string' ? row.ExceptionDate.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0] : undefined;
  if (!validDate(date) || date < period.start || date > period.end) return null;
  const expected = clock(row.PlanPunchTime);
  const actual = clock(row.ActualPunchTime);
  const record = { id, date, type, expected, actual };
  // Keep the page reader's interval interpretation so matching and leave planning use the same clocks.
  if (expected && actual && /^(?:early\s+leave|early\s+departure)\b/i.test(type) && actual < expected) {
    record.start = date + ' ' + actual;
    record.end = date + ' ' + expected;
  }
  if (expected && actual && /^(?:late|tardy)\b/i.test(type) && expected < actual) {
    record.start = date + ' ' + expected;
    record.end = date + ' ' + actual;
  }
  return record;
}

export async function readExceptionsApi(request, { deadline = Infinity } = {}) {
  const incomplete = message => ({ error: 'INCOMPLETE', message });
  const timeout = incomplete('读取 WE-Time 考勤异常超时。');

  async function read(command) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return timeout;
    let timer;
    try {
      const pending = request(command);
      const response = Number.isFinite(remaining) ? await Promise.race([
        pending, new Promise(resolve => { timer = setTimeout(() => resolve(timeout), remaining); }),
      ]) : await pending;
      if (Date.now() >= deadline) return timeout;
      return response?.ok === true ? response : {
        error: typeof response?.error === 'string' ? response.error : 'API_UNAVAILABLE',
        message: typeof response?.message === 'string' ? response.message : '无法读取 WE-Time 考勤异常接口。',
      };
    } catch {
      return { error: 'API_UNAVAILABLE', message: '无法读取 WE-Time 考勤异常接口。' };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  const catalog = await read({ op: 'exception-periods' });
  if (catalog.error) return catalog;
  const current = exactInteger(catalog.data?.selectedPeriod);
  const choices = current !== undefined && Array.isArray(catalog.data?.periods)
    ? catalog.data.periods.filter(item => exactInteger(item?.periodNumber) === current) : [];
  const [selected] = choices;
  if (choices.length !== 1 || !validDate(selected.startDate) || !validDate(selected.endDate) ||
      selected.startDate > selected.endDate) return incomplete('无法从 WE-Time 接口核对选定的考勤周期。');

  const period = { start: selected.startDate, end: selected.endDate };
  const details = await read({ op: 'exception-details', period: current, startDate: period.start, endDate: period.end });
  if (details.error) return details;
  if (!Array.isArray(details.data)) return incomplete('无法识别 WE-Time 考勤异常明细。');

  const exceptions = [];
  for (const [categoryIndex, group] of details.data.entries()) {
    const type = typeof group?.ExceptionName === 'string' ? group.ExceptionName.replace(/\s+/g, ' ').trim() : '';
    const count = exactInteger(group?.num);
    if (!type || !Array.isArray(group?.data) || group.data.length !== count) {
      return incomplete('考勤异常明细与 WE-Time 分类计数不一致。');
    }
    for (const [rowIndex, row] of group.data.entries()) {
      const record = officialException(row, type, period, 'exception-' + categoryIndex + '-' + rowIndex);
      if (!record) return incomplete('有考勤异常的日期无法与 WE-Time 周期核对。');
      exceptions.push(record);
    }
  }
  return Date.now() >= deadline ? timeout : { period, exceptions };
}
