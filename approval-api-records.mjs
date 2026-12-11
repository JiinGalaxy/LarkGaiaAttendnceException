const leaveFormType = 'PROCESSLEAVEFORM';
const knownLeaveTitles = ['leave request form', '请假申请单'];

const text = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() :
  Number.isSafeInteger(value) ? String(value) : '';
const longText = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
const idKey = value => typeof value === 'string' && /^[^\s,\u0000-\u001f\u007f-\u009f]+$/.test(value) ? value :
  Number.isSafeInteger(value) && value > 0 ? String(value) : '';

function leaveTitle(record, settings) {
  const title = text(record?.title);
  const separator = title.indexOf(' - ');
  const base = separator === -1 ? title : title.slice(0, separator);
  const supported = knownLeaveTitles.includes(base.toLowerCase()) ||
    (base && base === text(settings?.leaveTitle));
  return supported ? { suffix: separator === -1 ? '' : title.slice(separator + 3) } : null;
}

export function isOrdinaryLeave(record, settings) {
  return Boolean(leaveTitle(record, settings));
}

function taskIds(row, isNewWorkflow) {
  if (!idKey(row?.WorkItemId)) return null;
  if (!isNewWorkflow || row.PriIdInfos == null || row.PriIdInfos === '') return [row.WorkItemId];
  if (typeof row.PriIdInfos !== 'string') return null;
  const ids = row.PriIdInfos.split(',');
  return ids.every(idKey) ? [...new Set(ids)] : null;
}

function reviewedNumber(record) {
  try {
    const parts = JSON.parse(record.id);
    if (Array.isArray(parts) && parts.length === 4 && parts.every(part => typeof part === 'string') &&
      text(parts[0]) === text(record.title) && text(parts[1]) === text(record.applicant) &&
      text(parts[3]) === text(record.period)) return text(parts[2]);
  } catch { /* Unknown identifier format. */ }
  return null;
}

function leavePeriod(row, settings) {
  const startDate = text(row.StartDate);
  const endDate = text(row.EndDate);
  const mode = row.LeaveMode;
  if (!startDate) return '';
  if (settings.isEnableTimeWhenHalfDayLeave === false && ['1', '2'].includes(mode)) return startDate;
  if (!endDate) return '';
  if (['9', '10', '11'].includes(mode)) return `${startDate} 至 ${endDate}`;
  const startTime = text(row.StartTime);
  const endTime = text(row.EndTime);
  return startTime && endTime ? `${startDate} ${startTime} 至 ${endDate} ${endTime}` : '';
}

function matchesIdentity(row, record, suffix, number, settings) {
  if (row?.formType !== leaveFormType || !idKey(row.ProcessId) ||
      /^(?:COMPLETED|REJECT|CANCEL|SKIP|AUTOCOMPLETED|FORCECOMPLETED)$/i.test(text(row.ApproveState))) return false;
  const grouped = settings.isNewWorkflow && Number(row.subFormCount) > 1;
  const applicant = grouped ? row.CreateEmpName : settings.isNewWorkflow ? row.List?.[0]?.EmpName : row.EmpName;
  if (text(applicant) !== text(record.applicant) ||
    (record.employeeNumber && text(row.employeeId) !== text(record.employeeNumber)) ||
    (number && text(row.FormNumber) !== number)) return false;
  if (grouped) return !!number && !suffix && !text(record.period);

  const leaveName = text(settings.isNewWorkflow ? row.DisplayLeaveName : row.LeaveName);
  const period = leavePeriod(row, settings);
  return Boolean(leaveName && suffix === leaveName && period && text(record.period) === period);
}

function matchesReviewedNotes(row, record, settings) {
  const grouped = settings.isNewWorkflow && Number(row.subFormCount) > 1;
  if (grouped) return record.reason === undefined && record.description === undefined;
  if ((record.reason !== undefined || settings.isNewWorkflow || row.IsShowReason === 'Y') &&
    text(record.reason) !== text(row.Reason)) return false;
  return !(record.description !== undefined || settings.isNewWorkflow || row.IsShowReasonDetail === 'Y') ||
    longText(record.description) === longText(row.ReasonDetail);
}

function rowKeys(row, isNewWorkflow) {
  return [idKey(row?.WorkItemId), ...(taskIds(row, isNewWorkflow) ?? []).map(idKey)].filter(Boolean);
}

export function matchPendingLeave(record, rows, settings) {
  const parts = leaveTitle(record, settings);
  if (!parts || !text(record.applicant) || !Array.isArray(rows) || typeof settings?.isNewWorkflow !== 'boolean') return null;
  const number = reviewedNumber(record);
  if (number === null) return null;
  const matches = rows.filter(row => matchesIdentity(row, record, parts.suffix, number, settings));
  if (matches.length !== 1) return null;
  const [row] = matches;
  const ids = taskIds(row, settings.isNewWorkflow);
  if (!ids || !matchesReviewedNotes(row, record, settings)) return null;
  const keys = new Set(rowKeys(row, settings.isNewWorkflow));
  if (rows.some(other => other !== row && rowKeys(other, settings.isNewWorkflow).some(key => keys.has(key)))) return null;
  const formNumber = text(row.FormNumber);
  return { processId: row.ProcessId, workItemId: row.WorkItemId, taskIds: ids, isNewWorkflow: settings.isNewWorkflow,
    ...(formNumber ? { formNumber } : {}) };
}

function validTarget(target) {
  return idKey(target?.processId) && idKey(target.workItemId) && typeof target.isNewWorkflow === 'boolean' &&
    Array.isArray(target.taskIds) && target.taskIds.length > 0 && target.taskIds.every(idKey) &&
    new Set(target.taskIds.map(idKey)).size === target.taskIds.length &&
    (target.isNewWorkflow || target.taskIds.length === 1 && idKey(target.taskIds[0]) === idKey(target.workItemId));
}

function relevantTasks(target) {
  const keys = new Set([target.workItemId, ...target.taskIds].map(idKey));
  const processId = idKey(target.processId);
  return row => rowKeys(row, target.isNewWorkflow).some(key => keys.has(key)) ||
    (idKey(row?.ProcessId) === processId && !taskIds(row, target.isNewWorkflow));
}

// Use the official Completed or Reject history filter for this approver.
export function hasVerifiedApproval(target, signedHistoryRows, pendingRows, decision = 'agree') {
  if (!validTarget(target) || !Array.isArray(signedHistoryRows) || !Array.isArray(pendingRows) ||
      !['agree', 'reject'].includes(decision)) return false;
  const signedStates = ['ACTIVE', 'COMPLETING', decision === 'reject' ? 'REJECT' : 'COMPLETED'];
  const expected = new Set(target.taskIds.map(idKey));
  const processId = idKey(target.processId);
  const isRelevant = relevantTasks(target);
  if (pendingRows.some(isRelevant)) return false;

  const verified = new Set();
  for (const row of signedHistoryRows.filter(isRelevant)) {
    const ids = taskIds(row, target.isNewWorkflow)?.map(idKey);
    // ApproveState reflects the entire workflow, which can still await another approver.
    if (!ids || row.formType !== leaveFormType || idKey(row.ProcessId) !== processId ||
        !signedStates.includes(row.ApproveState)) return false;
    for (const id of ids) {
      if (!expected.has(id) || verified.has(id)) return false;
      verified.add(id);
    }
  }
  return verified.size === expected.size;
}

export function approvalBody(target, opinion, decision = 'agree') {
  if (!validTarget(target) || typeof opinion !== 'string' || opinion.length > 200 ||
      !['agree', 'reject'].includes(decision) || (decision === 'reject' && !opinion.trim())) return null;
  const approvals = target.taskIds.map(WorkItemId => ({
    WorkItemId, Comment: opinion, SignType: decision === 'reject' ? 'R' : 'A',
    OTType: false, OTParams: null, ProcessHisApproversId: null,
  }));
  return {
    SignFormInfosByNewWorkFlow: target.isNewWorkflow ? approvals : null,
    SignFormInfosByOldWorkFlow: target.isNewWorkflow ? null : approvals,
  };
}
