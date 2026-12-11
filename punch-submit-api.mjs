// Chromium serializes this function into the signed-in WE-Time tab.
export async function punchSubmitApi(command, configuredCompanyCode) {
  const expectedCompany = typeof configuredCompanyCode === 'string' ? configuredCompanyCode.toLowerCase() : '';
  const origin = 'https://feishu30.gaiaworkforce.com';
  const formType = 'ExceptionHandlingprocess';
  const { date, time, description: requestedDescription, submit, expiresAt } = command ?? {};
  const idValue = value => (Number.isSafeInteger(value) && value > 0) ||
    (typeof value === 'string' && value.length <= 200 && /^[^\s,\u0000-\u001f\u007f-\u009f]+$/.test(value) &&
      !/^(?:null|undefined)$/i.test(value));
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const originalHash = location.hash;
  let submissionAttempted = false;
  const fail = (error, message, fields) => ({ ok: false, error, message, submissionAttempted, ...fields });
  const unavailable = message => fail('API_UNAVAILABLE', message, { useOfficialPage: true });
  const timedOut = () => fail('EXPIRED', '补卡核对超时，未提交。');

  if (location.origin !== origin || location.pathname !== '/') return fail('INVALID', '请在原 WE-Time 标签页操作。');
  if (/^#\/(?:login|oauth|sso)(?:[/?#]|$)/i.test(originalHash)) {
    return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新登录。');
  }
  if (/^#\/(?:request-exception(?:-batch)?|request-(?:sick-)?leave(?:-batch)?)(?:[/?#]|$)/.test(originalHash)) {
    return fail('DRAFT_OPEN', 'WE-Time 已打开申请草稿，请关闭草稿后再操作。');
  }
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date + 'T00:00:00Z');
  if (!/^#\/[^/?#]+/.test(originalHash) || !day || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date ||
      (time !== '09:00' && time !== '18:00') || typeof submit !== 'boolean' || !Number.isSafeInteger(expiresAt) ||
      (requestedDescription !== undefined && typeof requestedDescription !== 'string')) {
    return fail('INVALID', '请核对补卡日期、时间和详细说明。');
  }
  const description = requestedDescription?.replace(/\r\n?/g, '\n').trim() || '漏打卡补卡';
  if (description.length > 200) return fail('INVALID', '补卡说明不能超过 200 字。');
  if (Date.now() >= expiresAt) return timedOut();

  function findClient() {
    const queue = window.webpackJsonp;
    if (!Array.isArray(queue) || queue.push === Array.prototype.push || typeof queue.push !== 'function') return null;
    let client;
    let runtime;
    const key = 'attendance-punch/' + crypto.randomUUID();
    // Use only the vendor modules the current H5 page has already loaded.
    const entry = [[], { [key]: (_module, _exports, require) => {
      runtime = require;
      const cached = name => require.c?.[name]?.exports?.default;
      client = {
        ajax: cached('./node_modules/@gaiaworks/walle/src/js/ajax.js'),
        config: cached('./src/global.js'),
        i18n: cached('./node_modules/@gaiaworks/walle/src/js/i18n.js'),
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
    const { ajax, config, i18n } = client ?? {};
    if (typeof ajax?.get !== 'function' || typeof ajax?.post !== 'function' || typeof ajax?.preprocess !== 'function' ||
        !Function.prototype.toString.call(ajax.preprocess).includes('/api/mobileCloud/api/') ||
        !expectedCompany || String(config?.companyCode ?? '').toLowerCase() !== expectedCompany || !object(config.cloudConfig?.verEight) ||
        !object(config.formConfigParams) || typeof i18n?.t !== 'function') return null;
    return client;
  }

  function workflowSetting(settings) {
    const workflows = settings.verEight?.workflowForm;
    const matches = Array.isArray(workflows) ? workflows.filter(item => item?.FormType === formType) : [];
    if (matches.length === 0) return false;
    return matches.length === 1 && typeof matches[0].IsUseNewWorkflow === 'boolean' ? matches[0].IsUseNewWorkflow : null;
  }

  let client;
  try {
    client = findClient();
    if (!client) return unavailable('无法识别当前 WE-Time 会话的补卡接口。');
    const { ajax, config, i18n } = client;
    const { get, post, preprocess } = ajax;
    const { cloudConfig, formConfigParams } = config;
    const personId = config.userInfo?.PersonID;
    const activePerson = config.personId;
    if (!idValue(personId) || (idValue(activePerson) && String(activePerson) !== String(personId))) {
      return fail('LOGIN_REQUIRED', '无法核对当前 WE-Time 登录账号，请重新登录。');
    }
    const auditsVisible = String(formConfigParams.ExceptionAuditsVisible);
    const isNewWorkflow = workflowSetting(cloudConfig);

    function stopped() {
      if (Date.now() >= expiresAt) return timedOut();
      if (config.userInfo?.PersonID !== personId || config.personId !== activePerson) {
        return fail('LOGIN_REQUIRED', 'WE-Time 登录账号已变化，请重新核对。');
      }
      if (location.origin !== origin || location.pathname !== '/' || location.hash !== originalHash ||
          get !== ajax.get || post !== ajax.post || preprocess !== ajax.preprocess || cloudConfig !== config.cloudConfig ||
          formConfigParams !== config.formConfigParams || String(config.companyCode).toLowerCase() !== expectedCompany ||
          String(formConfigParams.ExceptionAuditsVisible) !== auditsVisible || workflowSetting(cloudConfig) !== isNewWorkflow) {
        return fail('PRECHECK_CHANGED', 'WE-Time 页面或配置已变化，请刷新后重试。');
      }
    }

    const initialStop = stopped();
    if (initialStop) return initialStop;
    if (isNewWorkflow === null || auditsVisible === '1') {
      return unavailable('当前补卡需要在 WE-Time 核对审批流程。');
    }

    const exceptionCode = time === '09:00' ? '30' : '31';
    const exceptionName = i18n.t('bsh.form.exceptionDate.' + exceptionCode);
    if (typeof exceptionName !== 'string' || !exceptionName.trim()) return unavailable('无法核对 WE-Time 的补卡类型。');
    const [reasons, step] = await Promise.all([
      ajax.get('/Exception/GetEmployeeExceptionReasonList', { agentPersonId: personId }, { noError: true }),
      ajax.post('/Other/GetTimeConfig', { ConfigID: 'DDF71EA2-DF97-4BBB-92B1-94DC46C23DAB' }, { noError: true }),
    ]);
    const setupStop = stopped();
    if (setupStop) return setupStop;
    const others = Array.isArray(reasons) ? reasons.filter(item => typeof item?.Reason === 'string' &&
      /^(?:其他|其它|Other)(?:\s*(?:其他|其它|Other))?$/i.test(item.Reason.trim())) : [];
    const [reason] = others;
    if (others.length !== 1 || !idValue(reason?.Id) || !['Y', 'N'].includes(reason.AllowedToModify)) {
      return unavailable('无法从 WE-Time 核对唯一的申诉原因「其他」。');
    }
    if (reason.AllowedToModify === 'N') return fail('VALIDATION', 'WE-Time 当前申诉原因不允许修改补卡时间。');
    const minuteStep = typeof step === 'number' || (typeof step === 'string' && /^\d+$/.test(step.trim())) ? Number(step) : NaN;
    if (!Number.isSafeInteger(minuteStep) || minuteStep < 1 || minuteStep > 60) {
      return unavailable('无法从 WE-Time 核对补卡时间设置。');
    }
    if (Number(time.slice(-2)) % minuteStep !== 0) return fail('VALIDATION', '所选时间与 WE-Time 的补卡分钟间隔不符。');
    if (!submit) return { ok: true, prepared: true, submissionAttempted, summary: {
      date, time, reason: reason.Reason, description, exceptionCode,
    } };

    submissionAttempted = true;
    // The standalone form copies ModifiedPunchTime to PlanPunchTime when its time picker changes.
    await ajax.post('/Exception/SubmitEmployeeExceptionFormRequst', {
      ExceptionDate: date, ShiftName: '', PlanPunchTime: time, ActualPunchTime: '', ModifiedPunchTime: time,
      ExceptionCode: exceptionCode, ExceptionType: 'M', ExceptionName: exceptionName, ReasonId: reason.Id,
      Remark: description, Dept_id: '', AttachmentList: [], IsUseNewWorkflow: isNewWorkflow,
      IsNewAttachment: true, WorkflowType: '', agentPersonId: personId,
    }, { noError: true });
    return { ok: true, submitted: true, submissionAttempted: true };
  } catch (failure) {
    if (!client) return unavailable('无法访问已登录 WE-Time 的补卡接口。');
    const code = failure?.res?.errorCode;
    const officialCode = typeof code === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(code) ? { officialCode: code } : {};
    if (code === 'hrone_40003' || failure?.xhr?.status === 401) {
      return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新登录。', officialCode);
    }
    if (failure?.res?.result === false) {
      return fail('VALIDATION', 'WE-Time 未通过补卡校验，请核对异常日期和补卡规则。', {
        ...officialCode, ...(submissionAttempted ? { submissionRejected: true } : {}),
      });
    }
    return submissionAttempted
      ? fail('UNCONFIRMED', '未收到 WE-Time 补卡回执，请先核对「我的表单」。')
      : fail('READ_FAILED', '未能读取 WE-Time 的补卡原因或时间设置。');
  }
}
