import { approvalBody, hasVerifiedApproval, matchPendingLeave } from './approval-api-records.mjs';

const leaveType = 'PROCESSLEAVEFORM';
const boundTypes = new Set(['ExceptionHandlingprocess', 'PROCESSCANCELFORM']);
const paths = {
  authorized: '/v5/History/GetUsingAuthorizedForms',
  pending: '/v5.2/Approve/GetDirectorToBeSingnedFormsHeadInfo',
  history: '/v5.3/Approve/GetDirectorSignedHistoryFormsHeadInfo',
  opinion: '/Approve/GetFormParameters',
  sign: '/v1/Approve/SignOffEmployeeFormRequest',
};

const workflowDefaults = [
  'CPROCESSBATCHOVERTIMEFORM', 'ClassApplicationForm', 'CLeaveQuatoApplicationForm',
  'CInOutCompanyApplyForm', 'CPROCESSXXRCQSQFORM',
].map(FormType => ({ FormType, IsUseNewWorkflow: false }));

function dateRange(date = new Date()) {
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric' });
  const parts = local.formatToParts(date);
  const year = Number(parts.find(part => part.type === 'year').value);
  const month = Number(parts.find(part => part.type === 'month').value);
  return {
    startDate: new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10),
    endDate: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
  };
}

function listParams(settings) {
  return {
    formType: leaveType, ...dateRange(), dateRange: ['', ''], monthIndex: '0', IsApplyDate: false,
    SearchCriteria: '', formUseWorkflowInfos: settings.workflows,
    isNewCancelForm: true, isOpenAdjustShiftForm: true, isOpenChangeShiftForm: true, isOpenGetClassName: true,
    isUsedAccrual: settings.isUsedAccrual, isUseNewCalculate: settings.isUseNewCalculate,
  };
}

function errorDetail(response) {
  if (response?.error === 'SESSION_EXPIRED') return 'WE-Time 登录已失效。';
  if (response?.error === 'CLIENT_UNAVAILABLE' || response?.error === 'SOURCE_SLEEPING') {
    return '无法连接已登录的 WE-Time 页面。';
  }
  if (response?.error === 'EXPIRED') return '等待 WE-Time 超时，请刷新核对。';
  if (response?.error === 'INVALID_REQUEST') return '工作台的审批参数校验未通过。';
  const code = response?.officialCode;
  if (typeof code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(code)) return `WE-Time 返回错误 ${code}。`;
  if (response?.error === 'OFFICIAL_REJECTED') return 'WE-Time 返回业务失败。';
  if (response?.error === 'REQUEST_FAILED') return 'WE-Time 未返回有效响应。';
  return '';
}

class ApprovalReadError extends Error {
  constructor(message, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}

function sourceErrorDetail(error) {
  if (error?.code === 'SOURCE_UNAVAILABLE') return '原 WE-Time 标签页已关闭或切换，请重新连接。';
  if (error?.code === 'WORKBENCH_INACTIVE') return '提交时工作台已不在前台，请返回后重新确认。';
  return '';
}

const deadlineMessage = '等待 WE-Time 审批超时，请刷新待办。';
const expired = deadline => !Number.isSafeInteger(deadline) || Date.now() >= deadline;

async function readApproval(request, command, stage, deadline) {
  if (expired(deadline)) throw new ApprovalReadError(deadlineMessage);
  let response;
  try {
    response = await request({ ...command, expiresAt: deadline }, { readOnly: true });
  } catch (error) {
    throw new ApprovalReadError(sourceErrorDetail(error) || `${stage}失去连接，请刷新待办。`,
      error?.code === 'SOURCE_EXECUTION_FAILED');
  }
  if (response?.ok !== true) {
    throw new ApprovalReadError(errorDetail(response) || `${stage}失败，请刷新待办。`, response?.error === 'REQUEST_FAILED');
  }
  return response.data;
}

async function approvalOpinion(settings, opinion, read, decision) {
  if (decision === 'reject') return { comment: opinion, useDefault: false };
  const needsOpinion = ['1', '2'].includes(String(settings.approveOpinionMode ?? ''));
  const defaultComment = needsOpinion ? undefined : (await read({ method: 'GET', route: paths.opinion, params: { formType: 'ALL' } },
    '读取审批默认意见'))?.ApproveComment;
  const useDefault = typeof defaultComment === 'string';
  return { comment: useDefault ? defaultComment : opinion, useDefault };
}

function unsentReceipt(response, message, decision) {
  if (decision === 'agree' && response?.error === 'INVALID_REQUEST' && response.submissionAttempted === false) {
    return { status: 'not-submitted', message, useOfficialPage: true };
  }
  if (response?.submissionAttempted === false || response?.error === 'SOURCE_SLEEPING') {
    return { status: 'not-submitted', message: message || 'WE-Time 审批接口未提交这张单据。' };
  }
  return null;
}

const boundId = value => (Number.isSafeInteger(value) && value > 0) ||
  (typeof value === 'string' && /^[^\s,\u0000-\u001f\u007f-\u009f]{1,256}$/.test(value) && !/^(?:null|undefined)$/i.test(value));

export function supportsBoundApproval(target, decision = 'agree') {
  return (decision === 'agree' && boundTypes.has(target?.formType)) ||
    (decision === 'reject' && (boundTypes.has(target?.formType) || target?.formType === leaveType));
}

export async function submitBoundApproval(target, request, {
  opinion, decision = 'agree', expiresAt, onProgress = () => {}, onDispatch = () => {}, onAccepted = () => {},
}) {
  const outcome = (status, message) => ({ status, message });
  const notSubmitted = message => outcome('not-submitted', message);
  const { formType, processId, workItemId, isNewWorkflow: reviewedWorkflow, taskIds, signTaskIds = taskIds } = target ?? {};
  if (!supportsBoundApproval(target, decision) || !boundId(processId) || !boundId(workItemId) || !Array.isArray(taskIds) || !taskIds.length ||
      !Array.isArray(signTaskIds) || signTaskIds.length !== taskIds.length || !taskIds.every(boundId) ||
      !signTaskIds.every((id, index) => boundId(id) && String(id) === String(taskIds[index]))) {
    return notSubmitted('无法核对这张单据的类型或工作项编号。');
  }
  const approvedIds = [...signTaskIds];
  const read = (command, stage) => readApproval(request, command, stage, expiresAt);
  let signAttempted = false;
  try {
    onProgress('pending');
    const settings = await read({ operation: 'settings' }, '读取 WE-Time 审批配置');
    const workflows = Array.isArray(settings?.workflows) ? settings.workflows.filter(item => item?.FormType === formType) : null;
    const isNewWorkflow = workflows?.length ? workflows[0].IsUseNewWorkflow : false;
    if (!workflows || workflows.length > 1 || typeof isNewWorkflow !== 'boolean' ||
        (reviewedWorkflow !== undefined && reviewedWorkflow !== isNewWorkflow)) {
      return notSubmitted('无法核对这张单据的审批工作流，请刷新待办。');
    }
    const { comment, useDefault } = await approvalOpinion(settings, opinion, read, decision);
    const body = approvalBody({ processId, workItemId, isNewWorkflow, taskIds: approvedIds }, comment, decision);
    if (!body) return notSubmitted('无法核实审批意见或工作项编号。');
    if (expired(expiresAt)) return notSubmitted(deadlineMessage);

    onProgress('submit');
    onDispatch();
    if (expired(expiresAt)) return notSubmitted(deadlineMessage);
    signAttempted = true;
    let response;
    try {
      response = await request({ method: 'POST', route: paths.sign, params: body, expiresAt });
    } catch (error) {
      const beforeDispatch = sourceErrorDetail(error);
      if (beforeDispatch) return notSubmitted(beforeDispatch);
    }
    if (response?.ok === true) {
      onAccepted();
      return outcome('accepted', useDefault ? '本次采用 WE-Time 的默认审批意见。' : '');
    }
    const message = errorDetail(response);
    return unsentReceipt(response, message, decision) ?? outcome('unconfirmed', message || '未收到 WE-Time 的审批回执，请刷新待办核对。');
  } catch (error) {
    if (signAttempted) return outcome('unconfirmed', 'WE-Time 审批连接中断，请刷新待办核对。');
    const message = sourceErrorDetail(error) || (error instanceof ApprovalReadError ? error.message : '暂时无法核对 WE-Time 审批数据。');
    return notSubmitted(message);
  }
}

async function completeList(read, params, stage) {
  const rows = [];
  const rowIds = new Set();
  let total;
  let latestDateTime = '';
  for (let page = 1; ; page++) {
    const data = await read({ ...params, page, size: 10, latestDateTime });
    if (data === '' && page === 1) return [];
    const count = typeof data?.count === 'string' && /^\d+$/.test(data.count) ? Number(data.count) : data?.count;
    const detail = data?.detail;
    if (!Number.isSafeInteger(count) || count < 0 || (total !== undefined && total !== count) ||
        !Array.isArray(detail) || rows.length + detail.length > count) break;
    for (const row of detail) {
      const id = JSON.stringify([row?.formType, row?.ProcessId, row?.WorkItemId, row?.PriIdInfos]);
      if (!row || rowIds.has(id)) throw new ApprovalReadError(`${stage}出现重复条目，请刷新待办后核对。`);
      rowIds.add(id);
      rows.push(row);
    }
    if (rows.length === count) return rows;
    if (!detail.length) break;
    total = count;
    latestDateTime = rows[0]?.ApplyDTM;
    if (!(typeof latestDateTime === 'string' && latestDateTime.trim()) && !Number.isSafeInteger(latestDateTime)) break;
  }
  throw new ApprovalReadError(`${stage}未读齐，请刷新待办后核对。`);
}

export async function submitLeaveApproval(record, request, {
  opinion, decision = 'agree', expiresAt, deferVerification = false,
  onProgress = () => {}, onDispatch = () => {}, onAccepted = () => {},
}) {
  const outcome = (status, message) => ({ id: record.id, status, message });
  const notSubmitted = message => outcome('not-submitted', message);
  if (!['agree', 'reject'].includes(decision)) return notSubmitted('无法识别审批操作。');
  const historyStatus = decision === 'reject' ? 'Reject' : 'Completed';
  const historyLabel = decision === 'reject' ? '驳回记录' : '同意记录';
  let signAttempted = false;
  let signFailure = '';
  const unconfirmed = () => outcome('unconfirmed', `${signFailure}WE-Time 仍未确认该工作项的审批结果，请刷新待办。`);
  const read = (command, stage, deadline = expiresAt) => readApproval(request, command, stage, deadline);

  try {
    onProgress('pending');
    const settings = await read({ operation: 'settings' }, '读取 WE-Time 审批配置');
    if (!Array.isArray(settings?.workflows) || typeof settings.isNewWorkflow !== 'boolean' || !settings.leaveTitle) {
      return notSubmitted('无法识别 WE-Time 的请假审批配置。');
    }
    const authorized = await read({ method: 'GET', route: paths.authorized, params: {} }, '读取可用表单类型');
    if (!Array.isArray(authorized) || !authorized.some(form => form?.Type === leaveType)) {
      return notSubmitted('WE-Time 未列出可用的请假表单类型。');
    }
    const params = listParams(settings);
    const pending = (readList = read) => completeList(body => readList({ method: 'POST', route: paths.pending, params: body }, '读取请假待办'), {
      ...params, formUseWorkflowInfos: [...settings.workflows, ...workflowDefaults],
      IsAcceptHighVersion: true, istickGpsExamine: settings.istickGpsExamine,
      isShowWeChatChangedForm: settings.showWeChatChangedForm === true,
    }, '请假待办');
    const signedHistory = (criteria, readList = read) => completeList(
      body => readList({ method: 'POST', route: paths.history, params: body }, `读取${historyLabel}`),
      { ...params, formStatus: historyStatus, SearchCriteria: criteria }, historyLabel);

    const { comment, useDefault } = await approvalOpinion(settings, opinion, read, decision);
    const target = matchPendingLeave(record, await pending(), settings);
    if (!target) return notSubmitted('无法在 WE-Time 待办中唯一对应这张请假单，请重新核对单据。');
    const body = approvalBody(target, comment, decision);
    if (!body) return notSubmitted('无法核实审批意见或工作项编号。');
    if (expired(expiresAt)) return notSubmitted(deadlineMessage);

    const applicant = record.applicant.trim().slice(0, 250);
    const criteria = target.formNumber?.slice(0, 250) || applicant;
    const verify = async (search, readList) =>
      hasVerifiedApproval(target, await signedHistory(search, readList), await pending(readList), decision);

    async function recheck(deadline) {
      if (expired(deadline)) return false;
      const readList = (command, stage) => read(command, stage, deadline);
      try {
        const verified = await verify(criteria, readList) ||
          (criteria !== applicant && await verify(applicant, readList)) || await verify('', readList);
        return verified && !expired(deadline);
      } catch {
        return false;
      }
    }

    // Once the write has been dispatched, only readback can resolve a lost response.
    onProgress('submit');
    onDispatch(recheck, target);
    signAttempted = true;
    let response;
    try {
      response = await request({ method: 'POST', route: paths.sign, params: body, expiresAt });
    } catch (error) {
      const beforeDispatch = sourceErrorDetail(error);
      if (beforeDispatch) return notSubmitted(beforeDispatch);
      signFailure = 'WE-Time 审批连接中断。';
    }
    if (response?.ok === true) {
      onAccepted();
      if (deferVerification) return outcome('accepted', useDefault ? '本次采用 WE-Time 的默认审批意见。' : '');
    } else {
      signFailure = errorDetail(response) || signFailure;
      const unsent = unsentReceipt(response, signFailure, decision);
      if (unsent) return { id: record.id, ...unsent };
      if (deferVerification) return unconfirmed();
    }

    onProgress('verify');
    let verified = false;
    let interrupted = false;
    try {
      verified = await verify(criteria);
    } catch (error) {
      if (!(error instanceof ApprovalReadError && error.retryable)) throw error;
      interrupted = true;
    }
    if (!verified && (interrupted || response?.ok === true) && Date.now() + 500 < expiresAt) {
      await new Promise(resolve => setTimeout(resolve, 500));
      verified = await verify(interrupted ? criteria : applicant);
    }
    // The official history view starts with no text search.
    if (!verified && !expired(expiresAt)) verified = await verify('');
    if (verified && !expired(expiresAt)) {
      return outcome('approved', useDefault ? '本次采用 WE-Time 的默认审批意见。' : '已通过 WE-Time 审批接口回查。');
    }
    return unconfirmed();
  } catch (error) {
    const message = error instanceof ApprovalReadError ? error.message : '暂时无法核实 WE-Time 的审批数据。';
    return outcome(signAttempted ? 'unconfirmed' : 'not-submitted', `${signFailure}${message}`);
  }
}
