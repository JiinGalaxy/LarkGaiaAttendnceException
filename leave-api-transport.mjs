// Chromium serializes this function into the signed-in WE-Time tab.
export async function leaveApiRequest(command, configuredCompanyCode) {
  const expectedCompany = typeof configuredCompanyCode === 'string' ? configuredCompanyCode.toLowerCase() : '';
  const origin = 'https://feishu30.gaiaworkforce.com';
  const formType = 'PROCESSLEAVEFORM';
  const leaveCode = command?.kind === 'transfer' ? 'A02' : command?.kind === 'annual' ? 'J01' : '';
  const { date, start, end } = command?.row ?? {};
  const { submit, expiresAt } = command ?? {};
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const scalar = value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
  const idValue = value => (Number.isSafeInteger(value) && value > 0) ||
    (typeof value === 'string' && /^[^\s,\u0000-\u001f\u007f-\u009f]+$/.test(value));
  const positive = (value, minimum) => (typeof value === 'number' || (typeof value === 'string' && value.trim())) &&
    Number.isFinite(Number(value)) && Number(value) >= minimum;
  let submissionAttempted = false;
  const fail = (error, message, extra) => ({ ok: false, error, message, submissionAttempted, ...extra });
  const unavailable = message => fail('API_UNAVAILABLE', message, { useOfficialPage: true });
  const invalid = message => fail('VALIDATION', message);
  const originalHash = location.hash;

  function validTime(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return false;
    const day = value.slice(0, 10);
    const parsed = new Date(day + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
  }

  if (location.origin !== origin || location.pathname !== '/') {
    return fail('INVALID', '请在原 WE-Time 标签页操作。');
  }
  if (/^#\/(?:login|oauth|sso)(?:[/?#]|$)/i.test(originalHash)) {
    return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新登录。');
  }
  if (/^#\/(?:request-leave|request-leave-batch|request-exception)(?:[/?#]|$)/.test(originalHash)) {
    return fail('DRAFT_OPEN', 'WE-Time 已打开申请草稿，请关闭草稿后再操作。');
  }
  if (!/^#\/[^/?#]+/.test(originalHash) || command?.operation !== 'apply' || !leaveCode ||
      typeof submit !== 'boolean' || !Number.isSafeInteger(expiresAt) ||
      typeof date !== 'string' || !validTime(date + ' 00:00') || !validTime(start) || !validTime(end) || start >= end ||
      (command.description !== undefined && typeof command.description !== 'string')) {
    return fail('INVALID', '请核对假别、起止时间和请假说明。');
  }
  const description = command.description?.replace(/\r\n?/g, '\n').trim() || '因为个人原因请假';
  if (description.length > 200) return fail('INVALID', '请假说明不能超过 200 字。');
  if (Date.now() >= expiresAt) return fail('EXPIRED', '请假核对超时，未提交。');

  function findClient() {
    const queue = window.webpackJsonp;
    if (!Array.isArray(queue) || queue.push === Array.prototype.push || typeof queue.push !== 'function') return null;
    let client;
    let runtime;
    const id = 'attendance-leave/' + crypto.randomUUID();
    // Reuse only modules already loaded by the H5 runtime, including its configured Ajax interceptor.
    const entry = [[], { [id]: (_module, _exports, require) => {
      runtime = require;
      const cached = name => require.c?.[name]?.exports?.default;
      client = {
        ajax: cached('./node_modules/@gaiaworks/walle/src/js/ajax.js'),
        config: cached('./src/global.js'),
      };
    } }, [[id]]];
    try {
      queue.push(entry);
    } finally {
      const appEntry = './src/app.jsx';
      if (runtime?.s === id && runtime.c?.[appEntry]) runtime.s = appEntry;
      if (runtime?.m) delete runtime.m[id];
      if (runtime?.c) delete runtime.c[id];
      if (queue.at(-1) === entry) queue.pop();
    }
    const { ajax, config } = client ?? {};
    if (typeof ajax?.get !== 'function' || typeof ajax?.post !== 'function' || typeof ajax?.preprocess !== 'function' ||
        !Function.prototype.toString.call(ajax.preprocess).includes('/api/mobileCloud/api/') ||
        !expectedCompany || String(config?.companyCode ?? '').toLowerCase() !== expectedCompany || !object(config.cloudConfig?.verEight) ||
        !object(config.formConfigParams)) return null;
    return client;
  }

  let client;
  try {
    client = findClient();
    if (!client) return unavailable('无法识别当前 WE-Time 会话的请假接口。');
    const { ajax, config } = client;
    const { preprocess, get, post } = ajax;
    const personId = config.userInfo?.PersonID;
    if (!idValue(personId)) return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新登录。');
    const settings = config.cloudConfig;
    const formConfig = config.formConfigParams;

    function stopped() {
      if (Date.now() >= expiresAt) return fail('EXPIRED', '请假核对超时，未提交。');
      if (!idValue(config.userInfo?.PersonID) || config.userInfo.PersonID !== personId) {
        return fail('LOGIN_REQUIRED', 'WE-Time 登录账号已变化，请重新核对。');
      }
      if (location.origin !== origin || location.pathname !== '/' || location.hash !== originalHash ||
          preprocess !== ajax.preprocess || get !== ajax.get || post !== ajax.post || settings !== config.cloudConfig ||
          formConfig !== config.formConfigParams || String(config.companyCode).toLowerCase() !== expectedCompany) {
        return fail('PRECHECK_CHANGED', 'WE-Time 页面或配置已变化，请刷新后重试。');
      }
    }

    const initialStop = stopped();
    if (initialStop) return initialStop;
    const workflows = settings.verEight.workflowForm;
    const matchesWorkflow = Array.isArray(workflows) ? workflows.filter(item => item?.FormType === formType) : [];
    if (matchesWorkflow.length > 1 || (matchesWorkflow.length === 1 && typeof matchesWorkflow[0].IsUseNewWorkflow !== 'boolean') ||
        formConfig.LeaveAuditsVisible === '1') return unavailable('当前请假需要在 WE-Time 核对审批流程。');
    const isNewWorkflow = matchesWorkflow[0]?.IsUseNewWorkflow ?? false;
    const flags = Object.fromEntries(['isUsedAccrual', 'isUseNewCalculate']
      .filter(key => scalar(settings.verSeven?.[key])).map(key => [key, settings.verSeven[key]]));
    const read = (route, params) => ajax.get(route, params, { noError: true });
    const [types, workflow] = await Promise.all([
      read('/Leave/GetEmployeeCanApplyLeaveTypeList', { isNeedShowLeaveDescription: true, agentPersonId: personId, ...flags }),
      read('/Approve/GetFormParameters', { formType }),
    ]);
    const settingsStop = stopped();
    if (settingsStop) return settingsStop;
    const matchesType = Array.isArray(types) ? types.filter(item => item?.LeaveCode === leaveCode) : [];
    if (Array.isArray(types) && !matchesType.length) return invalid('WE-Time 当前未提供所选假别。');
    const [type] = matchesType;
    if (matchesType.length !== 1 || !idValue(type?.LeaveId) || typeof type.LeaveType !== 'string' || !type.LeaveType.trim() ||
        type.FlexibleTimeAvailable !== 'Y' || type.LeaveModeUnit !== '1' ||
        !['0', '1', '2'].includes(String(workflow?.WorkflowType))) {
      return unavailable('当前假别或审批流程需要在 WE-Time 页面核对。');
    }
    if (type.TechnicalDates === 'Y') return invalid('WE-Time 要求填写证明日期。');

    const [startDate, startTime] = start.split(' ');
    const [endDate, endTime] = end.split(' ');
    const timeFields = {
      LeaveId: type.LeaveId, LeaveMode: '3', StartDate: startDate, EndDate: endDate, StartTime: startTime, EndTime: endTime,
      IsFixedPeriod: '0', LeaveUnit: type.LeaveModeUnit, CertDate: '',
      RepeatType: !isNewWorkflow && scalar(type.RepeatType) ? type.RepeatType : '', RepeatEndDate: '',
    };
    const [reasons, quote] = await Promise.all([
      read('/Leave/GetEmployeeLeaveReasonList', { agentPersonId: personId, leaveCode: type.LeaveId }),
      read('/Leave/GetEmployeeLeaveTimeNew', { ...timeFields, FixedDurationCount: 1, agentPersonId: personId, ...flags }),
    ]);
    const quoteStop = stopped();
    if (quoteStop) return quoteStop;
    const others = Array.isArray(reasons) ? reasons.filter(item => typeof item?.Reason === 'string' &&
      /^(?:其他|其它|Other)(?:\s*(?:其他|其它|Other))?$/i.test(item.Reason.trim())) : [];
    const [reason] = others;
    if (others.length !== 1 || !idValue(reason?.ReasonId)) return unavailable('无法从 WE-Time 核对唯一的请假原因「其他」。');
    if (!object(quote) || !positive(quote.hour, 0) || !positive(quote.hours, 0)) return unavailable('无法解读 WE-Time 的计假结果。');
    // In hourly flexible mode the H5 form keeps the selected times even when the quote omits them.
    const quotedFields = [[quote.startDate, startDate], [quote.endDate, endDate],
      [quote.startTime, startTime], [quote.endTime, endTime]];
    if (quotedFields.some(([value, selected]) => value != null && value !== selected &&
        !(selected.length === 5 && value === selected + ':00'))) {
      return invalid('WE-Time 的试算时段与所选时段不一致，请重新核对。');
    }
    if (Number(quote.hour) <= 0) return invalid('WE-Time 试算的请假时长为零。');
    if (type.IsNeedAttchment === 'Y') {
      if (!positive(type.OVERDRAWN, 0)) return unavailable('无法通过接口核对 WE-Time 的附件要求。');
      if (Number(quote.hours) > Number(type.OVERDRAWN)) return invalid('WE-Time 要求上传证明附件。');
    }
    if (!submit) return { ok: true, prepared: true,
      summary: { date, start, end, leaveCode, reason: reason.Reason, description, hour: quote.hour, hours: quote.hours } };

    const finalStop = stopped();
    if (finalStop) return finalStop;
    submissionAttempted = true;
    await ajax.post('/Leave/SubmitEmployeeLeaveFormRequestNew', {
      ...timeFields, LeaveType: type.LeaveType, TotalHour: quote.hour, TotalHours: quote.hours,
      LeaveCode: leaveCode, ReasonId: reason.ReasonId, Reason: reason.Reason, Remark: description,
      AttachmentList: [], IsNewAttachment: true, CalendarType: scalar(type.CalendarType) ? type.CalendarType : '',
      Dept_id: '', gpsPunchType: '', FixedCount: 0, IsUseNewWorkflow: isNewWorkflow, auditsId: '',
      agentPersonId: personId, WorkflowType: workflow.WorkflowType, LeaveName: type.LeaveType, ...flags,
    }, { noError: true });
    // The official default path accepts the native client's resolved business response without a form number.
    return { ok: true, submitted: true, submissionAttempted: true };
  } catch (failure) {
    if (!client) return unavailable('无法访问已登录 WE-Time 的请假接口。');
    const code = failure?.res?.errorCode;
    const officialCode = typeof code === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(code) ? { officialCode: code } : {};
    if (code === 'hrone_40003' || failure?.xhr?.status === 401) {
      return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新登录。', officialCode);
    }
    if (failure?.res?.result === false) {
      return fail('VALIDATION', 'WE-Time 未通过请假校验，请核对请假时段和可用额度。', {
        ...officialCode, ...(submissionAttempted ? { submissionRejected: true } : {}),
      });
    }
    return submissionAttempted
      ? fail('UNCONFIRMED', '未收到 WE-Time 请假回执，请先核对「我的表单」。')
      : fail('READ_FAILED', '未能读取 WE-Time 请假配置或试算结果。');
  }
}
