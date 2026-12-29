// This function runs in the signed-in WE-Time tab and only dispatches the queries below.
export async function attendanceReadRequest(command, configuredCompanyCode) {
  const expectedCompany = typeof configuredCompanyCode === 'string' ? configuredCompanyCode.toLowerCase() : '';
  const origin = 'https://feishu30.gaiaworkforce.com';
  const punchType = 'ExceptionHandlingprocess';
  const operations = ['punch-sheet', 'daily-punches', 'check-session', 'form-types', 'form-heads', 'current-approvers', 'leave-hours', 'punch-detail', 'exception-periods', 'exception-details'];
  const params = command ?? {};
  const { op, expiresAt } = params;
  const hash = location.hash;
  const fail = (error, message) => ({ error, message });
  const unavailable = () => fail('UNAVAILABLE', '暂时无法通过接口读取 WE-Time。');
  const expired = () => fail('EXPIRED', 'WE-Time 接口读取超时。');
  const login = () => fail('LOGIN_REQUIRED', 'WE-Time 登录已失效，请重新登录。');
  const loginFailure = error => error?.res?.errorCode === 'hrone_40003' || error?.xhr?.status === 401;
  const validType = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,150}$/.test(value);
  const id = value => typeof value === 'string' && /^[A-Za-z0-9_.{}=-]{1,200}$/.test(value) &&
    !/^(?:null|undefined)$/i.test(value);
  const scalar = value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
  const pick = (record, fields) => Object.fromEntries(fields.filter(field => scalar(record?.[field]))
    .map(field => [field, record[field]]));
  function date(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  if (location.origin !== origin || location.pathname !== '/' || !/^#\/[^/?#]+/.test(hash)) return unavailable();
  if (/^#\/(?:login|oauth|sso)(?:[/?#]|$)/i.test(hash)) return login();
  if (/^#\/(?:request-leave|request-leave-batch|request-exception)(?:[/?#]|$)/.test(hash)) {
    return fail('DRAFT_OPEN', '请先关闭 WE-Time 申请草稿，再刷新核对。');
  }
  if (!operations.includes(op) || !Number.isSafeInteger(expiresAt)) return unavailable();
  if (Date.now() >= expiresAt) return expired();

  function findClient() {
    const queue = window.webpackJsonp;
    if (!Array.isArray(queue) || queue.push === Array.prototype.push || typeof queue.push !== 'function') return null;
    let client;
    let runtime;
    const key = 'attendance-read/' + crypto.randomUUID();
    const entry = [[], { [key]: (_module, _exports, require) => {
      runtime = require;
      const cached = name => require.c?.[name]?.exports?.default;
      client = {
        ajax: cached('./node_modules/@gaiaworks/walle/src/js/ajax.js'), config: cached('./src/global.js'),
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
        !expectedCompany || String(config?.companyCode ?? '').toLowerCase() !== expectedCompany ||
        op !== 'check-session' && !config.cloudConfig?.verEight) return null;
    return client;
  }

  function myFormsWindow(period) {
    if (period) return { startDate: period.start, endDate: period.end, dateRange: [period.start, period.end], monthIndex: 0 };
    const today = new Date();
    const iso = day => [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
    const startDate = iso(new Date(today.getFullYear(), today.getMonth() - 1, 1));
    const endDate = iso(new Date(today.getFullYear(), today.getMonth() + 1, 0));
    return { startDate, endDate, dateRange: ['', ''], monthIndex: '0' };
  }

  function projectHead(card, utils, workflow) {
    const raw = card?.formDetail;
    const dates = ['CreateDTM', 'CreateDateTime', 'CreateTime', 'CreatedAt', 'ApplyDTM', 'ApplyDate'];
    const formDetail = pick(raw, [...dates, 'ProcessId', 'WorkItemId', 'ApproveState', 'FormNumber', 'FormNum',
      'StartDate', 'StartTime', 'EndDate', 'EndTime', 'LeaveId', 'LeaveCode', 'LeaveHours', 'LeaveUnit', 'LeaveMode', 'LeaveType', 'LeaveName',
      'Reason', 'IsShowReason', 'ReasonDetail', 'Remark', 'ExceptionDate', 'ExceptionName', 'ItemCounts', 'SubFormCount', 'subFormCount',
      'IsShowReasonDetail', 'ExceptionStartDate', 'ExceptionEndDate', 'FirstExceptionDate', 'LastExceptionDate']);
    if (card?.formType === 'PROCESSLEAVEFORM' && raw?.LeaveId != null &&
        workflow.some(item => item.FormType === card.formType && item.IsUseNewWorkflow === true)) {
      const displayName = utils?.getLeaveName?.(raw.LeaveId);
      if (typeof displayName === 'string' && displayName.trim()) formDetail.DisplayLeaveName = displayName;
    }
    return { ...pick(card, ['formType', 'flag', 'ProcessId', 'WorkItemId', ...dates]), formDetail };
  }

  // Keep history, comments and identity data in WE-Time. Only return names at an active step.
  function approvers(participants, history) {
    const names = new Set();
    function add(name) {
      if (typeof name === 'string' && name.trim() && name.length <= 100 && !/^[-—]+$/.test(name.trim())) {
        names.add(name.trim());
      }
    }
    const pending = state => typeof state === 'string' &&
      /^(审批中|审核中|Under Approval|WAIT_APPROVE|workflow\.approve-history\.wait-approve)$/i.test(state.trim());
    function visit(entry, active, depth = 0) {
      if (!entry || depth > 12) return;
      if (Array.isArray(entry)) {
        for (const child of entry) visit(child, active, depth + 1);
        return;
      }
      if (entry.approveDetail) visit(entry.approveDetail, active, depth + 1);
      if (pending(entry.approveStatus) || (active && !entry.approveStatus)) add(entry.personName);
    }
    if (Array.isArray(history)) {
      for (const node of history) {
        // Some workflows label only the person, leaving the node itself unlabelled.
        if (!node?.nodeStatus || pending(node.nodeStatus)) visit(node?.approveDetail, pending(node?.nodeStatus));
      }
    }
    if (!names.size && Array.isArray(participants)) {
      for (const row of participants) {
        if (pending(row?.FlowStatusCode || row?.FlowStatus)) add(row.Approver);
      }
    }
    if (!names.size && hash.startsWith('#/form-detail?') && location.hash === hash) {
      const query = new URLSearchParams(hash.slice(hash.indexOf('?') + 1));
      const same = (key, value) => query.getAll(key).length === 1 && query.get(key) === value;
      if (same('isApprove', 'false') && same('processId', params.processId) && same('formType', params.formType) &&
          (!params.workItemId || same('workItemId', params.workItemId))) {
        for (const row of document.querySelectorAll('.form-detail-page .single-approval-person > .top')) {
          if (!row.getClientRects().length || !pending(row.querySelector('.approveState .approveStatus')?.innerText)) continue;
          add(row.querySelector('.name-date .name:not(.is-hidden-node)')?.innerText);
        }
      }
    }
    return { names: [...names] };
  }

  function projectPunch(raw) {
    const fields = ['ProcessId', 'WorkItemId', 'formType', 'ApproveState', 'ExceptionDate', 'ModifiedPunchTime',
      'ExceptionName', 'Reason', 'ReasonDetail'];
    const formDetail = pick(raw, fields);
    if (Array.isArray(raw.data)) formDetail.data = raw.data.map(item => pick(item, fields));
    if (Array.isArray(raw.List)) formDetail.List = raw.List.map(item => ({ Detail: Array.isArray(item?.Detail)
      ? item.Detail.map(detail => pick(detail, fields)) : [] }));
    return { formDetail };
  }

  try {
    const client = findClient();
    if (!client) return unavailable();
    const { ajax, config, utils } = client;
    const personId = config.userInfo?.PersonID;
    if (!id(String(personId))) return login();
    const { cloudConfig } = config;
    const flags = pick(cloudConfig?.verSeven, ['isUsedAccrual', 'isUseNewCalculate']);
    const workflow = Array.isArray(cloudConfig?.verEight?.workflowForm) ? cloudConfig.verEight.workflowForm
      .filter(item => validType(item?.FormType)).map(item => pick(item, ['FormType', 'IsUseNewWorkflow'])) : [];
    const read = (method, path, query) => ajax[method](path, query, { noError: true });
    let data;
    switch (op) {
      case 'check-session': {
        // Validate the Feishu-backed WE-Time session without retrieving personal forms or attendance records.
        const session = config.sessionId;
        if (typeof session !== 'string' || !session.trim()) return login();
        const result = await read('get', '/v5/History/GetUsingAuthorizedForms', {});
        if (config.sessionId !== session) return login();
        if (Array.isArray(result)) data = true;
        break;
      }
      case 'form-types': {
        const result = await read('get', '/v5/History/GetUsingAuthorizedForms', {});
        if (Array.isArray(result)) data = result.filter(item => validType(item?.Type)).map(item => pick(item, ['Type']));
        break;
      }
      case 'form-heads': {
        const { formTypes, page, latestDateTime, period } = params;
        if (!Array.isArray(formTypes) || !formTypes.length || formTypes.length > 200 || !formTypes.every(validType) ||
            !Number.isSafeInteger(page) || page < 1 || page > 100 ||
            !(typeof latestDateTime === 'string' && latestDateTime.length < 100 || Number.isSafeInteger(latestDateTime)) ||
            (period && (!date(period.start) || !date(period.end) || period.start > period.end))) return unavailable();
        const formUseWorkflowInfos = workflow.concat(['ClassApplicationForm', 'CLeaveQuatoApplicationForm',
          'CInOutCompanyApplyForm', 'CPROCESSXXRCQSQFORM'].map(FormType => ({ FormType, IsUseNewWorkflow: false })));
        const result = await read('post', '/v5.1/History/GetMyFormsHeadInfo', {
          ...myFormsWindow(period), ...flags, formType: formTypes.join('|'), formStatus: 'All', formUseWorkflowInfos,
          latestDateTime, size: 10, SearchCriteria: '', page, isNewCancelForm: true, isOpenAdjustShiftForm: true,
          isOpenChangeShiftForm: true, isOpenGetClassName: true, IsApplyDate: false, leaveType: [],
        });
        const count = typeof result?.count === 'string' && /^\d+$/.test(result.count) ? Number(result.count) : result?.count;
        if (!Number.isSafeInteger(count) || count < 0) break;
        if (count === 0 && result.detail == null) data = { count, detail: [] };
        else if (Array.isArray(result.detail)) data = { count, detail: result.detail.map(card => projectHead(card, utils, workflow)) };
        break;
      }
      case 'current-approvers':
      case 'leave-hours':
      case 'punch-detail': {
        const detailType = op === 'current-approvers' ? params.formType : op === 'leave-hours' ? 'PROCESSLEAVEFORM' : punchType;
        if (!['PROCESSLEAVEFORM', punchType].includes(detailType)) return unavailable();
        const { processId, workItemId = '' } = params;
        if (!id(processId)) return unavailable();
        const step = typeof workItemId === 'string' && workItemId.startsWith(processId + '|') &&
          /^\d{1,10}$/.test(workItemId.slice(processId.length + 1));
        if (workItemId !== '' && !id(workItemId) && !step) return unavailable();
        const isNew = workflow.some(item => item.FormType === detailType && item.IsUseNewWorkflow === true);
        let result;
        try {
          result = await read('post', '/v5.2/History/GetMyFormDetailInfo', {
            ...flags, formType: detailType, RequestSource: 0, processId, workItemId, IsUseNewWorkflow: isNew,
            isNewCancelForm: true, isOpenGetClassName: true, IsSplitOTAccrual: true, IsInvokeWorkflow: isNew,
          });
        } catch (error) {
          if (loginFailure(error) || op !== 'current-approvers') throw error;
          // Reuse only the already visible, matching personal detail. Never navigate or open a draft.
          const visible = approvers();
          if (visible.names.length) data = visible;
          break;
        }
        const detail = result?.formDetail;
        if (!detail || typeof detail !== 'object') break;
        if (op === 'current-approvers') {
          const matches = record => (record?.ProcessId == null || String(record.ProcessId) === processId) &&
            (record?.processId == null || String(record.processId) === processId) &&
            (!workItemId || !record?.WorkItemId || String(record.WorkItemId) === workItemId) &&
            (!workItemId || !record?.workItemId || String(record.workItemId) === workItemId) &&
            (!record?.formType || record.formType === detailType) && (!record?.FormType || record.FormType === detailType);
          if (!matches(result) || !matches(detail) || config.userInfo?.PersonID !== personId) break;
          const children = detail.List?.length === 1 ? detail.List[0]?.Detail : null;
          const single = Array.isArray(children) && children.length === 1 && matches(children[0]) ? children[0] : null;
          if ([result, detail, single].some(item => ['CANCEL', 'REJECT', 'COMPLETED'].includes(item?.ApproveState))) {
            data = { ended: true };
            break;
          }
          // WE-Time renders legacy corrections from the envelope, leaves from formDetail,
          // and newer single-item forms from List[0].Detail[0].
          const participants = [detailType === punchType && result.ApprovalInfoList,
            detail.ApprovalInfoList, single?.ApprovalInfoList].find(rows => Array.isArray(rows) && rows.length);
          let nodes;
          if (isNew) {
            if (Date.now() >= expiresAt) return expired();
            try {
              nodes = await read('get', '/History/GetFormApprovalNode', { processId, isTransForm: false });
            } catch (error) {
              if (loginFailure(error)) return login();
              // The matched form can still contain its own current participant list.
            }
            if (!matches(nodes)) break;
          }
          data = approvers(participants, nodes?.approveHistory);
        } else if (op === 'punch-detail') data = projectPunch(detail);
        else if (String(detail.ProcessId) === processId) data = pick(detail, ['LeaveHours', 'LeaveUnit', 'ApproveState']);
        break;
      }
      case 'punch-sheet': {
        const { beginDate, endDate } = params;
        if (!date(beginDate) || !date(endDate) || beginDate > endDate ||
            beginDate.slice(0, 7) !== endDate.slice(0, 7)) return unavailable();
        const result = await read('post', '/Exception/GetEmployeePunchTimeInfoNew', { beginDate, endDate, ...flags });
        if (Array.isArray(result)) data = result.map(day => pick(day,
          ['CALENDARDATE', 'TimeFrom', 'TimeTo', 'TimeSecondFrom', 'TimeSecondTo']));
        break;
      }
      case 'daily-punches': {
        if (!date(params.punchDate)) return unavailable();
        const result = await read('get', '/Card/GetPunchCardUserInfo', { punchDate: params.punchDate });
        if (Array.isArray(result?.pushCardList)) data = result.pushCardList.map(row => row.punchDateTime);
        break;
      }
      case 'exception-periods': {
        const result = await read('post', '/Exception/GetAttendancePeriodNew', {
          ...flags, periodTotal: cloudConfig.verNine?.exceptionPeriod, agentPersonId: personId,
        });
        if (Array.isArray(result)) data = { selectedPeriod: cloudConfig.verEight.attendanceCycle || '1',
          periods: result.map(item => pick(item, ['periodNumber', 'startDate', 'endDate'])) };
        break;
      }
      case 'exception-details': {
        const { period, startDate, endDate } = params;
        if (!/^\d{1,3}$/.test(String(period)) || !date(startDate) || !date(endDate) || startDate > endDate) return unavailable();
        const sessionId = config.sessionId;
        if (typeof sessionId !== 'string' || !sessionId) return login();
        // The official exception-page route passes this session only to the configured H5 client.
        const value = 'sessionId=' + sessionId + '&period=' + period + '&isUsedAccrual=' + flags.isUsedAccrual +
          '&isUseNewCalculate=' + flags.isUseNewCalculate + '&endDate=' + endDate + '&startDate=' + startDate +
          '&agentPersonId=' + personId;
        const result = await read('get', '/schedule/getEmployeeExceptionList', {
          value, ioname: '/Exception/GetEmployeeExceptionList', companyCode: config.companyCode, ...flags, sessionId,
        });
        if (Array.isArray(result)) data = result.map(group => ({ ...pick(group, ['ExceptionName', 'num']),
          ...(Array.isArray(group?.data) ? { data: group.data.map(row => pick(row, ['ExceptionDate', 'PlanPunchTime', 'ActualPunchTime'])) } : {}) }));
        break;
      }
    }
    if (config.userInfo?.PersonID !== personId) return login();
    if (Date.now() >= expiresAt) return expired();
    if (location.origin !== origin || location.pathname !== '/' || location.hash !== hash || data === undefined) return unavailable();
    return { ok: true, data };
  } catch (error) {
    return loginFailure(error) ? login() : unavailable();
  }
}
