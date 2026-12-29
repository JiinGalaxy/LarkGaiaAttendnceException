// Chromium serializes this function into the signed-in WE-Time tab.
export async function withdrawLeaveApi(command, configuredCompanyCode) {
  const expectedCompany = typeof configuredCompanyCode === 'string' ? configuredCompanyCode.toLowerCase() : '';
  const origin = 'https://feishu30.gaiaworkforce.com';
  const formType = 'PROCESSLEAVEFORM';
  const originalHash = location.hash;
  const { form, submit, expiresAt } = command ?? {};
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const scalar = value => typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value);
  const cleanText = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLowerCase() : '';
  function idKey(value) {
    if (Number.isSafeInteger(value) && value > 0) return String(value);
    return typeof value === 'string' && /^[A-Za-z0-9_.{}=-]{1,200}$/.test(value) && !/^(?:0|null|undefined)$/i.test(value)
      ? value : null;
  }
  function workItemKey(value) {
    if (processId && typeof value === 'string' && value.startsWith(processId + '|') &&
        /^\d{1,10}$/.test(value.slice(processId.length + 1))) return value;
    return idKey(value);
  }
  function timestamp(value) {
    if (typeof value !== 'string') return null;
    const match = value.match(/^(\d{4}-\d{2}-\d{2})[ T]([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
    if (!match) return null;
    const date = new Date(match[1] + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === match[1]
      ? match[1] + ' ' + match[2].padStart(2, '0') + ':' + match[3] : null;
  }

  let submissionAttempted = false;
  const fail = (error, message, extra) => ({ ok: false, error, message, submissionAttempted, ...extra });
  const unavailable = message => fail('API_UNAVAILABLE', message, { useOfficialPage: true });
  const invalid = message => fail('VALIDATION', message);

  if (location.origin !== origin || location.pathname !== '/') return fail('INVALID', '请在原 WE-Time 标签页操作。');
  if (/^#\/(?:login|oauth|sso)(?:[/?#]|$)/i.test(originalHash)) {
    return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新登录。');
  }
  if (/^#\/(?:request-leave|request-sick-leave|request-exception)(?:-batch)?(?:[/?#]|$)/.test(originalHash)) {
    return fail('DRAFT_OPEN', 'WE-Time 已打开申请草稿，请关闭草稿后再操作。');
  }
  const processId = idKey(form?.processId);
  const workItemId = form?.workItemId == null || form.workItemId === '' ? '' : workItemKey(form.workItemId);
  const type = cleanText(form?.type);
  const start = timestamp(form?.start);
  const end = timestamp(form?.end);
  if (command?.operation !== 'withdraw' || !/^#\/[^/?#]+/.test(originalHash) || !processId || workItemId === null ||
      !type || !start || !end || start >= end || typeof submit !== 'boolean' || !Number.isSafeInteger(expiresAt)) {
    return fail('INVALID', '无法核对要撤回的请假单，请刷新后重新选择。');
  }
  if (form.status !== 'ACTIVE') return invalid('仅审核中的请假单可以撤回。');
  if (Date.now() >= expiresAt) return fail('EXPIRED', '撤回核对超时，未提交。');

  function findClient() {
    const queue = window.webpackJsonp;
    if (!Array.isArray(queue) || queue.push === Array.prototype.push || typeof queue.push !== 'function') return null;
    let client;
    let runtime;
    const id = 'attendance-withdraw/' + crypto.randomUUID();
    const entry = [[], { [id]: (_module, _exports, require) => {
      runtime = require;
      const cached = name => require.c?.[name]?.exports?.default;
      client = {
        ajax: cached('./node_modules/@gaiaworks/walle/src/js/ajax.js'),
        config: cached('./src/global.js'),
        utils: cached('./src/assets/utils.js'),
      };
    } }, [[id]]];
    try {
      // Load no site modules. Reuse only the native client's configured session and runtime.
      queue.push(entry);
    } finally {
      const appEntry = './src/app.jsx';
      if (runtime?.s === id && runtime.c?.[appEntry]) runtime.s = appEntry;
      if (runtime?.m) delete runtime.m[id];
      if (runtime?.c) delete runtime.c[id];
      if (queue.at(-1) === entry) queue.pop();
    }
    const { ajax, config } = client ?? {};
    if (typeof ajax?.post !== 'function' || typeof ajax?.preprocess !== 'function' ||
        !Function.prototype.toString.call(ajax.preprocess).includes('/api/mobileCloud/api/') ||
        !expectedCompany || String(config?.companyCode ?? '').toLowerCase() !== expectedCompany || !object(config.cloudConfig?.verEight) ||
        !object(config.formConfigParams)) return null;
    return client;
  }

  function matchingEntry(detail, isNewWorkflow) {
    const groups = detail.List;
    if (!isNewWorkflow && (groups == null || (Array.isArray(groups) && groups.length === 0))) return detail;
    if (!Array.isArray(groups) || groups.length !== 1 || !Array.isArray(groups[0]?.Detail) ||
        groups[0].Detail.length !== 1 || !object(groups[0].Detail[0])) return null;
    return isNewWorkflow ? groups[0].Detail[0] : detail;
  }

  function leaveWorkflow(settings) {
    const workflows = settings.verEight.workflowForm;
    const matches = Array.isArray(workflows) ? workflows.filter(item => item?.FormType === formType) : [];
    if (matches.length === 0) return false;
    return matches.length === 1 && typeof matches[0].IsUseNewWorkflow === 'boolean' ? matches[0].IsUseNewWorkflow : null;
  }

  let client;
  try {
    client = findClient();
    if (!client) return unavailable('无法识别当前 WE-Time 会话的撤回接口。');
    const { ajax, config, utils } = client;
    const { post, preprocess } = ajax;
    const settings = config.cloudConfig;
    const formConfig = config.formConfigParams;
    const personId = idKey(config.userInfo?.PersonID);
    const activePerson = idKey(config.personId);
    if (!personId || (activePerson && activePerson !== personId)) {
      return fail('LOGIN_REQUIRED', '无法核对当前 WE-Time 登录账号，请重新登录。');
    }
    if (formConfig.IsAllowRevoke !== 'N') return invalid('当前 WE-Time 设置不允许撤回请假单。');
    const agentedRevoke = formConfig.IsAllowAgentedRevoke;
    const isNewWorkflow = leaveWorkflow(settings);
    if (isNewWorkflow === null) return unavailable('无法核对当前 WE-Time 的请假工作流。');

    function stopped() {
      if (Date.now() >= expiresAt) return fail('EXPIRED', '撤回核对超时，未提交。');
      if (idKey(config.userInfo?.PersonID) !== personId || idKey(config.personId) !== activePerson) {
        return fail('LOGIN_REQUIRED', 'WE-Time 登录账号已变化，请重新核对。');
      }
      if (location.origin !== origin || location.pathname !== '/' || location.hash !== originalHash ||
          post !== ajax.post || preprocess !== ajax.preprocess || settings !== config.cloudConfig ||
          formConfig !== config.formConfigParams || String(config.companyCode).toLowerCase() !== expectedCompany ||
          formConfig.IsAllowRevoke !== 'N' || agentedRevoke !== formConfig.IsAllowAgentedRevoke ||
          leaveWorkflow(settings) !== isNewWorkflow) {
        return fail('PRECHECK_CHANGED', 'WE-Time 页面或配置已变化，请刷新后重试。');
      }
    }

    const initialStop = stopped();
    if (initialStop) return initialStop;
    const flags = Object.fromEntries(['isUsedAccrual', 'isUseNewCalculate']
      .filter(key => scalar(settings.verSeven?.[key])).map(key => [key, settings.verSeven[key]]));
    const response = await ajax.post('/v5.2/History/GetMyFormDetailInfo', {
      RequestSource: 0, isNewCancelForm: true, IsUseNewWorkflow: isNewWorkflow, isOpenGetClassName: true,
      IsSplitOTAccrual: true, IsInvokeWorkflow: isNewWorkflow, formType, processId, workItemId, ...flags,
    }, { noError: true });
    const detailStop = stopped();
    if (detailStop) return detailStop;
    const detail = response?.formDetail;
    if (response?.formType !== formType || !object(detail) || idKey(detail.ProcessId) !== processId ||
        (workItemId && workItemKey(detail.WorkItemId) !== workItemId) || detail.ApproveState !== 'ACTIVE') {
      return invalid('WE-Time 的请假单编号或状态已变化，请刷新后重新核对。');
    }
    if (idKey(detail.CreatePersonId) !== personId || [detail.EmpPersonId, detail.PersonId]
      .some(value => value != null && value !== '' && idKey(value) !== personId)) {
      return invalid('无法确认这张请假单属于当前 WE-Time 账号。');
    }
    const entry = matchingEntry(detail, isNewWorkflow);
    if (!entry || (entry.ApproveState != null && entry.ApproveState !== 'ACTIVE')) {
      return invalid('无法确认这张单据仅包含所选审核中请假。');
    }
    const resolvedName = isNewWorkflow && idKey(entry.LeaveId) && typeof utils?.getLeaveName === 'function'
      ? utils.getLeaveName(entry.LeaveId) : undefined;
    const officialType = cleanText(resolvedName) || cleanText(entry.LeaveName) || cleanText(entry.LeaveType);
    if (officialType !== type || timestamp(entry.StartDate + ' ' + entry.StartTime) !== start ||
        timestamp(entry.EndDate + ' ' + entry.EndTime) !== end) {
      return invalid('WE-Time 的请假假别或起止时间不一致，请刷新后重新核对。');
    }
    if (!submit) return { ok: true, prepared: true, submissionAttempted: false };

    const finalStop = stopped();
    if (finalStop) return finalStop;
    submissionAttempted = true;
    await ajax.post('/History/CancelMyFormRequest', {
      FormType: formType, PriId: detail.ProcessId, IsExceptionForm: false, IsUseNewWorkflow: isNewWorkflow,
    }, { noError: true });
    return { ok: true, submitted: true, submissionAttempted: true };
  } catch (failure) {
    if (!client) return unavailable('无法访问已登录 WE-Time 的撤回接口。');
    const code = failure?.res?.errorCode;
    const officialCode = typeof code === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(code) ? { officialCode: code } : {};
    if (code === 'hrone_40003' || failure?.xhr?.status === 401) {
      return fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新登录。', officialCode);
    }
    if (failure?.res?.result === false) {
      return fail('VALIDATION', 'WE-Time 拒绝撤回这张请假单，请刷新核对单据状态。', {
        ...officialCode, ...(submissionAttempted ? { submissionRejected: true } : {}),
      });
    }
    return submissionAttempted
      ? fail('UNCONFIRMED', '未收到 WE-Time 撤回回执，请先核对「我的表单」。')
      : fail('READ_FAILED', '未能读取 WE-Time 请假单的最新详情。');
  }
}
