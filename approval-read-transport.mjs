// Chromium serializes this function into the signed-in WE-Time tab. Only query routes are allowed here.
export async function approvalReadRequest(command, configuredCompanyCode) {
  const expectedCompany = typeof configuredCompanyCode === 'string' ? configuredCompanyCode.toLowerCase() : '';
  const origin = 'https://feishu30.gaiaworkforce.com';
  const leave = 'PROCESSLEAVEFORM';
  const exception = 'ExceptionHandlingprocess';
  const cancellation = 'PROCESSCANCELFORM';
  const excludedType = 'PROCESSFLEXIBLEOFFICEFORM';
  const titleKeys = { [leave]: 'form.leaveApplyForm', [exception]: 'form.exceptionApplyForm', [cancellation]: 'form.cancelApplyForm' };
  const pendingRoute = '/v5.2/Approve/GetDirectorToBeSingnedFormsHeadInfo';
  const historyRoute = '/v5.3/Approve/GetDirectorSignedHistoryFormsHeadInfo';
  const defaultPendingWorkflowTypes = ['CPROCESSBATCHOVERTIMEFORM', 'ClassApplicationForm',
    'CLeaveQuatoApplicationForm', 'CInOutCompanyApplyForm', 'CPROCESSXXRCQSQFORM'];
  const keysByOperation = {
    'approval-types': [],
    'monthly-context': [],
    'monthly-approved': ['formTypes', 'page', 'latestDateTime'],
    'monthly-rejected': ['formTypes', 'page', 'latestDateTime'],
    'monthly-detail': ['formType', 'processId', 'workItemId'],
    'approval-pending': ['formTypes', 'page', 'latestDateTime'],
    'approval-history': ['formTypes', 'page', 'latestDateTime'],
    'approval-rejection-history': ['formTypes', 'page', 'latestDateTime'],
    'approval-detail': ['formType', 'processId', 'workItemId'],
  };
  const unavailable = () => ({ error: 'UNAVAILABLE', message: '暂时无法通过接口读取 WE-Time 待审记录。' });
  const expired = () => ({ error: 'EXPIRED', message: 'WE-Time 待审接口读取超时。' });
  const login = () => ({ error: 'LOGIN_REQUIRED', message: 'WE-Time 登录已失效，请重新登录。' });
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const scalar = value => typeof value === 'boolean' || Number.isFinite(value) || typeof value === 'string' && value.length <= 4096;
  const pick = (value, keys) => Object.fromEntries(keys
    .filter(key => scalar(value?.[key]) || (key === 'ReasonDetail' && value?.[key] === null))
    .map(key => [key, value[key] ?? '']));
  const typeCode = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,150}$/.test(value);
  const identity = value => Number.isSafeInteger(value) ? value > 0 : typeof value === 'string' &&
    /^[^\s,\u0000-\u001f\u007f-\u009f]{1,256}$/.test(value) && !/^(?:null|undefined)$/i.test(value);
  const { op, expiresAt } = command ?? {};
  const fromHash = location.hash;
  const samePage = () => location.origin === origin && location.pathname === '/' && location.hash === fromHash;

  if (!samePage() || !/^#\/[^/?#]+/.test(fromHash)) return unavailable();
  if (/^#\/(?:login|oauth|sso)(?:[/?#]|$)/i.test(fromHash)) return login();
  if (/^#\/(?:request-leave|request-leave-batch|request-exception)(?:[/?#]|$)/i.test(fromHash)) {
    return { error: 'DRAFT_OPEN', message: '请先关闭 WE-Time 申请草稿，再刷新待办。' };
  }
  if (!object(command) || !Object.hasOwn(keysByOperation, op) || !Number.isSafeInteger(expiresAt)) return unavailable();
  const expectedKeys = ['op', 'expiresAt', ...keysByOperation[op]];
  if (Object.keys(command).length !== expectedKeys.length || !expectedKeys.every(key => Object.hasOwn(command, key))) return unavailable();
  if (Date.now() >= expiresAt) return expired();

  function findClient() {
    const queue = window.webpackJsonp;
    if (!Array.isArray(queue) || queue.push === Array.prototype.push || typeof queue.push !== 'function') return null;
    let client;
    let runtime;
    const key = 'attendance-approval-read/' + crypto.randomUUID();
    // Use only already loaded WE-Time modules and release the temporary registration.
    const entry = [[], { [key]: (_module, _exports, require) => {
      runtime = require;
      const cached = name => require.c?.[name]?.exports?.default;
      client = {
        ajax: cached('./node_modules/@gaiaworks/walle/src/js/ajax.js'),
        config: cached('./src/global.js'),
        i18n: cached('./node_modules/@gaiaworks/walle/src/js/i18n.js'),
        utils: cached('./src/assets/utils.js'),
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
    const { ajax, config } = client ?? {};
    if (typeof ajax?.get !== 'function' || typeof ajax?.post !== 'function' || typeof ajax?.preprocess !== 'function' ||
        !Function.prototype.toString.call(ajax.preprocess).includes('/api/mobileCloud/api/') ||
        !expectedCompany || String(config?.companyCode ?? '').toLowerCase() !== expectedCompany || !object(config.cloudConfig?.verEight) ||
        !object(config.formConfigParams)) return null;
    return client;
  }

  const monthly = op === 'monthly-approved' || op === 'monthly-rejected';
  function dateWindow() {
    const today = new Date();
    const localDate = day => [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'),
      String(day.getDate()).padStart(2, '0')].join('-');
    return { startDate: localDate(new Date(today.getFullYear(), today.getMonth() - (monthly ? 0 : 1), 1)),
      endDate: localDate(new Date(today.getFullYear(), today.getMonth() + 1, 0)) };
  }

  function localized(i18n, key, params) {
    const value = i18n?.t?.(key, params);
    return typeof value === 'string' && value.trim() && value !== key && value.length <= 512 ? value : undefined;
  }

  function durationSummary(label, value, suffix = '') {
    if (!label || !/^(?:duration|(?:total )?hours|计假时长|请假时长|时长|时数)$/i.test(label.replace(/\s+/g, ' ').trim()) ||
        !(Number.isFinite(value) || typeof value === 'string' && value.trim() && value.length <= 512)) return;
    return (String(value) + suffix).replace(/\s+/g, ' ').trim();
  }

  const identityFields = ['formType', 'flag', 'ProcessId', 'WorkItemId', 'PriIdInfos', 'FormNumber', 'FormNum', 'ApplyDTM', 'ApproveState'];
  const commonFields = ['EmpName', 'CreateEmpName', 'EmployeeId', 'employeeId', 'Reason', 'ReasonDetail', 'Remark',
    'IsShowReason', 'IsShowReasonDetail', 'subFormCount', 'FormCount', 'StartDate', 'StartTime', 'EndDate', 'EndTime'];
  const leaveFields = ['LeaveName', 'LeaveId', 'LeaveMode', 'LeaveHours', 'LeaveUnit', 'FixedCount', 'RepeatType'];
  const leaveCodeFields = ['LeaveCode', 'LeaveType'];
  const exceptionFields = ['ExceptionName', 'ExceptionDate', 'ModifiedPunchTime'];
  const cancellationFields = ['BeginDate', 'BeginTime', 'Hours', 'leaveUnit', 'LeaveId', 'className'];

  function projectHead(raw, { config, i18n, utils }, workflow) {
    const row = { ...raw?.formDetail, ...raw };
    const type = row.formType;
    const isNew = workflow.some(form => form.FormType === type && form.IsUseNewWorkflow);
    const item = pick(row, identityFields);
    item.newWorkflow = isNew;
    if (monthly) Object.assign(item, pick(row, ['ApproveDTM', 'SignDTM', 'SignedDTM', 'AuditDTM', 'ApproveTime', 'FormTypeName']));
    if (!Object.hasOwn(titleKeys, type)) return item;
    Object.assign(item, pick(row, commonFields));
    const title = localized(i18n, titleKeys[type]);
    if (title) item.localizedTitle = title;
    if (type === leave) {
      Object.assign(item, pick(row, [...leaveFields, ...leaveCodeFields]));
      if (row.List?.length > 1 || row.List?.[0]?.Detail?.length > 1) item.multipleLeaveEntries = true;
      item.halfDayHideTime = !config.cloudConfig.originConfig?.isEnableTimeWhenHalfDayLeave?.configEnable;
      const unit = localized(i18n, 'form.leaveTime.' + row.LeaveUnit);
      if (unit) item.displayHoursUnit = unit;
      if (isNew && Number(row.FixedCount) > 0) {
        const repeatText = localized(i18n, 'repeatHowManyTimes', { ref: Number(row.FixedCount) });
        if (repeatText) item.repeatText = repeatText;
      }
      if (!isNew || !(Number(row.subFormCount) > 1)) {
        const needsRepeat = isNew && Number(row.FixedCount) > 0;
        if (!needsRepeat || item.repeatText) {
          const summary = durationSummary(unit, row.LeaveHours, needsRepeat ? `(${item.repeatText})` : '');
          if (summary) item.displaySummary = summary;
        }
      }
    } else if (type === exception) {
      Object.assign(item, pick(row, exceptionFields));
    } else {
      Object.assign(item, pick(row, cancellationFields));
      const summary = durationSummary(localized(i18n, 'form.cancelNumber'), row.Hours, row.leaveUnit === '1' ? 'H' : 'D');
      if (summary) item.displaySummary = summary;
    }
    const firstGroup = row.List?.[0];
    const firstDetail = firstGroup?.Detail?.[0];
    const entryFields = [...commonFields, ...leaveFields, ...exceptionFields, ...(type === leave ? leaveCodeFields : [])];
    if (object(firstGroup)) item.List = [{ ...pick(firstGroup, ['EmpName']), ...(object(firstDetail)
      ? { Detail: [pick(firstDetail, entryFields)] } : {}) }];
    if (type === leave && isNew && firstDetail?.LeaveId != null) {
      const name = utils?.getLeaveName?.(firstDetail.LeaveId);
      if (typeof name === 'string' && name.trim() && name.length <= 512) item.displayLeaveName = name;
    }
    return item;
  }

  function projectDetail(result, formType, processId, workItemId) {
    const raw = result?.formDetail;
    const agrees = (value, expected) => value == null || value === '' || String(value) === String(expected);
    if (!object(raw) || !agrees(raw.formType, formType) || !agrees(result.formType, formType) ||
        !agrees(raw.ProcessId, processId) || !agrees(result.ProcessId, processId) ||
        !agrees(raw.WorkItemId, workItemId) || !agrees(result.WorkItemId, workItemId)) return;
    const fields = [...identityFields, ...commonFields, ...leaveFields, ...exceptionFields, ...cancellationFields];
    const formDetail = pick(raw, fields);
    if (scalar(result.formType) && !formDetail.formType) formDetail.formType = result.formType;
    const grouped = Array.isArray(raw.List) ? raw.List : [];
    const flat = Array.isArray(raw.data) ? raw.data : [];
    if (grouped.length > 100 || grouped.reduce((total, group) => total +
      (Array.isArray(group?.Detail) ? group.Detail.length : 0), flat.length) > 500) return;
    if (Array.isArray(raw.data)) {
      formDetail.data = flat.map(row => pick(row, fields));
    }
    if (Array.isArray(raw.List)) {
      formDetail.List = grouped.map(group => ({ ...pick(group, ['EmpName']),
        ...(Array.isArray(group?.Detail) ? { Detail: group.Detail.map(row => pick(row, fields)) } : {}) }));
    }
    return { formDetail };
  }

  try {
    const client = findClient();
    if (!client) return unavailable();
    const { ajax, config } = client;
    const personId = config.userInfo?.PersonID;
    if (!identity(personId)) return login();
    if (Date.now() >= expiresAt) return expired();
    if (op === 'monthly-context') return { ok: true, approver: String(personId) };
    const flags = pick(config.cloudConfig.verSeven, ['isUsedAccrual', 'isUseNewCalculate']);
    const workflow = Array.isArray(config.cloudConfig.verEight.workflowForm) ? config.cloudConfig.verEight.workflowForm
      .filter(item => typeCode(item?.FormType)).map(item => ({ FormType: item.FormType, IsUseNewWorkflow: Boolean(item.IsUseNewWorkflow) })) : [];
    const read = (method, route, params) => ajax[method](route, params, { noError: true });
    let data;
    if (op === 'approval-types') {
      const result = await read('get', '/v5/History/GetUsingAuthorizedForms', {});
      if (Array.isArray(result) && result.every(form => typeCode(form?.Type))) {
        data = [...new Set([...result.map(form => form.Type).filter(type => type !== excludedType), 'Others'])];
      }
    } else if (op === 'approval-detail' || op === 'monthly-detail') {
      const { formType, processId, workItemId } = command;
      if (!Object.hasOwn(titleKeys, formType) || !identity(processId) || !identity(workItemId)) return unavailable();
      const isNew = workflow.some(form => form.FormType === formType && form.IsUseNewWorkflow);
      const cancelled = formType === cancellation;
      const cancellationConfig = cancelled ? pick(config, ['appVersion', 'companyCode']) : {};
      const result = await read('post', cancelled ? '/History/GetEmployeeLeaveDecline' : '/v5.2/History/GetMyFormDetailInfo', {
        ...flags, formType, processId, workItemId, RequestSource: op === 'monthly-detail' ? 2 : 1, IsUseNewWorkflow: isNew,
        isNewCancelForm: true, isOpenGetClassName: true, IsSplitOTAccrual: true, IsInvokeWorkflow: isNew, ...cancellationConfig,
      });
      data = projectDetail(result, formType, processId, workItemId);
    } else {
      const { formTypes, page, latestDateTime } = command;
      if (!Array.isArray(formTypes) || !formTypes.length || formTypes.length > 200 ||
          !formTypes.every(type => typeCode(type) && type !== excludedType) ||
          !Number.isSafeInteger(page) || page < 1 || page > 1000 ||
          !(typeof latestDateTime === 'string' && latestDateTime.length <= 100 || Number.isSafeInteger(latestDateTime))) return unavailable();
      const history = monthly || op === 'approval-history' || op === 'approval-rejection-history';
      const pendingWorkflow = [...workflow, ...defaultPendingWorkflowTypes.map(FormType => ({ FormType, IsUseNewWorkflow: false }))];
      const { formConfigParams } = config;
      const routeOptions = history ? { formStatus: op === 'approval-rejection-history' || op === 'monthly-rejected' ? 'Reject' : 'Completed' } : {
        ...pick(formConfigParams, ['istickGpsExamine']), IsAcceptHighVersion: true,
        isShowWeChatChangedForm: formConfigParams.istickWeChatExamine === 'Y' || formConfigParams.istickWeChatLook === 'Y',
      };
      const dates = dateWindow();
      const result = await read('post', history ? historyRoute : pendingRoute, {
        ...flags, ...dates, ...routeOptions, dateRange: monthly ? [dates.startDate, dates.endDate] : ['', ''],
        IsApplyDate: false, monthIndex: monthly ? 0 : '0',
        formType: formTypes.join('|'), formUseWorkflowInfos: history ? workflow : pendingWorkflow,
        page, size: 10, latestDateTime, SearchCriteria: '', isNewCancelForm: true,
        isOpenAdjustShiftForm: true, isOpenChangeShiftForm: true, isOpenGetClassName: true,
      });
      const count = typeof result?.count === 'string' && /^\d+$/.test(result.count) ? Number(result.count) : result?.count;
      if (history && result === '') data = { count: 0, detail: [] };
      else if (count === 0 && result.detail == null) data = { count, detail: [] };
      else if (Number.isSafeInteger(count) && count >= 0 && Array.isArray(result.detail) &&
          result.detail.length <= Math.min(count, 10) && result.detail.every(object)) {
        data = { count, detail: result.detail.map(row => projectHead(row, client, workflow)) };
      }
    }
    if (config.userInfo?.PersonID !== personId) return login();
    if (Date.now() >= expiresAt) return expired();
    if (!samePage() || data === undefined) return unavailable();
    if (monthly || op === 'monthly-detail') return { ok: true, data, approver: String(personId) };
    return { ok: true, data };
  } catch (error) {
    return error?.res?.errorCode === 'hrone_40003' || error?.xhr?.status === 401 ? login() : unavailable();
  }
}
