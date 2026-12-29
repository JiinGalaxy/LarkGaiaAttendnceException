import { STATUS_LABELS } from './we-time-model.mjs';

const leaveType = 'PROCESSLEAVEFORM';
const punchType = 'ExceptionHandlingprocess';
const formTypePattern = /^[A-Za-z0-9_.-]{1,150}$/;
const pageSize = 10;
const timeout = Symbol('personal forms read timed out');

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function timestamp(date, time) {
  if (!validDate(date) || typeof time !== 'string') return null;
  const clock = time.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return clock ? `${date} ${clock[1].padStart(2, '0')}:${clock[2]}` : null;
}

function formInstant(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return undefined;
  const raw = String(value).trim();
  if (/^[1-9]\d{9}$/.test(raw)) return Number(raw) * 1000;
  if (/^[1-9]\d{12}$/.test(raw)) return Number(raw);
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[ T]((?:[01]?\d|2[0-3]):[0-5]\d)(:[0-5]\d(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/i);
  if (!match || !validDate(match[1])) return undefined;
  const clock = (match[2] || '00:00').replace(/^\d(?=:)/, '0$&');
  // The tenant's application times use China Standard Time when the service omits an offset.
  const instant = Date.parse(`${match[1]}T${clock}${match[3] || ''}${match[4] || '+08:00'}`);
  return Number.isFinite(instant) ? instant : undefined;
}

function formOrder(card, fields, sourceOrder) {
  for (const name of ['CreateDTM', 'CreateDateTime', 'CreateTime', 'CreatedAt', 'ApplyDTM', 'ApplyDate']) {
    const createdAt = formInstant(fields[name]) ?? formInstant(card[name]);
    if (createdAt !== undefined) return { createdAt };
  }
  return { sourceOrder };
}

function recordId(value) {
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.{}=-]{1,200}$/.test(value) || /^(?:null|undefined)$/i.test(value)) return null;
  return value;
}

// Personal detail routes may use the process ID plus a numeric workflow step.
export function personalWorkItemId(value, processId) {
  if (processId && typeof value === 'string' && value.startsWith(processId + '|') &&
      /^\d{1,10}$/.test(value.slice(processId.length + 1))) return value;
  return recordId(value);
}

function readable(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^[\s-–—]*$/.test(text) ? undefined : text;
}

function leaveRecord(id, status, fields) {
  const type = readable(fields.DisplayLeaveName) ?? readable(fields.LeaveName) ?? readable(fields.LeaveType);
  const start = timestamp(fields.StartDate, fields.StartTime);
  const end = timestamp(fields.EndDate, fields.EndTime);
  if (!id || !type || !start || !end || start >= end) return null;
  const reason = fields.IsShowReason !== 'N' && fields.IsShowReason !== false && readable(fields.Reason);
  const description = readable(fields.ReasonDetail) ?? readable(fields.Remark);
  const workItemId = personalWorkItemId(fields.WorkItemId, id);
  return { id, processId: id, type, status, start, end,
    ...(readable(fields.LeaveCode) ? { leaveCode: fields.LeaveCode.trim() } : {}),
    ...(fields.LeaveHours != null ? { leaveHours: fields.LeaveHours, leaveUnit: fields.LeaveUnit } : {}),
    ...(workItemId ? { workItemId } : {}), ...(reason ? { reason } : {}), ...(description ? { description } : {}) };
}

function punchDirection(value) {
  if (typeof value !== 'string') return;
  const label = value.trim();
  if (/^(?:上班未[刷打]卡(?:\s*Card Unread)?|(?:Clock[- ]in|In) (?:Card Unread|Missing Punch)|Missing Clock[- ]in)$/i.test(label)) return 'arrival';
  if (/^(?:下班未[刷打]卡(?:\s*Card Unread)?|(?:Clock[- ]out|Out) (?:Card Unread|Missing Punch)|Missing Clock[- ]out)$/i.test(label)) return 'departure';
}

function punchCandidate(id, status, fields) {
  const workItemId = personalWorkItemId(fields.WorkItemId, id);
  if (!id || (!workItemId && fields.WorkItemId != null && fields.WorkItemId !== '')) return null;
  const candidate = { id, processId: id, status, ...(workItemId ? { workItemId } : {}) };
  const dates = [...new Set(typeof fields.ExceptionDate === 'string' ?
    fields.ExceptionDate.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [] : [])].sort();
  const single = fields.ItemCounts === 1 || fields.ItemCounts === '1';
  if (dates.length && dates.every(validDate)) {
    if (dates.length > 1) {
      candidate.startDate = dates[0];
      candidate.endDate = dates.at(-1);
    } else if (single || fields.ItemCounts == null) {
      candidate.date = dates[0];
    }
  }
  const direction = single ? punchDirection(fields.ExceptionName) : undefined;
  const reason = readable(fields.Reason);
  const description = readable(fields.ReasonDetail);
  if (direction) candidate.direction = direction;
  if (reason) candidate.reason = reason;
  if (description) candidate.description = description;
  return candidate;
}

function incomplete(message = '「我的表单」接口未读齐完整记录。请刷新核对。') {
  return { error: 'INCOMPLETE', message };
}

function requestFailure(result) {
  if (result === timeout || result?.error === 'INCOMPLETE') return incomplete();
  if (result?.error === 'LOGIN_REQUIRED' || result?.error === 'SESSION_EXPIRED') {
    return { error: 'LOGIN_REQUIRED', message: 'WE-Time 登录已失效，请重新连接后再核对。' };
  }
  return { error: 'UNAVAILABLE', message: '暂时无法通过 WE-Time 接口读取「我的表单」。' };
}

export async function readPersonalFormsApi(request, { deadline = Date.now() + 30_000, period, leaveOnly = false } = {}) {
  if (!Number.isFinite(deadline)) return incomplete();
  if (period !== undefined && (!validDate(period?.start) || !validDate(period?.end) || period.start > period.end)) {
    return incomplete('「我的表单」查询周期无效。请刷新核对。');
  }

  async function read(operation) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return timeout;
    let timer;
    try {
      const result = await Promise.race([
        request(operation), new Promise(resolve => {
          timer = setTimeout(() => resolve(timeout), Math.min(remaining, 2 ** 31 - 1));
        }),
      ]);
      return Date.now() >= deadline ? timeout : result;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  const types = await read({ op: 'form-types' });
  if (types?.ok !== true || !Array.isArray(types.data) ||
      types.data.some(item => typeof item?.Type !== 'string' || !formTypePattern.test(item.Type))) return requestFailure(types);
  const authorized = types.data.map(item => item.Type);
  if (leaveOnly && !authorized.includes(leaveType)) {
    return { error: 'LEAVE_TYPE_UNAVAILABLE', message: '当前 WE-Time 会话无法核对已授权的请假单，请刷新后重试。' };
  }
  const formTypes = leaveOnly ? [leaveType] : [...new Set([...authorized, 'Others'])];
  const forms = [];
  const punchCandidates = [];
  const loadedKeys = new Set();
  const scope = period === undefined ? {} : { period: { start: period.start, end: period.end } };
  let formCount;
  let latestDateTime = '';

  for (let page = 1; ; page++) {
    const result = await read({ op: 'form-heads', formTypes, page, latestDateTime, ...scope });
    if (result?.ok !== true) return requestFailure(result);
    const count = result.data?.count;
    const detail = result.data?.detail;
    if (!Number.isSafeInteger(count) || count < 0 || !Array.isArray(detail) || detail.length > pageSize ||
        (formCount !== undefined && count !== formCount) || loadedKeys.size + detail.length > count ||
        (!detail.length && loadedKeys.size < count)) return incomplete();
    formCount = count;

    for (const card of detail) {
      const { formType, formDetail: fields } = card ?? {};
      if (typeof formType !== 'string' || !formTypePattern.test(formType) || !fields ||
          typeof fields !== 'object' || Array.isArray(fields) || (leaveOnly && formType !== leaveType)) return incomplete();
      const processId = recordId(fields.ProcessId ?? card.ProcessId);
      const key = processId ?? recordId(fields.FormNumber) ?? recordId(fields.WorkItemId);
      const identity = JSON.stringify([formType, key]);
      if (!key || loadedKeys.has(identity)) return incomplete();
      loadedKeys.add(identity);

      if (formType !== leaveType && formType !== punchType) continue;
      if (card.ProcessId && fields.ProcessId && recordId(card.ProcessId) !== processId) return incomplete();
      const personal = card.WorkItemId ? { ...fields, WorkItemId: card.WorkItemId } : fields;
      const status = typeof fields.ApproveState === 'string' ? fields.ApproveState.toUpperCase() : '';
      if (!Object.hasOwn(STATUS_LABELS, status)) return incomplete('有申请单的审批状态无法核对。');
      const order = formOrder(card, fields, loadedKeys.size - 1);
      if (formType === leaveType) {
        const form = leaveRecord(processId, status, personal);
        if (!form) return incomplete('有请假单的编号、假别或起止时间无法核对。');
        forms.push({ ...form, ...order });
      } else {
        const candidate = punchCandidate(processId, status, personal);
        if (!candidate) return incomplete('有打卡异常申请的单据编号无法核对。');
        punchCandidates.push({ ...candidate, ...order });
      }
    }

    if (loadedKeys.size === formCount) return { forms, formCount, punchCandidates };
    if (page === 1) {
      // H5 appends each page while keeping the first overall ApplyDTM as the cursor for subsequent pages.
      const appliedAt = detail[0].ApplyDTM ?? detail[0].formDetail.ApplyDTM;
      if (typeof appliedAt !== 'string' || !appliedAt.trim() || appliedAt.length > 80) return incomplete();
      latestDateTime = appliedAt;
    }
  }
}
