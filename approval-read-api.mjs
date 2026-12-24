const leaveType = 'PROCESSLEAVEFORM';
const exceptionType = 'ExceptionHandlingprocess';
const cancelType = 'PROCESSCANCELFORM';
const supportedTypes = [leaveType, exceptionType, cancelType];
const formTypePattern = /^[A-Za-z0-9_.-]{1,150}$/;
const finishedState = /^(?:COMPLETED|REJECT|CANCEL|SKIP|AUTOCOMPLETED|FORCECOMPLETED)$/i;
const stopCodes = ['LOGIN_REQUIRED', 'APPROVAL_DIALOG_OPEN', 'DRAFT_OPEN', 'SOURCE_SLEEPING', 'BUSY'];
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const dateClock = /^(?:(\d{4}-\d{2}-\d{2})[ T])?((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$/;
const text = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() :
  Number.isFinite(value) ? String(value) : '';
const raw = value => typeof value === 'string' ? value.trim() : text(value);
const id = value => (Number.isSafeInteger(value) && value > 0) ||
  (typeof value === 'string' && /^[^\s,\u0000-\u001f\u007f-\u009f]{1,256}$/.test(value) && !/^(?:null|undefined)$/i.test(value))
  ? String(value) : '';

function unavailable() {
  return { error: 'UNAVAILABLE', message: '暂时无法从接口核对完整的 WE-Time 审批记录。' };
}

function approvalsRead(request, deadline) {
  return async command => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return unavailable();
    let timer;
    try {
      return await Promise.race([request(command), new Promise(resolve => {
        timer = setTimeout(() => resolve(unavailable()), remaining);
      })]);
    } catch {
      return unavailable();
    } finally {
      clearTimeout(timer);
    }
  };
}

// Pending and confirmation reads consume all pages. The history panel requests one page at a time.
async function readPage(read, formTypes, { op, page = 1, latestDateTime = '', total, offset = 0 }, seen, includeOtherTypes) {
  const result = await read({ op, page, latestDateTime, formTypes });
  if (result?.ok !== true) return result?.error ? result : unavailable();
  const { count, detail } = result.data ?? {};
  if (!Number.isSafeInteger(count) || count < 0 || (total !== undefined && count !== total) ||
      !Array.isArray(detail) || offset + detail.length > count) return unavailable();
  const acceptOther = includeOtherTypes && formTypes.includes('Others');
  for (const row of detail) {
    const type = row?.formType;
    const key = JSON.stringify([type, id(row?.ProcessId), id(row?.WorkItemId)]);
    const allowedType = formTypes.includes(type) || (acceptOther && typeof type === 'string' &&
      formTypePattern.test(type) && !supportedTypes.includes(type));
    if (!id(row?.ProcessId) || !id(row?.WorkItemId) || !allowedType || seen.has(key)) return unavailable();
    seen.add(key);
  }
  const consumed = offset + detail.length;
  if (consumed === count) return { rows: detail, next: null };
  // WE-Time expects the first application timestamp of the original result set on all later pages.
  const anchor = page === 1 ? detail[0]?.ApplyDTM : latestDateTime;
  if (!detail.length || (!Number.isSafeInteger(anchor) && !text(anchor))) return unavailable();
  return { rows: detail, next: { op, page: page + 1, latestDateTime: anchor, total: count, offset: consumed } };
}

async function collect(read, op, formTypes, { includeOtherTypes = false } = {}) {
  let cursor = { op };
  const rows = [];
  const seen = new Set();
  while (cursor) {
    const page = await readPage(read, formTypes, cursor, seen, includeOtherTypes);
    if (page.error) return page;
    rows.push(...page.rows);
    cursor = page.next;
  }
  return { rows, total: rows.length };
}

function nativeTarget(row) {
  const processId = id(row?.ProcessId);
  const workItemId = id(row?.WorkItemId);
  const isNewWorkflow = row?.newWorkflow === true;
  const signTaskIds = isNewWorkflow && row.PriIdInfos
    ? typeof row.PriIdInfos === 'string' ? [...new Set(row.PriIdInfos.split(','))] : [] : [row?.WorkItemId];
  const taskIds = signTaskIds.map(id);
  if (!processId || !workItemId || !taskIds.length || !taskIds.every(Boolean)) return null;
  return { formType: row.formType, processId, workItemId, taskIds, isNewWorkflow, signTaskIds };
}

function leavePeriod(row) {
  if (row.halfDayHideTime && ['1', '2'].includes(row.LeaveMode)) return text(row.StartDate);
  if (['9', '10', '11'].includes(row.LeaveMode)) return [text(row.StartDate), text(row.EndDate)].join(' 至 ');
  return period(row.StartDate, row.StartTime, row.EndDate, row.EndTime);
}

function period(startDate, startTime, endDate, endTime) {
  if (![startDate, startTime, endDate, endTime].every(value => text(value))) return '';
  return `${text(startDate)} ${text(startTime)} 至 ${text(endDate)} ${text(endTime)}`;
}

function verifiedDate(value) {
  const date = text(value);
  if (!dayPattern.test(date)) return;
  const iso = new Date(`${date}T00:00:00Z`);
  if (Number.isFinite(iso.getTime()) && iso.toISOString().slice(0, 10) === date) return date;
}

function leaveMetadata(row, detail, grouped) {
  if (grouped || Number(row.FormCount) > 1 || row.multipleLeaveEntries || row.List?.length > 1 ||
      row.List?.[0]?.Detail?.length > 1) return { leaveGrouped: true };

  const codes = [row.LeaveCode, detail?.LeaveCode, row.LeaveType, detail?.LeaveType, row.LeaveId, detail?.LeaveId];
  const leaveCode = codes.map(value => text(value).toUpperCase()).find(value => /^[A-Z][0-9]{2}$/.test(value));
  const metadata = leaveCode ? { leaveCode } : {};
  const leaveStartDate = verifiedDate(row.StartDate) ?? verifiedDate(detail?.StartDate);
  const leaveEndDate = verifiedDate(row.EndDate) ?? verifiedDate(detail?.EndDate);
  if (leaveStartDate && leaveEndDate && leaveStartDate > leaveEndDate) return metadata;
  if (leaveStartDate) metadata.leaveStartDate = leaveStartDate;
  if (leaveEndDate) metadata.leaveEndDate = leaveEndDate;
  return metadata;
}

function approvalItem(row, target) {
  let title = text(row.localizedTitle);
  let applicant = text(row.EmpName);
  let employeeNumber = text(row.employeeId);
  let formNumber = '';
  let formPeriod = '';
  let reason = '';
  let description = '';
  let summary = '';
  const first = row.List?.[0];
  const detail = first?.Detail?.[0];
  const group = Number(row.subFormCount) > 1;

  if (row.formType === leaveType) {
    if (row.newWorkflow && group) {
      applicant = text(row.CreateEmpName);
      employeeNumber = '';
      formNumber = text(row.FormNumber);
      if (!formNumber) return null;
    } else {
      if (row.newWorkflow) applicant = text(first?.EmpName);
      const name = text(row.newWorkflow ? row.displayLeaveName : row.LeaveName);
      if (!name) return null;
      title += ` - ${name}`;
      formPeriod = leavePeriod(row);
      if (!formPeriod) return null;
      if (row.newWorkflow || row.IsShowReason === 'Y') reason = raw(row.Reason);
      if (row.newWorkflow || row.IsShowReasonDetail === 'Y') description = raw(row.ReasonDetail);
      summary = text(row.displaySummary);
    }
  } else if (row.formType === exceptionType) {
    if (row.newWorkflow && group) {
      applicant = text(row.CreateEmpName);
      employeeNumber = '';
      formNumber = text(row.FormNumber);
      if (!formNumber) return null;
    } else {
      const entry = row.newWorkflow ? detail : row;
      if (row.newWorkflow) {
        applicant = text(entry?.EmpName);
        employeeNumber = text(row.EmployeeId);
      }
      if (!group) {
        const name = text(entry?.ExceptionName);
        if (!name) return null;
        title += ` - ${name}`;
        reason = raw(entry?.Reason);
        description = raw(entry?.ReasonDetail);
      }
      formPeriod = text(entry?.ExceptionDate);
      if (!formPeriod) return null;
    }
  } else if (row.formType === cancelType) {
    formPeriod = period(row.BeginDate, row.BeginTime, row.EndDate, row.EndTime);
    if (!formPeriod) return null;
    description = raw(row.Remark);
    summary = text(row.displaySummary);
  } else {
    return null;
  }

  if (!text(row.localizedTitle) || !applicant) return null;
  return { id: JSON.stringify([title, applicant, formNumber, formPeriod]), title, applicant, native: target,
    ...(row.formType === leaveType ? leaveMetadata(row, row.newWorkflow ? detail : undefined, group) : {}),
    ...(formPeriod ? { period: formPeriod } : {}), ...(employeeNumber ? { employeeNumber } : {}),
    ...(reason ? { reason } : {}), ...(description ? { description } : {}), ...(summary ? { summary } : {}) };
}

async function readApprovalDetail(read, item, op = 'approval-detail') {
  const { formType, processId, workItemId } = item.native;
  const result = await read({ op, formType, processId, workItemId });
  const form = result?.ok === true && result.data?.formDetail;
  if (!form || (form.ProcessId && id(form.ProcessId) !== processId) ||
      (form.WorkItemId && id(form.WorkItemId) !== workItemId) || (form.formType && form.formType !== formType)) {
    return result?.error ? result : unavailable();
  }
  return { form };
}

function readExceptionClock(form, item) {
  const rows = Array.isArray(form.List) ? form.List.flatMap(group => group?.Detail ?? []) : form.data;
  if (!Array.isArray(rows) || rows.length !== 1 || text(rows[0]?.ExceptionDate) !== item.period) return unavailable();
  const [row] = rows;
  const time = text(row.ModifiedPunchTime);
  const clock = time.match(dateClock);
  if (row.EmpName && text(row.EmpName) !== item.applicant ||
      row.WorkItemId && id(row.WorkItemId) !== item.native.workItemId ||
      time && (!clock || (clock[1] && clock[1] !== item.period))) return unavailable();
  if (clock && (!clock[1] || clock[1] === item.period)) item.exceptionTime = clock[2];
  return item;
}

function missingNotes(row, item) {
  if (row.formType === cancelType && !item.description) return { description: true };
  if (row.formType !== leaveType || !item.period) return null;
  const reason = !item.reason && (row.newWorkflow || row.IsShowReason === 'Y');
  const description = !item.description && (row.newWorkflow || row.IsShowReasonDetail === 'Y');
  // Keep the list fields with the lookup, even when the detail is read on a later page.
  return reason || description ? { reason, description, header: row } : null;
}

function readApprovalNotes(form, item, notes) {
  const grouped = Array.isArray(form.List) && form.List.length ? form.List.flatMap(group => group?.Detail ?? []) :
    Array.isArray(form.data) && form.data.length ? form.data : null;
  if (grouped && grouped.length !== 1) return null;
  const applicant = form.List?.[0]?.EmpName ?? grouped?.[0]?.EmpName ?? form.EmpName;
  if (applicant && text(applicant) !== item.applicant) return unavailable();
  const data = grouped?.[0] ?? form;
  const reason = notes.reason && raw(data.Reason);
  const leave = item.native.formType === leaveType;
  const headerDetail = notes.header?.List?.[0]?.Detail?.[0];
  const description = notes.description && (leave
    ? raw(data.ReasonDetail) || raw(form.ReasonDetail) || raw(headerDetail?.ReasonDetail)
    : raw(data.Remark));
  if (reason) item.detailReason = reason;
  // Preserve a verified empty field, but never treat a missing field or failed read as blank.
  const explicitBlank = notes.description && leave &&
    [data, form, notes.header, headerDetail].some(row =>
      row?.ReasonDetail === null || (typeof row?.ReasonDetail === 'string' && !row.ReasonDetail.trim()));
  if (description || explicitBlank) item.detailDescription = description || '';
  return item;
}

async function readApprovalSnapshot(request, { includeExceptionTimes = true, includeDetails = includeExceptionTimes,
  allowPartial = false, formTypes, deadline = Date.now() + 15_000 } = {}) {
  const read = approvalsRead(request, deadline);
  const types = await read({ op: 'approval-types' });
  if (types?.ok !== true || !Array.isArray(types.data) || !types.data.length) {
    return { queue: types?.error ? types : unavailable() };
  }
  if (formTypes !== undefined && (!Array.isArray(formTypes) || !formTypes.length ||
      new Set(formTypes).size !== formTypes.length ||
      !formTypes.every(type => supportedTypes.includes(type) && types.data.includes(type)))) return { queue: unavailable() };

  const pending = await collect(read, 'approval-pending', formTypes ?? types.data, {
    includeOtherTypes: allowPartial && formTypes === undefined,
  });
  if (pending.error) return { queue: pending };

  const entries = [];
  const targets = [];
  const ids = new Set();
  const work = new Set();
  for (const row of pending.rows) {
    const target = nativeTarget(row);
    if (!target || finishedState.test(text(row.ApproveState))) return { queue: unavailable() };
    const taskKeys = [target.workItemId, ...target.taskIds];
    if (taskKeys.some(key => work.has(key))) return { queue: unavailable() };
    for (const key of taskKeys) work.add(key);
    targets.push(target);

    const item = approvalItem(row, target);
    if (!item && allowPartial) continue;
    if (!item || ids.has(item.id)) return { queue: unavailable() };
    ids.add(item.id);
    entries.push({ row, item });
  }

  const missingDetails = [];
  if (includeExceptionTimes || includeDetails) {
    for (const { row, item } of entries) {
      const needsClock = includeExceptionTimes && item.native.formType === exceptionType && dayPattern.test(item.period ?? '');
      const notes = includeDetails && missingNotes(row, item);
      if (!needsClock && !notes) continue;
      const detail = await readApprovalDetail(read, item);
      const enriched = detail.error ? detail : needsClock ? readExceptionClock(detail.form, item) : readApprovalNotes(detail.form, item, notes);
      if (!enriched?.error) continue;
      if (!allowPartial || stopCodes.includes(enriched.error)) return { queue: enriched };
      missingDetails.push({ id: item.id, ...(needsClock ? { clock: true } : {}),
        ...(notes?.reason ? { reason: true } : {}), ...(notes?.description ? { description: true } : {}) });
    }
  }
  const items = entries.map(({ item }) => item);
  const unresolvedCount = pending.total - items.length;
  const complete = unresolvedCount === 0 && !missingDetails.length;
  return { targets, queue: { items, complete, total: pending.total,
    ...(complete ? {} : { unresolvedCount, missingDetails }) } };
}

export async function readApprovalApi(request, options) {
  return (await readApprovalSnapshot(request, options)).queue;
}

export async function readApprovalResultApi(request, target, { decision = 'agree', deadline = Date.now() + 15_000 } = {}) {
  if (!['agree', 'reject'].includes(decision) || !supportedTypes.includes(target?.formType) ||
      !Array.isArray(target.taskIds) || !target.taskIds.length || !target.taskIds.every(id) ||
      !id(target.processId) || !id(target.workItemId)) return unavailable();
  const rejected = decision === 'reject';
  const historyOp = rejected ? 'approval-rejection-history' : 'approval-history';
  const resultKey = rejected ? 'rejected' : 'approved';
  const validStates = rejected ? ['REJECT'] : ['ACTIVE', 'COMPLETING', 'COMPLETED'];
  const expected = new Set(target.taskIds.map(id));
  if (expected.size !== target.taskIds.length) return unavailable();
  const keys = new Set([...target.taskIds, target.workItemId].map(id));
  const relevant = other => other && [other.workItemId, ...other.taskIds].some(key => keys.has(key));
  const [{ queue, targets }, history] = await Promise.all([
    readApprovalSnapshot(request, { includeExceptionTimes: false, allowPartial: true, deadline }),
    collect(approvalsRead(request, deadline), historyOp, [target.formType]),
  ]);
  if (queue.error || history.error) return queue.error ? queue : history;
  if (targets.some(relevant)) return { ...queue, [resultKey]: false };
  const signed = new Set();
  for (const row of history.rows) {
    const other = nativeTarget(row);
    if (!other) return { ...queue, [resultKey]: false };
    if (!relevant(other)) continue;
    if (other.processId !== id(target.processId) || !validStates.includes(row.ApproveState) ||
        other.taskIds.some(key => !expected.has(key) || signed.has(key))) return { ...queue, [resultKey]: false };
    for (const key of other.taskIds) signed.add(key);
  }
  return { ...queue, [resultKey]: signed.size === expected.size };
}

// Signed history belongs to the current approver. The process may still be active downstream.
function signedTime(row) {
  const value = row.ApproveDTM || row.SignDTM || row.SignedDTM || row.AuditDTM || row.ApproveTime;
  if (/^\d{13}$/.test(text(value))) return new Date(Number(value));
  if (/^\d{4}-\d{2}-\d{2}/.test(text(value))) return new Date(text(value).replace(' ', 'T').replace(/^(\d{4}-\d{2}-\d{2})$/, '$1T00:00'));
}

function historyItem(row, target) {
  const item = approvalItem(row, target);
  if (item) return item;
  const entry = row.List?.[0]?.Detail?.[0] ?? row;
  const names = { [leaveType]: '请假', [exceptionType]: '补卡', [cancelType]: '销假' };
  return {
    native: target, applicant: text(row.EmpName || row.List?.[0]?.EmpName || entry.EmpName || row.CreateEmpName),
    title: text(row.localizedTitle || row.FormTypeName) || names[row.formType] || row.formType,
    period: text(entry.ExceptionDate) || leavePeriod(row) || period(row.BeginDate, row.BeginTime, row.EndDate, row.EndTime),
    description: row.formType === cancelType ? raw(row.Remark) :
      row.formType === exceptionType || row.newWorkflow || row.IsShowReasonDetail === 'Y' ? raw(entry.ReasonDetail) : '',
  };
}

export function historyMonth(date = new Date()) {
  return date.getFullYear() * 12 + date.getMonth();
}

export async function readMonthlyApprovals(request, {
  deadline = Date.now() + 35_000, now = new Date(), cursor, onPage,
} = {}) {
  const month = historyMonth(now);
  const changed = { error: 'HISTORY_CHANGED', message: '月份或登录账号已变化，请刷新已处理记录。' };
  if (cursor && cursor.month !== month) return changed;
  const query = approvalsRead(request, deadline);
  // Retry just the affected list request, never a login failure or an inconsistent page.
  const listRead = async command => {
    const result = await query(command);
    if (result?.error !== 'UNAVAILABLE' || Date.now() + 500 >= deadline) return result;
    await new Promise(resolve => setTimeout(resolve, 500));
    return query(command);
  };
  let formTypes = cursor?.formTypes;
  if (!formTypes) {
    const types = await listRead({ op: 'approval-types' });
    if (!types?.ok || !Array.isArray(types.data) || !types.data.length) return types?.error ? types : unavailable();
    formTypes = types.data;
  }

  let approver = cursor?.approver;
  const read = async command => {
    const result = await (command.op === 'monthly-detail' ? query(command) : listRead(command));
    if (result?.ok) {
      approver ??= result.approver;
      if (result.approver !== approver) return changed;
    }
    return result;
  };
  // Stage both streams together. Failed reads must leave both cursors retryable.
  const seen = new Set(cursor?.seen);
  const streams = cursor?.streams ?? [{ op: 'monthly-approved' }, { op: 'monthly-rejected' }];
  const lists = await Promise.all(streams.map(stream => readPage(read, formTypes, stream, seen, true)));
  const failed = lists.find(list => ['LOGIN_REQUIRED', 'HISTORY_CHANGED'].includes(list.error)) ?? lists.find(list => list.error);
  if (failed) return failed;
  const remaining = lists.map(list => list.next).filter(Boolean);
  const next = remaining.length ? { month, approver, formTypes, streams: remaining, seen } : null;
  const items = [];
  const details = [];
  for (const [index, list] of lists.entries()) {
    for (const row of list.rows) {
      const time = signedTime(row);
      // The server filters by decision date. ApplyDTM can predate this month and is only a cursor.
      if (Number.isFinite(time?.getTime()) && historyMonth(time) !== month) continue;
      const target = { formType: row.formType, processId: id(row.ProcessId), workItemId: id(row.WorkItemId) };
      const item = historyItem(row, target);
      item.decision = streams[index].op === 'monthly-approved' ? 'agree' : 'reject';
      item.signedAt = time?.getTime() || 0;
      items.push(item);
      if (row.formType === exceptionType && dayPattern.test(item.period)) {
        readExceptionClock({ data: [row.List?.[0]?.Detail?.[0] ?? row] }, item);
        if (!item.exceptionTime) details.push({ item, clock: true });
      } else if (!item.description) {
        const notes = missingNotes(row, item);
        if (!notes) continue;
        if (notes.description && row.formType === leaveType && !row.multipleLeaveEntries) {
          item.description = raw(row.List?.[0]?.Detail?.[0]?.ReasonDetail);
        }
        if (!item.description) details.push({ item, notes });
      }
    }
  }
  items.sort((a, b) => b.signedAt - a.signedAt);
  const page = { month, approver, items, next, incomplete: false };
  if (details.length) onPage?.(page);
  for (let i = 0; i < details.length; i += 4) {
    const results = await Promise.all(details.slice(i, i + 4).map(async ({ item, clock, notes }) => {
      const result = await readApprovalDetail(read, item, 'monthly-detail');
      if (result.error) return result;
      try {
        return clock ? readExceptionClock(result.form, item) : readApprovalNotes(result.form, item, notes);
      } catch {
        // A malformed optional detail must not stop the rest of this month's history.
        return unavailable();
      }
    }));
    const stopped = results.find(result => stopCodes.includes(result?.error) || result?.error === 'HISTORY_CHANGED');
    if (stopped) return stopped;
    if (results.some(result => result?.error)) page.incomplete = true;
    if (Date.now() >= deadline) { page.incomplete = true; break; }
  }
  return page;
}
