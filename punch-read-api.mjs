import { personalWorkItemId } from './personal-forms-api.mjs';
import { STATUS_LABELS } from './we-time-model.mjs';

const punchFormType = 'ExceptionHandlingprocess';
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const clockPattern = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,3})?)?$/;
const stampPattern = /^(\d{4}-\d{2}-\d{2})[ T](.+)$/;

function calendarDate(value) {
  if (typeof value !== 'string' || !dayPattern.test(value)) return undefined;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : undefined;
}

function exactClock(value) {
  const match = typeof value === 'string' && value.match(clockPattern);
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : undefined;
}

function occurrenceDate(value) {
  const stamp = typeof value === 'string' && value.match(stampPattern);
  return stamp && exactClock(stamp[2]) ? calendarDate(stamp[1]) : calendarDate(value);
}

function correctedTime(value, date) {
  const stamp = typeof value === 'string' && value.match(stampPattern);
  return stamp ? (stamp[1] === date ? exactClock(stamp[2]) : undefined) : exactClock(value);
}

function formId(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[A-Za-z0-9_.{}=-]{1,200}$/.test(value) &&
      !/^(?:null|undefined)$/i.test(value)) return value;
}

function candidateRange(candidate) {
  if (Array.isArray(candidate?.dates) && candidate.dates.length && candidate.dates.every(calendarDate)) {
    const dates = [...candidate.dates].sort();
    return [dates[0], dates.at(-1)];
  }
  const start = occurrenceDate(candidate?.startDate);
  const end = occurrenceDate(candidate?.endDate);
  if (start && end && start <= end) return [start, end];
  const single = occurrenceDate(candidate?.date);
  return single ? [single, single] : undefined;
}

function within(date, range) {
  return !range || (range[0] <= date && date <= range[1]);
}

function detailRows(result, processId, workItemId) {
  const detail = result?.ok === true && result.data?.formDetail;
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return [];
  const type = detail.formType ?? detail.FormType;
  if (type && type !== punchFormType) return [];
  if (detail.ProcessId != null && detail.ProcessId !== '' && formId(detail.ProcessId) !== processId) return [];
  if (workItemId && detail.WorkItemId != null && detail.WorkItemId !== '' && personalWorkItemId(detail.WorkItemId, processId) !== workItemId) return [];
  if (Array.isArray(detail.List) && detail.List.length) {
    return detail.List.flatMap(group => Array.isArray(group?.Detail) && group.Detail.length ? group.Detail : [null]);
  }
  return Array.isArray(detail.data) ? detail.data : [];
}

function punchDirection(name) {
  if (typeof name !== 'string') return undefined;
  const value = name.trim();
  if (/^(?:arrival|上班未[刷打]卡(?:\s*Card Unread)?|(?:Clock[- ]in|In) (?:Card Unread|Missing Punch)|Missing Clock[- ]in)$/i.test(value)) return 'arrival';
  if (/^(?:departure|下班未[刷打]卡(?:\s*Card Unread)?|(?:Clock[- ]out|Out) (?:Card Unread|Missing Punch)|Missing Clock[- ]out)$/i.test(value)) return 'departure';
}

function detailText(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text && !/^[-–—]+$/.test(text) ? text : undefined;
}

async function readDetail(request, command, deadline) {
  let timer;
  try {
    if (!Number.isFinite(deadline)) return await request(command);
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    return await Promise.race([
      request(command), new Promise(resolve => { timer = setTimeout(resolve, Math.min(remaining, 2 ** 31 - 1)); }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function readPunchRecordsApi(request, candidates, { dates, forDisplay = false, deadline } = {}) {
  const punchForms = [];
  if (!Array.isArray(dates) || !dates.every(calendarDate) || !Array.isArray(candidates) || typeof request !== 'function') {
    return { punchForms, complete: false, completeDates: [] };
  }
  const requested = [...new Set(dates)];
  const wantedDates = new Set(requested);
  const completeDates = new Set(requested);
  const seen = new Map();
  const expired = () => Number.isFinite(deadline) && Date.now() >= deadline;
  const markIncomplete = affected => affected.forEach(date => completeDates.delete(date));

  for (const candidate of candidates) {
    const { status, reason: headReason, description: headDescription, createdAt, sourceOrder } = candidate ?? {};
    if (!forDisplay && (status === 'CANCEL' || status === 'REJECT')) continue;
    const range = candidateRange(candidate);
    const relevant = requested.filter(date => within(date, range));
    if (!relevant.length) continue;
    const processId = formId(candidate?.processId);
    const workItemId = personalWorkItemId(candidate?.workItemId, processId);
    if (!processId || !Object.hasOwn(STATUS_LABELS, status) || expired()) {
      markIncomplete(relevant);
      continue;
    }

    const command = { op: 'punch-detail', processId, ...(workItemId ? { workItemId } : {}) };
    const response = await readDetail(request, command, deadline);
    const rows = detailRows(response, processId, workItemId);
    if (!rows.length || expired()) {
      markIncomplete(relevant);
      continue;
    }

    const headDirection = punchDirection(candidate.direction);
    for (const row of rows) {
      const date = occurrenceDate(row?.ExceptionDate);
      if (!date || !within(date, range)) {
        markIncomplete(relevant);
        if (wantedDates.has(date)) completeDates.delete(date);
        continue;
      }
      if (!wantedDates.has(date)) continue;
      const time = correctedTime(row.ModifiedPunchTime, date);
      const detailDirection = punchDirection(row.ExceptionName);
      if (!time || (detailDirection && headDirection && detailDirection !== headDirection)) {
        completeDates.delete(date);
        continue;
      }
      const direction = detailDirection ?? headDirection;
      const childId = formId(row.ProcessId);
      const id = rows.length === 1 ? processId :
        childId && childId !== processId ? childId : JSON.stringify([processId, date, time, direction ?? '']);
      if (seen.has(id)) {
        completeDates.delete(date);
        completeDates.delete(seen.get(id));
        continue;
      }
      seen.set(id, date);
      const reason = forDisplay && (detailText(row.Reason) ?? detailText(headReason));
      const description = forDisplay && (detailText(row.ReasonDetail) ?? detailText(headDescription));
      punchForms.push({ id, date, time, status, ...(direction ? { direction } : {}),
        ...(forDisplay && id !== processId ? { processId } : {}),
        ...(forDisplay && workItemId ? { workItemId } : {}),
        ...(Number.isFinite(createdAt) ? { createdAt } : Number.isSafeInteger(sourceOrder) ? { sourceOrder } : {}),
        ...(reason ? { reason } : {}), ...(description ? { description } : {}) });
    }
  }

  return { punchForms, complete: completeDates.size === requested.length, completeDates: [...completeDates] };
}
