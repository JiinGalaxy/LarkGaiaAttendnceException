// Runs inside the signed-in WE-Time tab (MAIN world) through chrome.scripting.executeScript.
// It must stay self-contained: no imports, no closures over module scope.
// It only performs read requests through WE-Time's own ajax client, so cookies, session
// headers and tenant routing stay exactly as the official H5 page sends them.
export async function weTimeBridge(command, configuredCompanyCode) {
  const ORIGIN = 'https://feishu30.gaiaworkforce.com';
  const LOGIN_ERROR_CODE = 'hrone_40003';
  const params = command && typeof command === 'object' ? command : {};
  const { op } = params;
  const expiresAt = Number.isSafeInteger(params.expiresAt) ? params.expiresAt : Date.now() + 20000;
  const expected = typeof configuredCompanyCode === 'string' ? configuredCompanyCode.toLowerCase() : '';
  const fail = (error, message, extra = {}) => ({ ok: false, error, message, ...extra });
  const scalar = value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
  const pick = (record, fields) => Object.fromEntries(fields.filter(field => scalar(record?.[field])).map(field => [field, record[field]]));
  const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const route = location.hash.split('?')[0];

  if (location.origin !== ORIGIN) return fail('WRONG_PAGE', '当前标签页不是 WE-Time。');
  if (/^#\/(?:login|oauth|sso)(?:[/?#]|$)/i.test(location.hash)) return fail('LOGIN_REQUIRED', 'WE-Time 需要重新登录。');

  function findClient() {
    const queue = window.webpackJsonp;
    const facts = { hasQueue: Array.isArray(queue), patched: Array.isArray(queue) && queue.push !== Array.prototype.push };
    if (!facts.hasQueue || !facts.patched) return { facts };
    let client;
    let runtime;
    const key = 'aeoms-bridge/' + crypto.randomUUID();
    const entry = [[], { [key]: (_module, _exports, require) => {
      runtime = require;
      const cached = name => require.c?.[name]?.exports?.default;
      client = {
        ajax: cached('./node_modules/@gaiaworks/walle/src/js/ajax.js'),
        config: cached('./src/global.js'),
      };
    } }, [[key]]];
    try {
      queue.push(entry);
    } finally {
      const appEntry = './src/app.jsx';
      if (runtime?.s === key && runtime.c?.[appEntry]) runtime.s = appEntry;
      if (runtime?.m) delete runtime.m[key];
      if (runtime?.c) delete runtime.c[key];
      if (queue.at(-1) === entry) queue.pop();
    }
    facts.ajax = typeof client?.ajax?.get === 'function' && typeof client?.ajax?.post === 'function';
    facts.config = Boolean(client?.config && typeof client.config === 'object');
    return { facts, client: facts.ajax && facts.config ? client : null };
  }

  const { facts, client } = findClient();
  if (!client) {
    return fail('CLIENT_UNAVAILABLE', 'WE-Time 页面尚未加载完成，或页面结构已变化。请刷新 WE-Time 后重试。', { facts: { ...facts, route } });
  }
  const { ajax, config } = client;
  const companyCode = String(config.companyCode ?? '');
  const personId = config.userInfo?.PersonID;
  const sessionId = typeof config.sessionId === 'string' ? config.sessionId : '';
  const cloud = config.cloudConfig ?? {};
  const flags = {
    isUsedAccrual: Boolean(cloud.verSeven?.isUsedAccrual),
    isUseNewCalculate: Boolean(cloud.verSeven?.isUseNewCalculate),
  };
  if (expected && companyCode.toLowerCase() !== expected) {
    return fail('TENANT_MISMATCH', `WE-Time 当前企业是「${companyCode || '未知'}」，与设置中的「${configuredCompanyCode}」不一致。`);
  }

  const timeLeft = () => expiresAt - Date.now();
  async function call(method, path, query) {
    if (timeLeft() <= 0) throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' });
    let timer;
    try {
      return await Promise.race([
        ajax[method](path, query, { noError: true }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), timeLeft()); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  const isAuthFailure = error => error?.res?.errorCode === LOGIN_ERROR_CODE || error?.xhr?.status === 401;
  // Only the session check may conclude that the login expired. A 401 from one data endpoint after a
  // successful session check means that endpoint is not available to this account.
  function explain(error, label, { sessionCheck = false } = {}) {
    if (error?.code === 'TIMEOUT') return fail('TIMEOUT', `${label}超时。`);
    if (sessionCheck && isAuthFailure(error)) return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新通过飞书登录。');
    const detail = typeof error?.res?.errorMsg === 'string' ? error.res.errorMsg.slice(0, 120) : '';
    const code = typeof error?.res?.errorCode === 'string' ? error.res.errorCode.slice(0, 40) : '';
    const status = error?.xhr?.status;
    const reason = [detail, code && `错误码 ${code}`, status && `HTTP ${status}`].filter(Boolean).join('，');
    return fail(isAuthFailure(error) ? 'API_DENIED' : 'API_ERROR', `${label}失败${reason ? '（' + reason + '）' : ''}。`, { status: status ?? null });
  }

  const TIME_FIELDS = ['CALENDARDATE', 'TimeFrom', 'TimeTo', 'TimeSecondFrom', 'TimeSecondTo', 'FromType', 'ToType',
    'FromSecondType', 'ToSecondType', 'FourCardType', 'ClassName', 'ShiftName', 'TimeClassName', 'BeginTime', 'EndTime'];

  try {
    switch (op) {
      case 'probe': {
        // A real request validates the Feishu-backed session; page state alone can be stale.
        let forms;
        try {
          forms = await call('get', '/v5/History/GetUsingAuthorizedForms', {});
        } catch (error) { return explain(error, '核对 WE-Time 登录', { sessionCheck: true }); }
        if (!Array.isArray(forms)) return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新通过飞书登录。');
        const user = config.userInfo ?? {};
        return {
          ok: true,
          data: {
            route, companyCode, flags,
            name: typeof config.trueName === 'string' ? config.trueName : typeof user.TrueName === 'string' ? user.TrueName : '',
            employeeId: scalar(config.empId) ? String(config.empId) : scalar(user.EmpID) ? String(user.EmpID) : '',
            attendanceCycle: scalar(cloud.verEight?.attendanceCycle) ? String(cloud.verEight.attendanceCycle) : '1',
            checkInSummary: Array.isArray(cloud.checkInSummary) ? cloud.checkInSummary.filter(item => typeof item === 'string').slice(0, 50) : [],
            facts: { ...facts, hasSession: Boolean(sessionId), hasPerson: personId != null && personId !== '' },
          },
        };
      }
      case 'periods': {
        let result;
        try {
          result = await call('post', '/Exception/GetAttendancePeriodNew', { ...flags, periodTotal: cloud.verNine?.exceptionPeriod, agentPersonId: personId });
        } catch (error) { return explain(error, '读取考勤周期'); }
        if (!Array.isArray(result)) return fail('BAD_RESPONSE', 'WE-Time 返回的考勤周期格式无法识别。');
        return { ok: true, data: {
          selected: scalar(cloud.verEight?.attendanceCycle) ? String(cloud.verEight.attendanceCycle) : '1',
          periods: result.map(item => pick(item, ['periodNumber', 'startDate', 'endDate', 'periodName'])),
        } };
      }
      case 'punch-summary': {
        const { beginDate, endDate } = params;
        if (!isDate(beginDate) || !isDate(endDate) || beginDate > endDate) return fail('BAD_REQUEST', '日期范围无效。');
        let result;
        try {
          result = await call('post', '/Exception/GetEmployeePunchTimeInfoNew', { beginDate, endDate, ...flags });
        } catch (error) { return explain(error, '读取每日打卡汇总'); }
        if (!Array.isArray(result)) return fail('BAD_RESPONSE', 'WE-Time 返回的打卡汇总格式无法识别。');
        return { ok: true, data: result.slice(0, 400).map(row => pick(row, TIME_FIELDS)) };
      }
      case 'punch-days': {
        const dates = Array.isArray(params.dates) ? [...new Set(params.dates)].filter(isDate).slice(0, 62) : [];
        if (!dates.length) return fail('BAD_REQUEST', '没有要读取的日期。');
        const days = {};
        const errors = {};
        let index = 0;
        const worker = async () => {
          while (index < dates.length && timeLeft() > 0) {
            const date = dates[index++];
            try {
              const result = await call('get', '/Card/GetPunchCardUserInfo', { punchDate: date });
              const list = Array.isArray(result?.pushCardList) ? result.pushCardList : [];
              days[date] = list.slice(0, 50).map(item => pick(item, ['punchDateTime', 'punchType', 'machineName', 'punchAddress']));
            } catch (error) {
              errors[date] = explain(error, `读取 ${date} 打卡记录`).message;
            }
          }
        };
        try {
          await Promise.all([worker(), worker(), worker()]);
        } catch (error) { return explain(error, '读取打卡记录'); }
        return { ok: true, data: { days, errors, unread: dates.filter(date => !(date in days) && !(date in errors)) } };
      }
      case 'statistics': {
        const { beginDate, endDate, period } = params;
        if (!isDate(beginDate) || !isDate(endDate)) return fail('BAD_REQUEST', '日期范围无效。');
        const oldFlow = !flags.isUsedAccrual && !flags.isUseNewCalculate;
        let result;
        try {
          result = oldFlow
            ? await call('post', '/Exception/GetAttendanceMainProduceNew', { beginDate, endDate })
            : await call('get', '/Exception/GetEmployeeAttendanceDetail', { beginDate, endDate, ...flags, period: /^\d{1,3}$/.test(String(period)) ? period : 1 });
        } catch (error) { return explain(error, '读取官方考勤统计'); }
        if (!Array.isArray(result)) return fail('BAD_RESPONSE', 'WE-Time 返回的考勤统计格式无法识别。');
        const items = [];
        for (const group of result.slice(0, 100)) {
          const branch = Array.isArray(group?.attendanceBranch) ? group.attendanceBranch : null;
          if (oldFlow && branch) {
            for (const item of branch.slice(0, 100)) items.push({ group: String(group.attendanceClass ?? ''), ...pick(item, ['attendanceName', 'attendanceCount', 'attendanceUnit']) });
          } else items.push({ group: '', ...pick(group, ['attendanceName', 'attendanceCount', 'attendanceUnit']) });
        }
        return { ok: true, data: items.filter(item => item.attendanceName) };
      }
      default:
        return fail('BAD_REQUEST', '未知操作。');
    }
  } catch (error) {
    return explain(error, '读取 WE-Time');
  }
}
