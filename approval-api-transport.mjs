// This function is serialized into the signed-in WE-Time tab's main world.
export async function approvalApiRequest(serializedCommand, configuredCompanyCode) {
  const expectedCompany = typeof configuredCompanyCode === 'string' ? configuredCompanyCode.toLowerCase() : '';
  const leaveType = 'PROCESSLEAVEFORM';
  const pendingRoute = '/v5.2/Approve/GetDirectorToBeSingnedFormsHeadInfo';
  const historyRoute = '/v5.3/Approve/GetDirectorSignedHistoryFormsHeadInfo';
  const typesRoute = '/v5/History/GetUsingAuthorizedForms';
  const userTypesRoute = '/v5/History/GetUserAuthorizedForms';
  const opinionRoute = '/Approve/GetFormParameters';
  const signRoute = '/v1/Approve/SignOffEmployeeFormRequest';
  const fail = (error, submissionAttempted = false, officialCode) => ({
    ok: false, error, submissionAttempted, ...(officialCode ? { officialCode } : {}),
  });
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const scalar = value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
  const select = (value, keys) => Object.fromEntries(keys.filter(key => scalar(value?.[key])).map(key => [key, value[key]]));
  const exactKeys = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
  if (location.origin !== 'https://feishu30.gaiaworkforce.com' || location.pathname !== '/' ||
      !/^#\/[^/?#]+/.test(location.hash)) return fail('CLIENT_UNAVAILABLE');
  if (typeof serializedCommand !== 'string') return fail('INVALID_REQUEST');
  let command;
  try {
    command = JSON.parse(serializedCommand);
  } catch {
    return fail('INVALID_REQUEST');
  }
  if (!object(command)) return fail('INVALID_REQUEST');
  const { method, route, params, operation, expiresAt } = command;
  if (!Number.isSafeInteger(expiresAt)) return fail('INVALID_REQUEST');
  if (Date.now() >= expiresAt) return fail('EXPIRED');

  const settingRequest = operation === 'settings';
  const typeRequest = method === 'GET' && (route === typesRoute || route === userTypesRoute);
  const opinionRequest = method === 'GET' && route === opinionRoute;
  const listRequest = method === 'POST' && (route === pendingRoute || route === historyRoute);
  const signRequest = method === 'POST' && route === signRoute;
  const typeName = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(value);

  function validList() {
    const flags = [
      'IsApplyDate', 'monthIndex', 'isNewCancelForm',
      'isOpenAdjustShiftForm', 'isOpenChangeShiftForm', 'isOpenGetClassName', 'IsAcceptHighVersion',
      'istickGpsExamine', 'isShowWeChatChangedForm', 'isUsedAccrual', 'isUseNewCalculate',
    ];
    const allowed = [
      'formType', 'formUseWorkflowInfos', 'latestDateTime', 'size', 'page', 'startDate', 'endDate',
      'formStatus', 'dateRange', 'SearchCriteria', ...flags,
    ];
    if (!object(params) || !Object.keys(params).every(key => allowed.includes(key)) || params.formType !== leaveType ||
        !Number.isSafeInteger(params.page) || params.page < 1 || !Number.isSafeInteger(params.size) ||
        params.size < 1 || params.size > 100) return false;
    const date = value => typeof value === 'string' && /^(?:\d{4}-\d{2}-\d{2})?$/.test(value);
    const { formStatus, formUseWorkflowInfos, latestDateTime, SearchCriteria, dateRange } = params;
    return (formStatus === undefined || ['All', 'Completed', 'Reject', 'Skip', 'AutoCompleted', 'ForceCompleted'].includes(formStatus)) &&
      (formUseWorkflowInfos === undefined || Array.isArray(formUseWorkflowInfos) && formUseWorkflowInfos.every(item =>
        exactKeys(item, ['FormType', 'IsUseNewWorkflow']) && typeName(item.FormType) && typeof item.IsUseNewWorkflow === 'boolean')) &&
      (latestDateTime === undefined || Number.isSafeInteger(latestDateTime) ||
        typeof latestDateTime === 'string' && latestDateTime.length <= 100) &&
      (SearchCriteria === undefined || typeof SearchCriteria === 'string' && SearchCriteria.length <= 250) &&
      (dateRange === undefined || Array.isArray(dateRange) && dateRange.length === 2 && dateRange.every(date)) &&
      ['startDate', 'endDate'].every(key => params[key] === undefined || date(params[key])) &&
      flags.every(key => params[key] == null || scalar(params[key]));
  }

  function validSign() {
    const newGroup = 'SignFormInfosByNewWorkFlow';
    const oldGroup = 'SignFormInfosByOldWorkFlow';
    if (!exactKeys(params, [newGroup, oldGroup])) return false;
    const [newRows, oldRows] = [params[newGroup], params[oldGroup]];
    if (!((newRows === null && Array.isArray(oldRows) && oldRows.length === 1) ||
          (oldRows === null && Array.isArray(newRows) && newRows.length > 0))) return false;
    const rows = newRows ?? oldRows;
    const keys = ['WorkItemId', 'SignType', 'Comment', 'OTType', 'OTParams', 'ProcessHisApproversId'];
    // Match approval-api-records.mjs. H5 forwards opaque IDs unchanged in the JSON body.
    const validId = value => (Number.isSafeInteger(value) && value > 0) ||
      (typeof value === 'string' && /^[^\s,\u0000-\u001f\u007f-\u009f]+$/.test(value));
    const signType = rows[0]?.SignType;
    if (!['A', 'R'].includes(signType)) return false;
    return rows.every(row => exactKeys(row, keys) && validId(row.WorkItemId) &&
      row.SignType === signType && typeof row.Comment === 'string' && row.Comment.length <= 200 &&
      (signType !== 'R' || Boolean(row.Comment.trim())) &&
      row.Comment === rows[0].Comment && row.OTType === false && row.OTParams === null &&
      row.ProcessHisApproversId === null) && new Set(rows.map(row => String(row.WorkItemId))).size === rows.length;
  }

  if (settingRequest ? command.method !== undefined || command.route !== undefined || command.params !== undefined :
      !(operation === undefined && ((typeRequest && exactKeys(params, [])) ||
        (opinionRequest && exactKeys(params, ['formType']) && params.formType === 'ALL') ||
        (listRequest && validList()) || (signRequest && validSign())))) return fail('INVALID_REQUEST');

  function findClient() {
    const queue = window.webpackJsonp;
    if (!Array.isArray(queue) || queue.push === Array.prototype.push || typeof queue.push !== 'function') return null;
    let client;
    let runtime;
    const id = 'attendance-approval/' + crypto.randomUUID();
    // The site's Webpack 4 loader calls this synchronous callback with its existing module cache.
    // Read only loaded modules and remove this temporary entry. No site module is initialized here.
    const entry = [[], { [id]: (_module, _exports, require) => {
      runtime = require;
      const cached = name => require.c?.[name]?.exports?.default;
      client = {
        ajax: cached('./node_modules/@gaiaworks/walle/src/js/ajax.js'),
        config: cached('./src/global.js'),
        i18n: cached('./node_modules/@gaiaworks/walle/src/js/i18n.js'),
        utils: cached('./src/assets/utils.js'),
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

  function projectSettings({ config, i18n }) {
    const { cloudConfig, formConfigParams } = config;
    const workflows = Array.isArray(cloudConfig.verEight.workflowForm)
      ? cloudConfig.verEight.workflowForm.filter(item => typeName(item?.FormType)).map(item => ({
        FormType: item.FormType, IsUseNewWorkflow: Boolean(item.IsUseNewWorkflow),
      })) : [];
    const leaveTitle = i18n?.t?.('form.leaveApplyForm');
    const istickGpsExamine = formConfigParams.istickGpsExamine;
    return {
      workflows,
      isNewWorkflow: Boolean(workflows.find(item => item.FormType === leaveType)?.IsUseNewWorkflow),
      ...select(cloudConfig.verSeven, ['isUsedAccrual', 'isUseNewCalculate']),
      ...(scalar(istickGpsExamine) ? { istickGpsExamine } : {}),
      showWeChatChangedForm: formConfigParams.istickWeChatExamine === 'Y' || formConfigParams.istickWeChatLook === 'Y',
      approveOpinionMode: typeof formConfigParams.ConFormApproveOp === 'string' ? formConfigParams.ConFormApproveOp : '',
      leaveTitle: typeof leaveTitle === 'string' && leaveTitle !== 'form.leaveApplyForm' ? leaveTitle : '',
      isEnableTimeWhenHalfDayLeave: Boolean(cloudConfig.originConfig?.isEnableTimeWhenHalfDayLeave?.configEnable),
    };
  }

  function projectRow(raw, { utils }) {
    const row = { ...raw?.formDetail, ...raw };
    const identity = ['formType', 'WorkItemId', 'ProcessId', 'FormNumber', 'ApproveState', 'ApplyDTM'];
    if (row.formType !== leaveType) return select(row, identity);
    const result = select(row, [...identity, 'PriIdInfos', 'subFormCount', 'EmpName', 'CreateEmpName', 'employeeId',
      'LeaveName', 'LeaveMode', 'LeaveHours', 'StartDate', 'StartTime', 'EndDate', 'EndTime',
      'Reason', 'ReasonDetail', 'IsShowReason', 'IsShowReasonDetail']);
    if (Array.isArray(row.List) && row.List.length > 0) {
      const first = row.List[0];
      const firstDetail = first?.Detail?.[0];
      result.List = [{ ...select(first, ['EmpName']), ...(object(firstDetail) ? { Detail: [select(firstDetail, ['LeaveId'])] } : {}) }];
      const leaveName = utils?.getLeaveName?.(firstDetail?.LeaveId);
      if (typeof leaveName === 'string') result.DisplayLeaveName = leaveName;
    }
    return result;
  }

  let submissionAttempted = false;
  let client;
  try {
    client = findClient();
    if (!client) return fail('CLIENT_UNAVAILABLE');
    if (settingRequest) return { ok: true, data: projectSettings(client) };
    if (Date.now() >= expiresAt) return fail('EXPIRED');
    submissionAttempted = signRequest;
    // Use the configured H5 interceptor while letting the workbench display its own progress.
    const result = await client.ajax[method.toLowerCase()](route, params, { noError: true });
    if (signRequest) return { ok: true };
    if (opinionRequest && object(result)) return { ok: true, data: select(result, ['ApproveComment']) };
    if (typeRequest && Array.isArray(result)) {
      return { ok: true, data: result.filter(item => typeName(item?.Type)).map(item => select(item, ['Type', 'Description'])) };
    }
    if (listRequest) {
      if (result === '') return { ok: true, data: '' };
      const count = typeof result?.count === 'string' && /^\d+$/.test(result.count) ? Number(result.count) : result?.count;
      if (count === 0 && result.detail == null) return { ok: true, data: { count, detail: [] } };
      if (Number.isSafeInteger(count) && count >= 0 && Array.isArray(result.detail)) {
        return { ok: true, data: { count, detail: result.detail.map(row => projectRow(row, client)) } };
      }
    }
    return fail('INVALID_RESPONSE');
  } catch (failure) {
    if (!client) return fail('CLIENT_UNAVAILABLE');
    const code = String(failure?.res?.errorCode ?? '');
    const safeCode = /^(?:[A-Za-z][A-Za-z0-9_]{0,30}[-_]\d{1,12}|\d{1,8})$/.test(code) ? code : undefined;
    if (code === 'hrone_40003') return fail('SESSION_EXPIRED', submissionAttempted, safeCode);
    return fail(failure?.res?.result === false ? 'OFFICIAL_REJECTED' : 'REQUEST_FAILED', submissionAttempted, safeCode);
  }
}
