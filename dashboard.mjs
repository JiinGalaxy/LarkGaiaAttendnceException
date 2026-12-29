import { getTenantSettings, resolveTenantSettings, tenantSettingsKey } from './tenant-settings.mjs';
import { readWeTimePage } from './h5-reader.mjs';
import { estimatePeriod, readTransferEstimate } from './transfer-estimate.mjs';
import { attendanceReadRequest } from './attendance-read-transport.mjs';
import { readExceptionsApi } from './exception-read-api.mjs';
import { readPersonalFormsApi } from './personal-forms-api.mjs';
import { readPunchRecordsApi } from './punch-read-api.mjs';
import { stageApplication } from './apply-page.mjs';
import { leaveApiRequest } from './leave-api-transport.mjs';
import { stagePunchCorrection } from './punch-correction-page.mjs';
import { punchSubmitApi } from './punch-submit-api.mjs';
import { stageWithdrawal } from './withdraw-page.mjs';
import { withdrawLeaveApi } from './withdraw-api-transport.mjs';
import {
  checkSourceSession, findSource, hasSourceAccess, openLogin, refreshSleepingSource, requestSourceAccess, returnAfterLogin, runInSource,
  waitForSourceResult, watchSourceMessages,
} from './source-session.mjs';
import { createProgressCard, element } from './progress-card.mjs';
import {
  buildAttendanceRows, findLeaveConflicts, hasCalendarSlotException, hasCalendarSlotLeave, hasPendingLeaveForPunch, leaveDescription,
  attendanceTime, calendarPagePeriod, defaultLateTransferLimit, lateTransferLimits, planCalendarLeavePeriod, planFutureLeave,
  planLateTransfers, planLeavePeriod,
  punchActionTimes, punchCorrectionTimes, punchFormsAt, punchFormsForRow, isEffectivePunch, isPendingLeave, sortProcessingForms, STATUS_LABELS,
} from './we-time-model.mjs';
import { createApprovalPanel } from './approval-panel.mjs';
import { mountTransferSettings, readTransferRules, reviewTransferReasons } from './transfer-reasons.mjs';
import { createAttendanceCalendar } from './attendance-calendar.mjs';
import { createBridgeWeather } from './bridge-weather.mjs';
import { mountExtensionUpdate } from './extension-update.mjs';

const byId = id => document.getElementById(id);
const views = ['attendance', 'approval'];
const tabs = views.map(view => byId(view + '-tab'));
const ui = {
  workbenchTabs: byId('workbench-tabs'),
  workbenchTheme: byId('workbench-theme'),
  backgroundMotion: byId('background-motion'),
  refresh: byId('refresh'),
  futureLeave: byId('future-leave'),
  futureStart: byId('future-leave-start'),
  futureEnd: byId('future-leave-end'),
  calendarCurrent: byId('calendar-current'),
  calendarPrev: byId('calendar-prev'),
  calendarNext: byId('calendar-next'),
  estimate: byId('estimate-transfer'),
  estimateDialog: byId('estimate-dialog'),
  connect: byId('connect'),
  period: byId('period'),
  notice: byId('notice'),
  workbench: byId('workbench'),
  count: byId('result-count'),
  table: byId('table-area'),
  rows: byId('rows'),
  attendanceList: byId('attendance-list'),
  attendanceCalendar: byId('attendance-calendar'),
  calendarRows: byId('calendar-rows'),
  empty: byId('empty'),
  inspector: byId('document-inspector'),
  inspectorValues: byId('document-inspector-values'),
  inspectorClose: byId('document-inspector-close'),
  selectAll: byId('leave-select-all'),
  calendarSelectAll: byId('calendar-leave-select-all'),
  batchCount: byId('leave-batch-count'),
  batchKind: byId('leave-batch-kind'),
  batchDescription: byId('batch-leave-description'),
  batchStart: byId('leave-batch-start'),
  autoStart: byId('leave-auto-start'),
  autoLimit: byId('leave-auto-limit'),
  calendarBatchTitle: byId('calendar-batch-title'),
  calendarBatchDialog: byId('calendar-batch-dialog'),
  calendarBatchSummary: byId('calendar-batch-summary'),
  calendarBatchCancel: byId('calendar-batch-cancel'),
  calendarBatchConfirm: byId('calendar-batch-confirm'),
  batchPanel: byId('leave-queue'),
  batchStatus: byId('leave-queue-status'),
  batchDetail: byId('leave-queue-detail'),
  batchEntries: byId('leave-queue-entries'),
  batchStop: byId('leave-queue-stop'),
  dialog: byId('action-dialog'),
  actionForm: byId('action-form'),
  actionTitle: byId('action-title'),
  actionDetail: byId('action-detail'),
  actionPlanned: byId('action-planned-period'),
  punchDetails: byId('punch-details'),
  punchDate: byId('punch-date'),
  punchTime: byId('punch-time'),
  punchReason: byId('punch-reason'),
  punchDescriptionField: byId('punch-description-field'),
  punchDescription: byId('punch-description'),
  kindChoice: byId('kind-choice'),
  calendarLeaveTimes: byId('calendar-leave-times'),
  calendarLeaveStart: byId('calendar-leave-start'),
  calendarLeaveEnd: byId('calendar-leave-end'),
  leavePreset: byId('leave-preset'),
  leaveDescriptionField: byId('leave-description-field'),
  leaveDescription: byId('leave-description'),
  actionHelp: byId('action-help'),
  confirm: byId('confirm-action'),
  dismiss: byId('dismiss-action'),
};

const sources = new URLSearchParams(location.search).getAll('source');
const validSource = sources.length === 1 && /^[1-9]\d*$/.test(sources[0]) && Number.isSafeInteger(Number(sources[0]));
const connectMessage = '使用飞书账号登录，查看考勤异常和审批记录。';
const loginMessage = '请在飞书页面完成认证，工作台会自动切回并读取记录。';
const verifyLoginMessage = '正在核对飞书登录状态…';
let activeView = 'attendance';
let preferredTabId = validSource ? Number(sources[0]) : null;
let connectedTabId = null;
let snapshotTabId = null;
let awaitingLogin = null;
let returningFromLogin = false;
let recheckLogin = false;
let mustSignIn = false;
let busy = false;
let tenantConfigured = false;
let requiresRefresh = false;
let pending = null;
let leaveBatchReview = null;
let attendanceSnapshot = null;
let calendarPage = 0;
let activeBatch = null;
let displayedBatch = null;
let inspectedDocumentButton = null;
const punchOutcomes = new Map();
function emptyPunchRecordView() {
  return { tabId: null, byDate: new Map(), completeDates: new Set() };
}
let punchRecordView = emptyPunchRecordView();
const selectedRows = new Set();
const batchRecheckDelays = [2_000, 5_000, 10_000];

function notify(message, tone = '', source = '') {
  ui.notice.textContent = message;
  ui.notice.dataset.tone = tone;
  ui.notice.dataset.source = source;
  ui.notice.hidden = !message;
}

function attendanceControls(selector) {
  return [...ui.rows.querySelectorAll(selector), ...ui.calendarRows.querySelectorAll(selector)];
}

function setBusy(value) {
  busy = value;
  ui.refresh.disabled = value;
  ui.estimate.disabled = value;
  ui.connect.disabled = value;
  for (const tab of tabs) tab.setAttribute('aria-disabled', String(value));
  for (const button of attendanceControls('.record-action')) {
    button.disabled = busy || requiresRefresh || button.dataset.punchLocked === 'true';
  }
  syncLeaveSelection();
  approval.syncControls();
  if (!value && awaitingLogin !== null) void finishPendingLogin();
}

function clearResults() {
  ui.estimate.hidden = true;
  ui.futureLeave.hidden = true;
  calendarPage = 0;
  snapshotTabId = null;
  attendanceSnapshot = null;
  selectedRows.clear();
  ui.workbench.hidden = true;
  ui.period.hidden = true;
  ui.rows.replaceChildren();
  calendar.clear();
  ui.count.textContent = '';
  closeDocumentInspector();
  syncLeaveSelection();
}

function notifyCurrent(message, tone = '') {
  if (activeView === 'approval') approval.notify(message, tone);
  else notify(message, tone);
}

function showConnect(message, signInRequired = false) {
  if (signInRequired) {
    mustSignIn = true;
    awaitingLogin = null;
    punchRecordView = emptyPunchRecordView();
  }
  const waiting = awaitingLogin !== null;
  ui.connect.hidden = waiting;
  ui.connect.textContent = tenantConfigured ? '飞书认证' : '设置 WE-Time';
  // Keep in-progress work visible if an existing session needs reauthentication.
  ui.connect.dataset.layout = tenantConfigured && connectedTabId === null ? 'welcome' : 'inline';
  if (waiting) return notifyCurrent(loginMessage);
  if (!tenantConfigured) return notifyCurrent('请先填写 WE-Time 企业代码和飞书应用 ID。', 'warning');
  notifyCurrent(message || connectMessage, message ? 'warning' : 'intro');
}

async function findCurrentSource({ includeDiscarded = false } = {}) {
  tenantConfigured = Boolean(await getTenantSettings());
  const source = tenantConfigured && !mustSignIn ? await findSource(preferredTabId, { includeDiscarded }) : null;
  if (!source || (awaitingLogin !== null && source.id !== awaitingLogin)) return null;
  preferredTabId = source.id;
  return source;
}

function onConnected(source) {
  if (connectedTabId !== null && connectedTabId !== source.id) {
    punchOutcomes.clear();
    punchRecordView = emptyPunchRecordView();
    clearDisplayedBatch();
    if (activeView === 'approval') clearResults();
    else approval.reset();
  }
  connectedTabId = source.id;
  awaitingLogin = null;
  mustSignIn = false;
  ui.connect.hidden = true;
}

function displayInterval(start, end, date) {
  if (!start || !end) return '异常时段待核对';
  return start.slice(0, 10) === date && end.slice(0, 10) === date
    ? `${start.slice(11)}–${end.slice(11)}`
    : `${start} 至 ${end}`;
}

function button(label, style, onClick) {
  const node = element('button', label, 'button ' + style);
  node.type = 'button';
  if (onClick) {
    node.classList.add('record-action');
    node.disabled = busy || requiresRefresh;
    node.addEventListener('click', onClick);
  }
  return node;
}

function canWithdraw(form) {
  return form.status === 'ACTIVE';
}

function statusLabel(status) {
  return Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status] : '状态待核对';
}

function closeDocumentInspector(returnFocus = false) {
  const trigger = inspectedDocumentButton;
  inspectedDocumentButton = null;
  if (ui.inspector.open) ui.inspector.close();
  ui.inspectorValues.replaceChildren();
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus && trigger.isConnected !== false) trigger.focus({ preventScroll: true });
  }
}

async function currentApprovers(form, punch) {
  const missing = '暂未获取，请在 WE-Time 核对';
  if (!isPendingLeave(form)) return STATUS_LABELS[form.status] ? '流程已结束' : missing;
  const tabId = snapshotTabId;
  if (tabId === null) return missing;
  try {
    const source = await findCurrentSource();
    if (!source || source.id !== tabId) return missing;
    const expiresAt = Date.now() + 8000;
    let target = form;
    if (!punch && !form.processId) {
      // A page-derived leave row has a list index, not an official process ID.
      const records = await readAttendance(source, { leaveOnly: true, deadline: expiresAt });
      const matches = records?.forms?.filter(row => sameLeave(row, form) && row.status === form.status);
      if (matches?.length !== 1 || snapshotTabId !== tabId) return missing;
      [target] = matches;
    }
    const processId = target.processId || (punch && target.id);
    if (!processId || Date.now() >= expiresAt) return missing;
    const query = {
      op: 'current-approvers', processId, workItemId: target.workItemId ?? '',
      formType: punch ? 'ExceptionHandlingprocess' : 'PROCESSLEAVEFORM', expiresAt,
    };
    const result = await waitForSourceResult(runInSource(source, attendanceReadRequest,
      [query], { world: 'MAIN', background: true }), expiresAt - Date.now(), () => null);
    if (!result?.ok || snapshotTabId !== tabId) return missing;
    if (result.data?.ended) return '流程已结束';
    return result.data?.names?.join('、') || missing;
  } catch {
    return missing;
  }
}

function approverField(tag, form, punch) {
  const field = element(tag, '正在查询…', 'current-approver');
  field.setAttribute('aria-live', 'polite');
  void currentApprovers(form, punch).then(value => { field.textContent = value; });
  return field;
}

function documentDetailsButton({ title, form, punch = false, time, reason, description }) {
  const trigger = button('详情', 'text-button');
  trigger.setAttribute('aria-label', '查看' + title + '详情');
  trigger.setAttribute('aria-controls', 'document-inspector');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('click', () => {
    if (ui.inspector.open) return;

    const fields = [['单据', title], ['状态', statusLabel(form.status)], ['当前审批人', approverField('dd', form, punch)], ['时间', time]];
    if (reason) fields.push(['异常原因', reason]);
    fields.push(['详细说明', description?.trim() || '—']);
    ui.inspectorValues.replaceChildren(...fields.flatMap(([label, value]) => [
      element('dt', label),
      typeof value === 'string' ? element('dd', value, label === '详细说明' ? 'inspector-note' : '') : value,
    ]));
    inspectedDocumentButton = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    ui.inspector.showModal();
  });
  return trigger;
}

const leaveMatchLabels = {
  covered: '覆盖异常时段',
  partial: '部分重叠',
  punch: '覆盖应打卡时间',
  day: '覆盖整日',
};

function processingCard(title, status, detail) {
  const item = element('li', '', 'form-card');
  const heading = element('div', '', 'form-title');
  const known = Object.hasOwn(STATUS_LABELS, status);
  heading.append(
    element('strong', title),
    element('span', statusLabel(status), known ? `status status-${status}` : 'status'),
  );
  const details = element('div', '', 'form-details');
  details.append(element('p', detail, 'form-time'));
  item.append(heading, details);
  return { item, heading, details };
}

function leaveProcessingCard(form, date) {
  const relation = leaveMatchLabels[form.relation];
  const card = processingCard(form.type, form.status, `${displayInterval(form.start, form.end, date)} · ${relation}`);
  if (canWithdraw(form)) card.details.append(button('撤销', 'text-button', () => review({ operation: 'withdraw', form })));
  card.details.append(documentDetailsButton({
    title: form.type, form, time: displayInterval(form.start, form.end), description: form.description,
  }));
  if (typeof form.description === 'string' && form.description.trim()) {
    card.item.append(element('p', `详细说明 · ${form.description}`, 'form-note'));
  }
  return card;
}

function punchProcessingCard(form) {
  const title = form.time === '09:00' ? '上班补卡申请' : '下班补卡申请';
  const card = processingCard(title, form.status, `补卡时间 ${form.time}`);
  card.details.append(documentDetailsButton({
    title, form, punch: true, time: `${form.date} ${form.time}`, reason: form.reason, description: form.description,
  }));
  if (form.reason) card.item.append(element('p', `原因「${form.reason}」`, 'form-note'));
  if (form.description) card.item.append(element('p', form.description, 'form-note'));
  return card;
}

function processingCell(row, punches, punchIncomplete, { loading, failed = false, historyId }) {
  const cell = element('td', '');
  if (loading === 'forms' || (loading === 'paging' && !row.forms.length)) {
    cell.append(element('span', failed ? '处理单据未读齐。' : '正在读取处理单据…', 'muted'));
    return cell;
  }
  if (loading === 'partial' && !row.forms.length) {
    cell.append(element('span', '处理单据未读齐。', 'muted'));
    return cell;
  }
  if (!row.forms.length && !punches.length && !punchIncomplete) {
    const message = row.start || row.scheduledPunch ? '本次读取范围内未匹配' : '待核对';
    cell.append(element('span', message, 'muted'));
    return cell;
  }
  const [latest, ...earlier] = sortProcessingForms(row.forms, punches).map(({ form, kind }) =>
    kind === 'leave' ? leaveProcessingCard(form, row.date) : punchProcessingCard(form));
  if (latest) {
    const list = element('ul', '', 'form-list');
    list.append(latest.item);
    cell.append(list);
  }
  if (earlier.length) {
    const history = element('ul', '', 'form-list form-history');
    history.id = historyId;
    history.hidden = true;
    history.append(...earlier.map(card => card.item));

    const expandLabel = `展开其他处理单据（${earlier.length} 张）`;
    const toggle = button('+', 'secondary form-expansion');
    toggle.setAttribute('aria-label', expandLabel);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', historyId);
    toggle.addEventListener('click', () => {
      const expanded = history.hidden;
      history.hidden = !expanded;
      toggle.textContent = expanded ? '-' : '+';
      toggle.setAttribute('aria-label', expanded ? '收起其他处理单据' : expandLabel);
      toggle.setAttribute('aria-expanded', String(expanded));
      if (!expanded && inspectedDocumentButton && history.contains(inspectedDocumentButton)) closeDocumentInspector();
    });
    latest.heading.append(toggle);
    cell.append(history);
  }
  if (punchIncomplete && loading !== 'paging') cell.append(element('p',
    loading === 'punches' && !failed ? '正在读取补卡记录…' : '补卡记录未读齐。', 'muted punch-read-warning'));
  return cell;
}

function applyCell(row, tabId, forms, conflict) {
  const cell = element('td', '', 'row-actions');
  const canApply = row.canApply && !conflict;
  const apply = canApply
    ? button('请假', 'secondary compact', () => review({ operation: 'apply', row }))
    : button('请假', 'secondary compact');
  if (!canApply) {
    apply.disabled = true;
    const hasActiveLeave = row.forms.some(form => form.status !== 'CANCEL' && form.status !== 'REJECT');
    const reason = conflict || (hasActiveLeave ? '已有匹配的请假单'
      : row.pairedDeparture ? '整班请假见上班缺卡行' : '异常时段待核对');
    apply.title = reason;
    apply.setAttribute('aria-label', '请假不可用，' + reason);
    cell.append(apply, element('span', reason, 'muted'));
  } else {
    cell.append(apply);
  }
  for (const time of punchActionTimes(row, forms)) cell.append(createPunchAction(row, time, tabId));
  return cell;
}

function createPunchAction(row, time, tabId, label = '打卡异常申请', { calendarSlot = false } = {}) {
  const action = button(`${label} ${time}`, 'secondary compact punch-correction-action',
    () => review({ operation: 'punch', row, time, tabId, calendarSlot: calendarSlot ? { date: row.date, time } : undefined }));
  const { blocked, label: stateLabel } = punchSlotState(tabId, row.date, time);
  if (blocked) {
    action.textContent = `${stateLabel} ${time}`;
    action.dataset.punchLocked = 'true';
    action.disabled = true;
  }
  action.setAttribute('aria-label', `${row.date} ${action.textContent}`);
  return action;
}

function punchKey(tabId, date, time) {
  return [tabId, date, time].join(' ');
}

// Workbench tabs share this short hold while the official list is catching up.
function recentPunchWrite(key, change) {
  try {
    const storage = window.localStorage;
    const storageKey = 'we-time-punch-write-holds';
    const saved = JSON.parse(storage.getItem(storageKey) || '{}');
    const now = Date.now();
    const holds = Object.fromEntries(Object.entries(saved).filter(([, expiresAt]) =>
      Number.isSafeInteger(expiresAt) && expiresAt > now));
    if (change === 'start') holds[key] = now + 180_000;
    if (change === 'clear') delete holds[key];
    if (change || Object.keys(holds).length !== Object.keys(saved).length) {
      if (Object.keys(holds).length) storage.setItem(storageKey, JSON.stringify(holds));
      else storage.removeItem(storageKey);
    }
    return Object.hasOwn(holds, key);
  } catch {
    return false;
  }
}

function matchingPunch(records, date, time, direction) {
  return punchFormsAt(records, date, time, direction).filter(isEffectivePunch);
}

// All workbench views and write preflights use the same official slot, including
// history hidden behind the list's expand button. A local receipt can precede it.
function punchSlotState(tabId, date, time, direction) {
  const view = punchRecordView.tabId === tabId ? punchRecordView : null;
  const forms = punchFormsAt(view?.byDate.get(date), date, time, direction);
  const active = forms.find(isEffectivePunch);
  const key = punchKey(tabId, date, time);
  const outcome = punchOutcomes.get(key);
  const waiting = !active && (outcome || recentPunchWrite(key));
  const incomplete = !view?.completeDates.has(date);
  const blocked = Boolean(active || waiting || incomplete);
  const label = outcome?.label || (active ? '补卡' + statusLabel(active.status)
    : waiting ? '等待补卡回执' : incomplete ? '补卡记录未读齐' : '');
  return { forms, active, blocked, label };
}

function correctionConflict(tabId, row, slot) {
  const date = slot?.date ?? row.date;
  const times = row?.shiftLeave || slot?.fullShift ? ['09:00', '18:00']
    : slot ? [slot.time] : punchCorrectionTimes(row);
  for (const time of times) {
    const state = punchSlotState(tabId, date, time);
    if (state.blocked) return state.active ? '已有审核中或已通过的补卡申请' : state.label;
  }
  return '';
}

async function readPunchRecords(source, date, deadline, { includeLeaveForms = false } = {}) {
  const result = await beforeDeadline(readAttendance(source, {
    punchOnly: true, punchDate: date, refreshForms: true, deadline,
    ...(includeLeaveForms ? { includeLeaveForms: true } : {}),
  }, { allowInactiveRead: true }), deadline, '读取 WE-Time 补卡申请超时。');
  if (result?.error || !Array.isArray(result?.punchForms)) {
    throw new Error(result?.message || '无法读取 WE-Time 补卡申请。');
  }
  rememberActivePunchRead(source.id, date, result);
  return result;
}

function storePunchRecordView(tabId, result) {
  const byDate = new Map();
  for (const form of Array.isArray(result.punchForms) ? result.punchForms : []) {
    const forms = byDate.get(form.date) ?? [];
    forms.push(form);
    byDate.set(form.date, forms);
  }
  const dates = new Set(result.exceptions.map(exception => exception.date));
  const completeDates = !Array.isArray(result.punchForms) ? new Set() : result.punchComplete === true ? dates
    : new Set(Array.isArray(result.punchCompleteDates) ? result.punchCompleteDates : []);
  if (punchRecordView.tabId === tabId) {
    for (const date of dates) {
      if (completeDates.has(date)) continue;
      const previous = punchRecordView.byDate.get(date) ?? [];
      if (previous.length) byDate.set(date, mergePunchRecords(previous, byDate.get(date) ?? []));
    }
  }
  // Once a fresh complete read supersedes a verified receipt, the official
  // status wins. In particular cancellation must restore the slot's actions.
  for (const date of completeDates) {
    for (const time of ['09:00', '18:00']) {
      const key = punchKey(tabId, date, time);
      const outcome = punchOutcomes.get(key);
      if (!outcome) continue;
      if (matchingPunch(byDate.get(date), date, time).length) recentPunchWrite(key, 'clear');
      if (outcome.confirmed || !outcome.prior || !recentPunchWrite(key)) punchOutcomes.delete(key);
    }
  }
  punchRecordView = { tabId, byDate, completeDates };
}

function mergePunchRecords(previous, current) {
  const byId = new Map(previous.map(form => [form.id, form]));
  for (const form of current) byId.set(form.id, { ...byId.get(form.id), ...form });
  return [...byId.values()];
}

function rememberActivePunchRead(tabId, date, result) {
  if (punchRecordView.tabId !== tabId) return;
  const { byDate, completeDates } = punchRecordView;
  const previous = byDate.get(date) ?? [];
  const newIds = new Set(result.punchForms.map(form => form.id));
  // The targeted duplicate check omits closed forms and may omit reasons and descriptions.
  const retained = result.complete === true
    ? previous.filter(form => newIds.has(form.id) || form.status === 'REJECT' || form.status === 'CANCEL')
    : previous;
  byDate.set(date, mergePunchRecords(retained, result.punchForms));
  if (result.complete !== true || retained.length !== previous.length) completeDates.delete(date);
}

async function confirmPunchRecord(source, date, time, prior) {
  const deadline = Date.now() + 25_000;
  for (const delay of [0, 500, 1_500]) {
    if (Date.now() + delay >= deadline) break;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      if (await readNewPunch(source, { date, time, prior }, deadline)) return true;
    } catch {
      // The next official read may succeed after the source tab finishes submitting.
    }
  }
  return false;
}

async function readNewPunch(source, { date, time, prior }, deadline) {
  const current = await readPunchRecords(source, date, deadline);
  const appeared = matchingPunch(current.punchForms, date, time).filter(form => !prior.has(form.id));
  return current.complete === true && appeared.length === 1;
}

function recordConfirmedPunch(key) {
  recentPunchWrite(key, 'clear');
  punchOutcomes.set(key, { label: '补卡已提交' });
}

async function reconcilePunchRefresh(source, snapshot) {
  const pending = [...punchOutcomes.values()].filter(entry =>
    entry.label === '补卡结果未确认' && entry.tabId === source.id && entry.prior);
  const deadline = Date.now() + 15_000;
  const confirmed = [];
  for (const entry of pending) {
    if (Date.now() >= deadline) break;
    try {
      if (await readNewPunch(source, entry, deadline)) {
        recordConfirmedPunch(entry.key);
        confirmed.push(`${entry.date} ${entry.time}`);
      }
    } catch {
      // The read-only timers may check the same item again.
    }
  }
  if (confirmed.length) {
    showResults(snapshot, source.id);
    notify(`${confirmed.join('、')} 的补卡申请已提交。`);
  }
}

function schedulePunchRecheck(source, submission, index = 0) {
  const { key, date, time } = submission;
  const delay = batchRecheckDelays[index];
  if (delay === undefined || punchOutcomes.get(key) !== submission) return;
  window.setTimeout(async () => {
    if (punchOutcomes.get(key) !== submission) return;
    if (!busy && !ui.dialog.open && !mustSignIn && activeView === 'attendance' &&
        snapshotTabId === source.id && attendanceSnapshot) {
      const snapshot = attendanceSnapshot;
      setBusy(true);
      try {
        let confirmed = submission.confirmed;
        if (!confirmed) {
          try {
            confirmed = await readNewPunch(source, submission, Date.now() + 15_000);
          } catch {
            // An official receipt may already have confirmed the submission.
          }
        }
        if (confirmed || submission.accepted) {
          submission.confirmed = confirmed;
          submission.label = '补卡已提交';
          if (confirmed) recentPunchWrite(key, 'clear');
          const refreshed = await publishVerifiedAttendance(source, snapshot);
          if (refreshed && confirmed) recordConfirmedPunch(key);
          notify(`${date} ${time} 的补卡申请已提交。` + (refreshed ? '' : '异常列表暂未更新。'));
          if (refreshed) return;
        }
      } catch {
        // A later read can confirm the application. This timer never submits it.
      } finally {
        setBusy(false);
      }
    }
    schedulePunchRecheck(source, submission, index + 1);
  }, delay);
}

function punchLeaveConflict(row, time, forms, slot) {
  if (slot) return hasCalendarSlotLeave(slot, forms) ? '已有审核中或已通过的请假单' : '';
  return hasPendingLeaveForPunch(row, time, forms) ? '已有审核中的请假单' : '';
}

async function dispatchPunch(source, { row, time, description, calendarSlot }, onDispatch) {
  const { date } = row;
  const tabId = source.id;
  const key = punchKey(tabId, date, time);
  const before = await readPunchRecords(source, date, Date.now() + 25_000, { includeLeaveForms: true });
  if (!Array.isArray(before.forms)) return { message: '未能核对该时段的请假单，请刷新后重试。' };
  const conflict = punchLeaveConflict(row, time, before.forms, calendarSlot);
  if (conflict) {
    return {
      state: 'leave-pending', forms: before.forms, formCount: before.formCount,
      message: `${date} ${time} 所在时段${conflict}。`,
    };
  }
  if (matchingPunch(before.punchForms, date, time).length) {
    recentPunchWrite(key, 'clear');
    punchOutcomes.set(key, { label: '已有补卡申请' });
    return { state: 'existing', message: `${date} ${time} 已有补卡申请。` };
  }
  if (before.complete !== true) return { message: before.message || '未读齐补卡记录，请稍后重试。' };
  if (recentPunchWrite(key)) return { message: '这笔补卡申请刚刚由工作台处理，正在等待 WE-Time 更新记录。' };

  const expiresAt = Date.now() + 44_000;
  const prior = new Set(before.punchForms.map(form => form.id));
  const submission = { key, tabId, date, time, prior, accepted: false, confirmed: false, label: '补卡结果未确认' };
  onDispatch();
  recentPunchWrite(key, 'start');
  let receipt;
  try {
    const action = { date, time, description, submit: true, expiresAt };
    receipt = await beforeDeadline(sendAttendanceWrite(source, punchSubmitApi, stagePunchCorrection, action),
      expiresAt + 1_000, '等待 WE-Time 提交回执超时。');
  } catch (error) {
    if (error?.code === 'SOURCE_UNAVAILABLE' || error?.code === 'WORKBENCH_INACTIVE') {
      recentPunchWrite(key, 'clear');
      return { message: error.message };
    }
    receipt = { submissionAttempted: true, message: '未收到提交回执。' };
  }
  const accepted = receipt?.ok === true && receipt.submitted === true;
  if (!accepted && (receipt?.submissionAttempted !== true || receipt?.submissionRejected === true)) {
    recentPunchWrite(key, 'clear');
    return { message: receipt?.message || 'WE-Time 未提交本次补卡申请。' };
  }
  if (accepted) {
    submission.accepted = true;
    submission.label = '补卡已提交';
  }
  punchOutcomes.set(key, submission);
  return { submission, message: receipt?.message };
}

async function submitPunchCorrection({ row, time, tabId, calendarSlot }) {
  if (!ui.dialog.open) return;
  if (snapshotTabId !== tabId || !attendanceSnapshot?.rows.includes(row) || !punchCorrectionTimes(row).includes(time)) {
    ui.actionHelp.textContent = '这条异常已变化。请返回列表重新选择。';
    ui.confirm.disabled = true;
    return;
  }
  const conflict = punchLeaveConflict(row, time, attendanceSnapshot.result.forms, calendarSlot);
  if (conflict) {
    ui.actionHelp.textContent = `该时段${conflict}。`;
    ui.confirm.disabled = true;
    return;
  }
  const { date } = row;
  const key = punchKey(tabId, date, time);
  if (punchOutcomes.has(key)) return;
  const description = ui.punchDescription.value.trim() || defaultPunchDescription;
  if (description.length > descriptionLimit) {
    ui.actionHelp.textContent = '详细说明最多 200 字。';
    return;
  }
  setBusy(true);
  ui.confirm.disabled = ui.dismiss.disabled = ui.punchDescription.disabled = true;
  ui.actionHelp.textContent = '正在核对是否已有补卡申请…';
  try {
    const result = await navigator.locks.request('we-time-batch-leave', { ifAvailable: true }, async lock => {
      if (!lock) return { message: '另一个工作台正在办理申请，请稍后重试。' };
      const source = await findSource(tabId);
      if (source?.id !== tabId) return { message: '原 WE-Time 标签页不可用，请返回列表刷新后重试。' };
      const snapshot = attendanceSnapshot;
      const decision = await dispatchPunch(source, { row, time, description, calendarSlot }, () => {
        ui.actionHelp.textContent = '正在后台提交补卡申请…';
      });
      if (decision.state === 'existing' || decision.state === 'leave-pending') {
        const leavePending = decision.state === 'leave-pending';
        const updated = leavePending && snapshotOf({
          ...snapshot.result, forms: decision.forms, formCount: decision.formCount,
        });
        await publishVerifiedAttendance(source, updated || snapshot);
        return { closed: true, warning: leavePending, message: decision.message };
      }
      const { submission: outcome } = decision;
      if (!outcome) return { message: decision.message };

      ui.actionHelp.textContent = '正在核对提交结果并刷新异常列表…';
      const confirmed = await confirmPunchRecord(source, date, time, outcome.prior);
      const submitted = outcome.accepted || confirmed;
      outcome.confirmed = confirmed;
      if (submitted) outcome.label = '补卡已提交';
      if (confirmed) recentPunchWrite(key, 'clear');
      const refreshed = await publishVerifiedAttendance(source, snapshot);
      if (!refreshed || !submitted) schedulePunchRecheck(source, outcome);
      if (submitted) return {
        closed: true,
        message: `${date} ${time} 的补卡申请已提交。` + (refreshed ? '' : '异常列表暂未更新。'),
      };
      return {
        closed: true, warning: true,
        message: `${date} ${time} 的补卡提交结果尚未确认。` + (decision.message ?? ''),
      };
    });
    if (result?.closed) {
      ui.dialog.close();
      notify(result.message, result.warning ? 'warning' : '');
    } else {
      ui.actionHelp.textContent = result?.message || '暂时无法提交补卡申请，请重试。';
    }
  } catch (error) {
    if (punchOutcomes.get(key)?.prior) {
      if (attendanceSnapshot && snapshotTabId === tabId) showResults(attendanceSnapshot, tabId);
      ui.dialog.close();
      notify(`${date} ${time} 的补卡提交结果尚未确认。`, 'warning');
    } else {
      ui.actionHelp.textContent = error?.message || '暂时无法提交补卡申请，请重试。';
    }
  } finally {
    ui.confirm.disabled = ui.dismiss.disabled = ui.punchDescription.disabled = false;
    setBusy(false);
  }
}

function calendarVisible() {
  return document.body.dataset.workbenchTheme === 'minimal';
}

function leaveChoices(calendar) {
  const container = calendar ? ui.calendarRows : ui.rows;
  const rows = new Map(calendar ? (attendanceSnapshot?.rows ?? []).map(row => [row.id, row]) : []);
  const checkboxes = [...container.querySelectorAll('.leave-select-row')];
  const entries = new Map();
  const kind = ui.batchKind.value;
  for (const checkbox of checkboxes) {
    const id = checkbox.value;
    if (checkbox.dataset.eligible !== 'true' || entries.has(id)) continue;
    if (!calendar) {
      entries.set(id, { checkbox });
      continue;
    }
    const { calendarDate: date, calendarTime: time, calendarFullShift } = checkbox.dataset;
    const row = rows.get(id);
    if (!row || row.date !== date || (time !== '09:00' && time !== '18:00')) continue;
    const slot = { date, time, fullShift: calendarFullShift === 'true' };
    const plan = planLeavePeriod(row, kind);
    if (!plan || (!slot.fullShift && !calendarPlanFromTimes(slot, kind, plan))) continue;
    entries.set(id, { checkbox, calendarSlot: slot });
  }
  return { checkboxes, entries };
}

function syncLeaveSelection() {
  const locked = busy || requiresRefresh;
  ui.futureLeave.disabled = locked || !attendanceSnapshot;
  ui.calendarCurrent.disabled = ui.calendarNext.disabled = locked || !attendanceSnapshot;
  ui.calendarPrev.disabled = ui.calendarNext.disabled || !calendarPage;
  const syncView = (selectAll, calendar) => {
    const { checkboxes, entries } = leaveChoices(calendar);
    let count = 0;
    for (const checkbox of checkboxes) {
      const eligible = entries.get(checkbox.value)?.checkbox === checkbox;
      checkbox.disabled = locked || !eligible;
      checkbox.checked = eligible && selectedRows.has(checkbox.value);
      if (checkbox.checked) count++;
    }
    selectAll.disabled = locked || entries.size === 0;
    selectAll.checked = entries.size > 0 && count === entries.size;
    selectAll.indeterminate = count > 0 && count < entries.size;
    return { eligible: entries.size, canChoose: checkboxes.some(checkbox => checkbox.dataset.eligible === 'true'), count };
  };
  const list = syncView(ui.selectAll, false);
  const calendar = syncView(ui.calendarSelectAll, true);
  const { eligible, canChoose, count } = calendarVisible() ? calendar : list;
  ui.batchKind.disabled = locked || !canChoose;
  ui.batchDescription.disabled = locked || !eligible;
  ui.batchStart.disabled = locked || count === 0;
  const autoLocked = locked || !attendanceSnapshot || snapshotTabId === null || calendarPage > 0;
  ui.autoStart.disabled = autoLocked;
  byId('transfer-settings').disabled = autoLocked;
  ui.autoLimit.disabled = autoLocked;
  ui.batchCount.textContent = `已选 ${count} 条异常`;
}

function selectRow(row, { showShiftLeave = true, conflict = '' } = {}) {
  const checkbox = element('input', '', 'leave-select-row');
  checkbox.type = 'checkbox';
  checkbox.value = row.id;
  checkbox.dataset.eligible = String(row.canApply && !conflict && row.date <= attendanceTime().slice(0, 10));
  const time = row.shiftLeave
    ? showShiftLeave ? `拟请假 ${displayInterval(row.shiftLeave.start, row.shiftLeave.end, row.date)}` : '整班'
    : displayInterval(row.start, row.end, row.date);
  checkbox.setAttribute('aria-label', `选择 ${row.date} ${time} ${row.types.join('、')}`);
  checkbox.addEventListener('change', () => {
    if (busy || requiresRefresh || checkbox.disabled || !row.canApply) return;
    if (checkbox.checked) selectedRows.add(row.id);
    else selectedRows.delete(row.id);
    syncLeaveSelection();
  });
  return checkbox;
}

function anomalyTime(row) {
  return !row.start && row.scheduledPunch
    ? '应打卡 ' + row.scheduledPunch
    : displayInterval(row.start, row.end, row.date);
}

function intervalCell(row) {
  const cell = element('td', anomalyTime(row), 'interval');
  if (row.shiftLeave) {
    const shift = displayInterval(row.shiftLeave.start, row.shiftLeave.end, row.date);
    cell.append(element('span', '拟请假 ' + shift, 'shift-interval'));
  }
  return cell;
}

function syncAttendanceLayout() {
  const showCalendar = calendarVisible();
  if (!showCalendar && calendarPage) {
    calendarPage = 0;
    if (attendanceSnapshot) renderCalendar(attendanceSnapshot, snapshotTabId);
  }
  const hasRows = ui.rows.children.length > 0;
  ui.attendanceList.hidden = showCalendar;
  ui.attendanceCalendar.hidden = !showCalendar;
  ui.empty.hidden = showCalendar || hasRows;
  ui.table.hidden = !showCalendar && !hasRows;
  if (showCalendar && ui.inspector.open) closeDocumentInspector();
}

function renderCalendar({ rows, result: { period, forms } }, tabId) {
  const shown = calendarPagePeriod(period, calendarPage);
  const [year, month] = shown.start.split('-');
  byId('calendar-month').textContent = calendarPage ? `${year} 年 ${Number(month)} 月` : '本考勤周期';
  byId('calendar-hint').textContent = calendarPage
    ? '点日期旁的「请假」申请。回到本期可继续处理异常。'
    : '全选只勾选异常，提前请假请点日期旁的「请假」。';
  byId('exception-batch').hidden = calendarPage > 0;
  ui.calendarCurrent.hidden = calendarPage === 0;
  calendar.render(shown, calendarPage ? [] : rows, forms, tabId);
}

function switchCalendarPage(page) {
  if (busy || requiresRefresh || !attendanceSnapshot || !calendarVisible() || page < 0) return;
  const scrolled = ui.table.getBoundingClientRect?.().top < 0;
  calendarPage = page;
  renderCalendar(attendanceSnapshot, snapshotTabId);
  syncLeaveSelection();
  if (scrolled) ui.table.scrollIntoView({ block: 'start' });
}

function snapshotOf(result) {
  if (result?.error || !result?.period?.start || !result?.period?.end || !Array.isArray(result.exceptions) ||
      !Array.isArray(result.forms) || !Number.isSafeInteger(result.formCount) || result.formCount < result.forms.length) {
    return null;
  }
  return { result, rows: buildAttendanceRows(result.exceptions, result.forms) };
}

function showResults(snapshot, tabId, { loading, failed } = {}) {
  const { rows, result: { period, exceptions, forms } } = snapshot;
  if (!loading) {
    snapshotTabId = tabId;
    ui.estimate.hidden = false;
    ui.futureLeave.hidden = false;
    attendanceSnapshot = snapshot;
    requiresRefresh = false;
  }
  const eligible = new Set();
  const punchRead = !loading && punchRecordView.tabId === tabId ? punchRecordView : null;
  const tableRows = rows.map((row, index) => {
    const line = element('tr', '');
    const selection = element('td', '', 'attendance-selection');
    const conflict = loading ? '' : correctionConflict(tabId, row);
    if (row.canApply && !conflict) eligible.add(row.id);
    selection.append(selectRow(row, { conflict }));
    const punches = punchFormsForRow(row, punchRead?.byDate.get(row.date) ?? []);
    const punchIncomplete = punchCorrectionTimes(row).length > 0 && !punchRead?.completeDates.has(row.date);
    line.append(
      selection,
      element('td', row.date, 'date'),
      intervalCell(row),
      element('td', row.types.join('\n'), 'anomaly-types'),
      processingCell(row, punches, punchIncomplete, { loading, failed, historyId: `processing-history-${index}` }),
      applyCell(row, tabId, forms, conflict),
    );
    return line;
  });

  for (const id of selectedRows) if (!eligible.has(id)) selectedRows.delete(id);
  closeDocumentInspector();
  ui.rows.replaceChildren(...tableRows);
  renderCalendar(snapshot, tabId);
  syncLeaveSelection();
  syncAttendanceLayout();
  const periodLeaves = forms.filter(form => form.end > period.start + ' 00:00' && form.start.slice(0, 10) <= period.end).length;
  const leaveCount = loading === 'partial' || loading === 'paging'
    ? `本周期已读取 ${periodLeaves} 张请假单${loading === 'partial' ? '（未读齐）' : ''}`
    : `本周期 ${periodLeaves} 张请假单`;
  ui.count.textContent = `${exceptions.length} 条异常明细 · 合并后 ${rows.length} 行` +
    (loading === 'forms' ? '' : ` · ${leaveCount}`);
  ui.period.textContent = `考勤周期 ${period.start} 至 ${period.end}`;
  ui.period.hidden = false;
  ui.workbench.hidden = false;
  ui.connect.hidden = true;
  ui.refresh.hidden = false;
  if (!loading) {
    notify('');
    reconcileLeaveBatch(snapshot, tabId);
  }
}

function partialAttendanceOf(partialForms, attendance) {
  if (!partialForms) return null;
  const { forms, formCount, loadedCount } = partialForms;
  if (!Array.isArray(forms) || !Number.isSafeInteger(loadedCount) ||
      loadedCount < 1 || loadedCount < forms.length || loadedCount >= formCount) return null;
  const { period, exceptions } = attendance;
  return snapshotOf({ period, exceptions, forms, formCount });
}

function showPartialAttendance(source, response, attendance = response) {
  if (response?.error !== 'INCOMPLETE') return false;
  const snapshot = partialAttendanceOf(response.partialForms, attendance);
  if (!snapshot) return false;
  requiresRefresh = true;
  showResults(snapshot, source.id, { loading: 'partial' });
  return true;
}

function showReadFailure(result) {
  if (result?.error === 'LOGIN_REQUIRED') {
    showConnect(result.message || '登录已失效，请重新完成飞书认证。', true);
    return;
  }
  notify(result?.message || '本次未读齐 WE-Time 的异常或请假单，请刷新核对。', 'warning');
}

async function beginLogin() {
  const started = await openLogin();
  preferredTabId = started.id;
  punchRecordView = emptyPunchRecordView();
  awaitingLogin = started.id;
  ui.refresh.hidden = false;
  clearResults();
  clearDisplayedBatch();
  approval.reset();
  showConnect();
}

async function tryStartupLogin(autoConnect) {
  if (!autoConnect || awaitingLogin !== null || document.visibilityState !== 'visible' || !await hasSourceAccess()) return false;
  await beginLogin();
  return true;
}

function canReconnectAfterCheck(result) {
  return !['DRAFT_OPEN', 'SOURCE_LOADING', 'SOURCE_SLEEPING'].includes(result?.error);
}

function showSessionCheckFailure(result) {
  const expired = result?.error === 'LOGIN_REQUIRED';
  const canReconnect = canReconnectAfterCheck(result);
  showConnect(expired ? '登录已失效，请重新完成飞书认证。' : canReconnect
    ? '暂时无法核对登录状态，请点「飞书认证」重试。'
    : result.message, canReconnect);
}

async function finishPendingLogin() {
  if (busy || awaitingLogin === null) return;
  if (returningFromLogin) {
    recheckLogin = true;
    return;
  }
  const tabId = awaitingLogin;
  returningFromLogin = true;
  try {
    const source = await returnAfterLogin(tabId);
    if (!source || awaitingLogin !== tabId) return;
    onConnected(source);
    await refreshCurrent();
  } catch {
    // The login page can still be redirecting. Recheck on the next tab update or workbench visit.
  } finally {
    returningFromLogin = false;
    if (recheckLogin) {
      recheckLogin = false;
      void finishPendingLogin();
    }
  }
}

function watchAttendanceProgress(source) {
  const stages = ['exceptions', 'form-pages', 'forms'];
  let rank = -1;
  let loadedCount = 0;
  let preview;
  function report(message) {
    const next = stages.indexOf(message.stage);
    const paging = message.stage === 'form-pages';
    if (next < 0 || next < rank || (next === rank && !paging)) return;
    const partial = paging ? message.data?.partialForms : null;
    if (paging && !(partial?.loadedCount > loadedCount)) return;
    let snapshot;
    try {
      snapshot = paging ? partialAttendanceOf(partial, message.data) :
        snapshotOf(message.stage === 'exceptions' ? { ...message.data, forms: [], formCount: 0 } : message.data);
    } catch {
      return;
    }
    if (!snapshot) return;
    rank = next;
    if (paging) loadedCount = partial.loadedCount;
    requiresRefresh = true;
    const loading = message.stage === 'exceptions' ? 'forms' : paging ? 'paging' : 'punches';
    preview = { snapshot, loading };
    showResults(snapshot, source.id, { loading });
    notify(paging ? `正在核对处理单据（已读取 ${loadedCount}/${partial.formCount} 条）…` :
      loading === 'forms' ? '正在核对处理单据…' : '正在读取补卡详情…');
  }
  const { token, stop } = watchSourceMessages(source.id, 'we-time-attendance-progress', report);
  return {
    options: token ? { progressToken: token } : {},
    report,
    stop,
    markFailed() {
      if (preview) {
        const loading = preview.loading === 'paging' ? 'partial' : preview.loading;
        showResults(preview.snapshot, source.id, { loading, failed: true });
      }
    },
  };
}

async function refresh({ autoConnect = false, refreshForms = false } = {}) {
  if (busy) return;
  if (awaitingLogin !== null) return finishPendingLogin();
  setBusy(true);
  clearResults();
  notify(verifyLoginMessage);
  let progress;
  try {
    const source = await findCurrentSource({ includeDiscarded: refreshForms });
    if (!source) {
      if (tenantConfigured && await tryStartupLogin(autoConnect)) return;
      ui.refresh.hidden = awaitingLogin === null;
      showConnect();
      return;
    }
    ui.refresh.hidden = false;
    const recovery = refreshForms ? await refreshSleepingSource(source, notify) : null;
    if (recovery?.error) {
      showReadFailure(recovery);
      return;
    }
    if (recovery?.reloaded || source.id !== connectedTabId) {
      const session = await checkSourceSession(source);
      if (session?.ok !== true) {
        if (session?.error === 'LOGIN_REQUIRED' && await tryStartupLogin(autoConnect)) return;
        showSessionCheckFailure(session);
        return;
      }
    }
    notify('正在核对本人的考勤异常和处理单据…');
    progress = watchAttendanceProgress(source);
    let result;
    try {
      result = await readAttendance(source, {
        includePunches: true, ...(refreshForms ? { refreshForms: true } : {}), ...progress.options,
      }, {}, progress.report);
    } finally {
      progress.stop();
    }
    const snapshot = snapshotOf(result);
    if (!snapshot) {
      if (result?.error === 'LOGIN_REQUIRED') {
        clearResults();
        mustSignIn = true;
        if (await tryStartupLogin(autoConnect)) return;
      } else if (!showPartialAttendance(source, result)) progress.markFailed();
      showReadFailure(result);
      return;
    }
    onConnected(source);
    storePunchRecordView(source.id, result);
    showResults(snapshot, source.id);
    progress = null;
    await reconcilePunchRefresh(source, snapshot);
  } catch {
    progress?.markFailed();
    showConnect('暂时无法读取 WE-Time。请点「刷新核对」或重新完成飞书认证。');
  } finally {
    setBusy(false);
  }
}

async function connect() {
  if (busy || awaitingLogin !== null) return;
  if (!tenantConfigured) return chrome.runtime.openOptionsPage();
  setBusy(true);
  try {
    if (!await requestSourceAccess()) {
      showConnect('未获得 WE-Time 页面访问权限。请点「飞书认证」重新授权。');
      return;
    }
    const source = mustSignIn ? null : await findSource(preferredTabId);
    if (source) {
      notifyCurrent(verifyLoginMessage);
      const session = await checkSourceSession(source);
      if (session?.ok === true) {
        preferredTabId = source.id;
        onConnected(source);
        setBusy(false);
        await refreshCurrent();
        return;
      }
      if (!canReconnectAfterCheck(session)) {
        showSessionCheckFailure(session);
        return;
      }
    }
    await beginLogin();
  } catch {
    showConnect('暂时无法打开飞书登录页，请点「飞书认证」重试。');
  } finally {
    setBusy(false);
  }
}

const leaveKinds = { transfer: '调休假', annual: '年假' };
const descriptionLimit = 200;
const defaultPunchDescription = '漏打卡补卡';

function calendarSlotLabel(slot) {
  return slot.time === '09:00' ? '上班' : '下班';
}

function calendarSlotInPeriod(slot, period) {
  return period && slot.date >= period.start && slot.date <= period.end;
}

function calendarPlanFromTimes(slot, kind, period) {
  if (!period || period.start.slice(0, 10) !== slot.date || period.end.slice(0, 10) !== slot.date) return null;
  return planCalendarLeavePeriod(slot, kind, period.start.slice(11), period.end.slice(11));
}

function planApplication(command, kind) {
  if (command.futureDate) {
    return planFutureLeave(kind, ui.futureStart.value + ' ' + ui.calendarLeaveStart.value,
      ui.futureEnd.value + ' ' + ui.calendarLeaveEnd.value);
  }
  if (command.row) return planLeavePeriod(command.row, kind);
  return planCalendarLeavePeriod(command.calendarSlot, kind, ui.calendarLeaveStart.value, ui.calendarLeaveEnd.value);
}

function createFutureLeaveAction(date, tabId) {
  const action = button('请假', 'secondary compact calendar-future-leave', () => {
    if (tabId === snapshotTabId) review({ operation: 'apply', futureDate: date });
  });
  action.setAttribute('aria-label', `${date} 提前请假`);
  action.setAttribute('aria-haspopup', 'dialog');
  return action;
}

function createSlotLeaveAction(date, time, entries, tabId, { fullShift = false } = {}) {
  const calendarSlot = { date, time, fullShift };
  const [candidate] = entries;
  const usePlannedTimes = fullShift || (entries.length === 1 && candidate.canApply && Object.keys(leaveKinds).every(kind =>
    calendarPlanFromTimes(calendarSlot, kind, planLeavePeriod(candidate, kind))));
  const row = usePlannedTimes ? candidate : null;
  const action = button('请假', 'secondary compact calendar-apply-action', () => {
    if (tabId === snapshotTabId) review({ operation: 'apply', row, calendarSlot });
  });
  action.setAttribute('aria-label', `${date} ${calendarSlotLabel(calendarSlot)}请假`);
  action.setAttribute('aria-haspopup', 'dialog');
  return action;
}

function calendarLeaveBlocked(slot, row, forms) {
  return hasCalendarSlotLeave(slot, forms, slot.fullShift ? row?.shiftLeave : undefined);
}

const futureLeaveDescription = '因为个人原因请假';

function futureLeavePreview(plan, kind) {
  ui.actionPlanned.hidden = !plan;
  ui.actionPlanned.textContent = plan ? displayInterval(plan.start, plan.end) : '';
  if (!plan) {
    const minimum = kind === 'annual' ? '年假至少 1 小时' : '调休假至少 30 分钟';
    ui.actionHelp.textContent = `请选未来的起止时间，结束时间须晚于开始时间。按 5 分钟选择，${minimum}。`;
    return;
  }
  const [conflict] = findLeaveConflicts(plan, attendanceSnapshot.result.forms);
  if (conflict) {
    ui.actionHelp.textContent = `${displayInterval(conflict.start, conflict.end)} 已有${statusLabel(conflict.status)}的请假单，请调整起止时间。`;
    ui.confirm.disabled = true;
    return;
  }
  ui.actionHelp.textContent = '请核对起止时间，实际计假时长以 WE-Time 试算为准。确认后仅提交这一张请假单。';
}

function updateApplicationPreview() {
  if (pending?.operation !== 'apply') return;
  const kind = new FormData(ui.actionForm).get('kind');
  const name = Object.hasOwn(leaveKinds, kind) ? leaveKinds[kind] : null;
  const plan = name ? planApplication(pending, kind) : null;
  pending = { ...pending, kind, plan };
  ui.confirm.disabled = !plan;
  ui.leavePreset.hidden = !name;
  const fallback = pending.futureDate ? futureLeaveDescription : plan ? leaveDescription(kind, plan.minutes) : '';
  ui.leaveDescription.placeholder = fallback;
  ui.leaveDescription.value = pending.manualDescription || fallback;
  if (pending.futureDate) return futureLeavePreview(plan, kind);
  const manualTime = !pending.row;
  const shiftLeave = pending.row?.shiftLeave;
  const fullShift = pending.calendarSlot?.fullShift;
  ui.actionPlanned.hidden = !plan || fullShift || (!shiftLeave && !plan.incrementMinutes);
  ui.actionPlanned.textContent = '';
  if (!plan) {
    ui.actionHelp.textContent = manualTime
      ? `请选择该半天内的起止时间，时间须落在 5 分钟刻度上。${name === '年假' ? '年假最少 1 小时' : '调休假最少 30 分钟'}。`
      : '当前假别无法根据原异常计算请假时段，请核对原时段或切换假别。';
    return;
  }
  const increment = { 30: '半小时', 60: '1 小时' }[plan.incrementMinutes];
  if (shiftLeave && !fullShift) {
    ui.actionPlanned.textContent = `拟请假时段 ${displayInterval(plan.start, plan.end, pending.row.date)}（按班次）`;
  } else if (increment) {
    const duration = plan.minutes % 60 === 0 ? `${plan.minutes / 60} 小时` : `${plan.minutes} 分钟`;
    const date = manualTime ? pending.calendarSlot.date : undefined;
    ui.actionPlanned.textContent = `拟请假时段 ${displayInterval(plan.start, plan.end, date)}（${duration}）`;
  }
  const basis = shiftLeave ? '计假时数以 WE-Time 核算为准。' : !manualTime && increment ? `${name}时长按${increment}向上取整。` : '';
  const fitsTimePicker = [plan.start, plan.end].every(time => Number(time.slice(-2)) % 5 === 0);
  ui.actionHelp.textContent = basis + (fitsTimePicker
    ? '确认后，工作台会复查该时段，在后台提交请假并回查状态。'
    : '这个时段无法按 WE-Time 的 5 分钟刻度精确填写。请先确认是否需要调整申请时间。');
}

function review(command) {
  if (busy || requiresRefresh || snapshotTabId === null || ui.dialog.open || ui.calendarBatchDialog.open) return;
  const isApply = command.operation === 'apply';
  const isPunch = command.operation === 'punch';
  const future = Boolean(command.futureDate);
  const today = attendanceTime().slice(0, 10);
  if (future && command.futureDate <= today) {
    notify('日期已变化，请刷新核对后重新选择。', 'warning');
    return;
  }
  const slot = command.calendarSlot;
  if (slot && (!calendarSlotInPeriod(slot, attendanceSnapshot?.result.period) ||
      calendarLeaveBlocked(slot, command.row, attendanceSnapshot.result.forms))) return;
  if (isPunch && (!punchActionTimes(command.row, attendanceSnapshot?.result.forms).includes(command.time) ||
      punchSlotState(snapshotTabId, command.row.date, command.time).blocked)) return;
  if (isApply && !future && correctionConflict(snapshotTabId, command.row, slot)) return;
  pending = command;
  ui.actionForm.reset();
  const manualTime = Boolean(slot && !command.row);
  const shift = slot?.fullShift ? command.row.shiftLeave : null;
  const [min, max] = !manualTime ? ['', ''] : slot.time === '09:00' ? ['00:00', '12:00'] : ['12:00', '23:55'];
  byId('future-start-field').hidden = byId('future-end-field').hidden = !future;
  ui.futureStart.disabled = ui.futureEnd.disabled = !future;
  ui.futureStart.value = ui.futureEnd.value = command.futureDate || '';
  ui.futureStart.min = future ? today : '';
  ui.futureEnd.min = command.futureDate || '';
  ui.calendarLeaveTimes.hidden = !manualTime && !shift && !future;
  for (const [input, field] of [[ui.calendarLeaveStart, 'start'], [ui.calendarLeaveEnd, 'end']]) {
    input.disabled = ui.calendarLeaveTimes.hidden;
    input.readOnly = Boolean(shift);
    input.min = min;
    input.max = max;
    input.value = shift ? shift[field].slice(11) : future ? (field === 'start' ? '09:00' : '18:00') : '';
  }
  ui.actionPlanned.hidden = true;
  ui.actionPlanned.textContent = '';
  ui.kindChoice.hidden = !isApply;
  ui.leavePreset.hidden = !isApply;
  ui.leaveDescriptionField.hidden = !isApply;
  ui.punchDetails.hidden = !isPunch;
  ui.punchDescriptionField.hidden = !isPunch;
  ui.confirm.disabled = false;
  if (isPunch) {
    notify('');
    ui.actionTitle.textContent = '打卡异常申请';
    ui.actionDetail.textContent = command.row.types.join('、');
    ui.punchDate.textContent = command.row.date;
    ui.punchTime.textContent = command.time;
    ui.punchReason.textContent = '其他';
    ui.punchDescription.value = defaultPunchDescription;
    ui.punchDescription.placeholder = defaultPunchDescription;
    ui.confirm.textContent = '提交补卡申请';
    ui.actionHelp.textContent = '确认后将在后台提交，并刷新官方异常列表。';
  } else if (isApply) {
    clearDisplayedBatch();
    const { date, start, end, shiftLeave } = command.row ?? slot ?? {};
    ui.actionTitle.textContent = future ? '提前请假' : '申请请假';
    ui.actionDetail.textContent = future ? '可选今天稍后的时段，也可跨天请假。时间按北京时间填写。'
      : manualTime ? `${date} · ${calendarSlotLabel(slot)}时段`
      : shiftLeave ? `${date} · 上下班均缺卡` : '原异常时段 ' + displayInterval(start, end);
    ui.confirm.textContent = '确认提交请假';
    updateApplicationPreview();
  } else {
    const { start, end, type, status } = command.form;
    ui.actionTitle.textContent = '撤销请假单';
    ui.actionDetail.textContent = `${type} · ${displayInterval(start, end)} · ${STATUS_LABELS[status] || '状态待核对'}`;
    ui.confirm.textContent = '确认撤销请假';
    ui.actionHelp.textContent = '确认后，工作台会在后台完成 WE-Time 的撤销确认，并刷新这张请假单的状态。';
  }
  ui.dialog.showModal();
}

function samePeriod(left, right) {
  return left.start === right.start && left.end === right.end;
}

function sameException(left, right) {
  return left.date === right.date && samePeriod(left, right) &&
    left.types.length === right.types.length && left.types.every(type => right.types.includes(type));
}

function sameLeave(left, right) {
  return left.type === right.type && samePeriod(left, right);
}

function validateLeaveRequest(entry, snapshot, kind, description) {
  const { row, calendarSlot: slot, plan: reviewedPlan } = entry;
  const { rows, result: { period, forms } } = snapshot;
  if (!reviewedPlan || (slot && !calendarSlotInPeriod(slot, period))) return null;
  if (slot && calendarLeaveBlocked(slot, row, forms)) return { error: 'CALENDAR_SLOT_COVERED' };
  let current;
  let plan;
  if (entry.future) {
    if (row || slot) return null;
    plan = planFutureLeave(kind, reviewedPlan.start, reviewedPlan.end);
    if (!plan) return { error: 'FUTURE_CHANGED' };
  } else if (row) {
    const matches = rows.filter(candidate => sameException(candidate, row));
    if (matches.length !== 1) return null;
    [current] = matches;
    plan = planLeavePeriod(current, kind);
  } else {
    if (!hasCalendarSlotException(slot, rows)) return null;
    plan = calendarPlanFromTimes(slot, kind, reviewedPlan);
  }
  if (!plan || !samePeriod(plan, reviewedPlan) ||
      plan.minutes !== reviewedPlan.minutes || plan.incrementMinutes !== reviewedPlan.incrementMinutes) return null;
  if (findLeaveConflicts(plan, forms).length) return { error: 'LEAVE_CONFLICT' };
  if (current && !current.canApply) return null;
  const action = {
    operation: 'apply',
    row: { date: current?.date ?? plan.start.slice(0, 10), start: plan.start, end: plan.end },
    kind,
    description: leaveDescription(kind, plan.minutes, description),
  };
  if (current && plan.incrementMinutes) action.originalPeriod = { start: current.start, end: current.end };
  return action;
}

function validateWithdrawal(reviewedForm, forms) {
  const matches = forms.filter(form =>
    sameLeave(form, reviewedForm) && form.status === reviewedForm.status &&
    (!reviewedForm.processId || form.processId === reviewedForm.processId));
  const [current] = matches;
  if (matches.length !== 1 || !canWithdraw(current)) return null;
  const { type, status, start, end, processId, workItemId } = current;
  const form = { type, status, start, end };
  return { form, officialForm: processId ? { ...form, processId, ...(workItemId ? { workItemId } : {}) } : null };
}

const leaveStepLabels = ['待处理', '核对信息', '提交单据', '提交完成'];
const leaveSkipReasons = {
  FUTURE_CHANGED: '开始时间已过，请重新选择未来时段。',
  LEAVE_CONFLICT: '拟请假时段与已有单据重叠。',
  CALENDAR_SLOT_COVERED: '该时段已有审核中或已通过的请假单。',
};

function leaveEntryView(entry) {
  const interval = displayInterval(entry.plan?.start ?? entry.row?.start, entry.plan?.end ?? entry.row?.end);
  return createProgressCard(interval, leaveStepLabels, '请假提交进度', { pausedLabel: '待核对' });
}

function renderLeaveEntry(entry) {
  const current = entry.phase ?? 0;
  const state = current === 3 ? 'complete' : entry.state === 'uncertain' ? 'paused' :
    entry.state ? 'stopped' : 'current';
  entry.view.update(current, state, entry.message);
}

function renderLeaveBatch(batch, heading) {
  if (batch.dismissed) return;
  const submitted = batch.entries.filter(entry => entry.state === 'submitted').length;
  const accepted = batch.entries.filter(entry => entry.state === 'accepted').length;
  const skipped = batch.entries.filter(entry => entry.state === 'skipped').length;
  const waiting = batch.entries.filter(entry => !entry.state && !entry.phase).length;
  const matched = batch.entries.filter(entry => entry.state === 'matched').length;
  const uncertain = batch.entries.some(entry => entry.state === 'uncertain');
  const failed = batch.entries.some(entry => entry.state === 'failed');
  const counts = [`已提交 ${submitted}`, `已跳过 ${skipped}`];
  if (accepted) counts.push(`已受理 ${accepted}`);
  if (matched) counts.push(`已有单据 ${matched}`);
  if (uncertain) counts.push('待核实 1');
  if (failed) counts.push('未提交 1');
  counts.push(`未处理 ${waiting}`);
  ui.batchPanel.hidden = false;
  ui.batchStatus.textContent = batch.single ? heading : [heading, ...counts].join(' · ');
  ui.batchDetail.textContent = batch.readError ?? '';
  ui.batchDetail.hidden = !batch.readError;
  if (!batch.entries[0].view) {
    ui.batchEntries.replaceChildren(...batch.entries.map(entry => {
      entry.view = leaveEntryView(entry);
      return entry.view.card;
    }));
  }
  for (const entry of batch.entries) renderLeaveEntry(entry);
  ui.batchStop.hidden = batch.single || activeBatch !== batch;
  ui.batchStop.disabled = batch.stop;
}

const formKinds = {
  transfer: /^(?:A02(?:\s|$)|调休假(?:\s*Transfer Leave)?$|Transfer Leave$)/i,
  annual: /^(?:J01(?:\s|$)|法定年假(?:\s*Annual Leave)?$|年假$|Annual Leave$)/i,
};

function submittedLeaves(forms, period, kind) {
  return forms.filter(form =>
    samePeriod(form, period) && formKinds[kind].test(form.type) &&
    ['ACTIVE', 'COMPLETING', 'COMPLETED'].includes(form.status));
}

function hideLeaveProgress() {
  ui.batchPanel.hidden = true;
  ui.batchEntries.replaceChildren();
  ui.batchStatus.textContent = '';
  ui.batchDetail.textContent = '';
}

function clearDisplayedBatch() {
  if (displayedBatch?.recheckTimer != null) window.clearTimeout(displayedBatch.recheckTimer);
  displayedBatch = null;
  hideLeaveProgress();
}

function unresolvedLeaveEntries(batch) {
  return batch.entries.filter(entry => entry.state === 'accepted' || entry.state === 'uncertain');
}

function reconcileLeaveEntries(batch, forms) {
  let changed = false;
  for (const entry of unresolvedLeaveEntries(batch)) {
    const matches = submittedLeaves(forms, entry.plan, batch.kind);
    if (!matches.length) continue;
    changed = true;
    if (matches.length === 1) {
      entry.state = 'submitted';
      entry.phase = 3;
      entry.officialStatus = matches[0].status;
      entry.message = `已提交 · ${STATUS_LABELS[matches[0].status]}`;
    } else {
      entry.state = 'matched';
      entry.message = `该时段已有 ${matches.length} 张有效请假单，请核对对应单据。`;
    }
  }
  if (changed) batch.readError = '';
  return changed;
}

function reconcileLeaveBatch(snapshot, tabId) {
  const batch = displayedBatch;
  if (!batch || batch === activeBatch) return;
  if (tabId !== batch.tabId || !samePeriod(snapshot.result.period, batch.period)) {
    clearDisplayedBatch();
    return;
  }

  batch.before = snapshot;
  const readRecovered = Boolean(batch.readError);
  batch.readError = '';
  const changed = reconcileLeaveEntries(batch, snapshot.result.forms);
  requiresRefresh = unresolvedLeaveEntries(batch).length > 0;
  if (requiresRefresh) syncLeaveSelection();
  else if (batch.recheckTimer != null) {
    window.clearTimeout(batch.recheckTimer);
    batch.recheckTimer = null;
  }
  if (!changed && !readRecovered) return;
  const heading = requiresRefresh ? '仍在核对本批请假单' : batch.entries.some(entry => entry.state === 'matched')
    ? '已查到对应请假单' : batch.entries.every(entry => entry.state) ? '批量请假处理完成' : '已核实提交结果';
  const singleHeading = requiresRefresh ? '正在同步请假单' : '请假单已核对';
  renderLeaveBatch(batch, batch.single ? singleHeading : heading);
  if (batch.single) notifySingleLeave(batch);
}

function scheduleLeaveBatchRecheck(batch) {
  if (batch !== displayedBatch || mustSignIn || !unresolvedLeaveEntries(batch).length) return;
  const delay = batchRecheckDelays[batch.recheckAttempt];
  if (delay === undefined) {
    if (requiresRefresh) notify('暂未核对到新请假单。点「刷新核对」可再次查询。', 'warning');
    return;
  }
  batch.recheckAttempt++;
  batch.recheckTimer = window.setTimeout(async () => {
    batch.recheckTimer = null;
    const entries = unresolvedLeaveEntries(batch);
    if (batch !== displayedBatch || mustSignIn || !entries.length) return;
    const before = batch.before;
    if (!busy && !ui.dialog.open && before && connectedTabId === batch.tabId) {
      setBusy(true);
      try {
        const source = await findSource(batch.tabId);
        if (source?.id === batch.tabId) {
          const after = await readLatestForms(source, before, Date.now() + 15_000);
          if (after.snapshot && entries.some(entry => submittedLeaves(after.snapshot.result.forms, entry.plan, batch.kind).length)) {
            await publishVerifiedAttendance(source, after.snapshot);
            if (batch.single) notifySingleLeave(batch);
          }
          if (after.response?.error === 'LOGIN_REQUIRED') showReadFailure(after.response);
        }
      } catch {
        // A later read can confirm the result. Retrying the submission could create a duplicate.
      } finally {
        setBusy(false);
      }
    }
    scheduleLeaveBatchRecheck(batch);
  }, delay);
}

async function readAttendance(source, options, sourceOptions = {}, progress = () => {}) {
  const { exceptionsOnly, formsOnly, punchOnly, punchDate, includePunches, leaveOnly } = options ?? {};
  const deadline = Math.min(Date.now() + (options?.estimate ? 30_000 : 15_000), options?.deadline ?? Infinity);
  const unavailable = { error: 'UNAVAILABLE', message: '暂时无法通过接口读取 WE-Time。' };
  const transportOptions = { background: true, ...sourceOptions };
  let terminal;
  const request = async (command, expiresAt = deadline) => {
    if (options?.estimate && !ui.estimateDialog.open) return unavailable;
    if (terminal || Date.now() >= expiresAt) return terminal ?? unavailable;
    const result = await waitForSourceResult(runInSource(source, attendanceReadRequest,
      [{ ...command, expiresAt }], { ...transportOptions, world: 'MAIN' }),
    Math.max(0, expiresAt - Date.now()), () => unavailable).catch(() => unavailable);
    if (['LOGIN_REQUIRED', 'DRAFT_OPEN', 'SOURCE_SLEEPING', 'BUSY'].includes(result?.error)) terminal = result;
    return result;
  };
  if (options?.estimate) {
    const estimate = await readTransferEstimate(request, options.estimate, deadline);
    return terminal ?? estimate;
  }
  const fromPage = () => terminal ?? runInSource(source, readWeTimePage, options ? [options] : [], transportOptions);
  if (exceptionsOnly) {
    const result = await readExceptionsApi(request, { deadline });
    return result?.error ? fromPage() : result;
  }
  if (leaveOnly) {
    const result = await readPersonalFormsApi(request, { deadline, leaveOnly: true });
    return terminal ?? result;
  }
  const forms = readPersonalFormsApi(request, { deadline });
  if (formsOnly || punchOnly) {
    const result = await forms;
    if (result?.error) return fromPage();
    if (formsOnly) return result;
    const punches = await readPunchRecordsApi(request, result.punchCandidates, { dates: [punchDate], deadline });
    if (!punches.complete) return fromPage();
    return options.includeLeaveForms ? { ...punches, forms: result.forms, formCount: result.formCount } : punches;
  }
  const attendance = readExceptionsApi(request, { deadline }).then(result => {
    if (includePunches && !result?.error) progress({ stage: 'exceptions', data: result });
    return result;
  });
  // Keep a verified API result if the other list still needs the page reader.
  let [exceptions, records] = await Promise.all([attendance, forms]);
  if (terminal) return terminal;
  if (records?.error) return fromPage();
  if (exceptions?.error) {
    exceptions = await runInSource(source, readWeTimePage, [{ exceptionsOnly: true,
      ...(options?.deadline ? { deadline: options.deadline } : {}) }], transportOptions);
    if (exceptions?.error) return exceptions;
  }
  const { punchCandidates, ...leave } = records;
  const result = { ...exceptions, ...leave };
  if (!includePunches) return result;
  progress({ stage: 'forms', data: result });
  const dates = [...new Set(result.exceptions.map(row => row.date))];
  const detailDeadline = Math.min(Date.now() + 15_000, options?.deadline ?? Infinity);
  const punches = await readPunchRecordsApi(command => request(command, detailDeadline), punchCandidates, {
    dates, forDisplay: true, deadline: detailDeadline,
  });
  if (terminal) return terminal;
  return { ...result, punchForms: punches.punchForms, punchComplete: punches.complete, punchCompleteDates: punches.completeDates };
}

async function readAttendanceSnapshot(source, period, options) {
  const result = await readAttendance(source, options, { allowInactiveRead: true });
  const snapshot = snapshotOf(result);
  if (!snapshot) {
    if (result?.error === 'LOGIN_REQUIRED') showReadFailure(result);
    throw new Error(result?.message || '未读齐 WE-Time 的异常或请假单。');
  }
  if (!samePeriod(period, snapshot.result.period)) throw new Error('考勤周期已变化，请刷新后重新选择。');
  if (options?.includePunches) storePunchRecordView(source.id, result);
  showResults(snapshot, source.id);
  return snapshot;
}

async function beforeDeadline(operation, deadline, message) {
  return waitForSourceResult(operation, Math.max(0, deadline - Date.now()), () => { throw new Error(message); });
}

async function sendAttendanceAction(source, send, action, options) {
  try {
    return await runInSource(source, send, [action], { ...options, background: true });
  } catch (error) {
    if (error.code !== 'SOURCE_EXECUTION_FAILED') throw error;
    return { submissionAttempted: true, message: '未收到提交回执。' };
  }
}

async function sendAttendanceWrite(source, api, page, action, pageAction = action) {
  const result = await sendAttendanceAction(source, api, action, { world: 'MAIN' });
  if (result?.error === 'API_UNAVAILABLE' && result.submissionAttempted === false &&
      result.useOfficialPage === true && result.submitted !== true && Date.now() < action.expiresAt) {
    return sendAttendanceAction(source, page, pageAction);
  }
  return result;
}

async function sendLeaveRequest(source, action, onSubmit) {
  let delivered = false;
  const markSubmitted = () => {
    if (delivered) return;
    delivered = true;
    onSubmit();
  };
  const { token, stop } = watchSourceMessages(source.id, 'we-time-leave-progress', message => {
    if (message.phase === 'submit') markSubmitted();
  });
  const progress = token ? { progressToken: token } : {};
  try {
    const timeout = 30_000;
    const operation = sendAttendanceAction(source, leaveApiRequest, {
      ...action, submit: true, expiresAt: Date.now() + timeout - 1_000, ...progress,
    }, { allowVisibleWorkbench: true, world: 'MAIN' });
    const result = await waitForSourceResult(operation, timeout, () => ({
      submissionAttempted: true, message: '未收到 WE-Time 请假接口回执，请核对「我的表单」。',
    }));
    if (result?.submissionAttempted === true || result?.submitted === true) markSubmitted();
    if (!(result?.error === 'API_UNAVAILABLE' && result.useOfficialPage === true &&
        result.submissionAttempted === false && !delivered)) return result;

    return await sendAttendanceAction(source, stageApplication, {
      ...action, submit: true, requireReceipt: true, ...progress,
    }, { allowVisibleWorkbench: true });
  } finally {
    stop();
  }
}

async function readLatestForms(source, before, deadline, identifyLeave) {
  const response = await beforeDeadline(readAttendance(source, { formsOnly: true, deadline,
    ...(identifyLeave ? { identifyLeave } : {}),
  }, {
    allowInactiveRead: true,
  }), deadline, '读取 WE-Time 请假单超时。');
  const snapshot = !response?.error && snapshotOf({
    ...before.result,
    forms: response?.forms,
    formCount: response?.formCount,
  });
  return { response, snapshot };
}

function canReadWithdrawalOnPage(result) {
  return ['UNAVAILABLE', 'INCOMPLETE'].includes(result?.error);
}

async function readScopedWithdrawalResult(source, before, deadline, identity) {
  const response = await beforeDeadline(readAttendance(source, { leaveOnly: true, deadline }, { allowInactiveRead: true }),
    deadline, '读取 WE-Time 请假单超时。');
  if (canReadWithdrawalOnPage(response)) return readLatestForms(source, before, deadline, identity);
  if (response?.error) return { response, snapshot: null };
  const updated = response.forms.find(form => form.processId === identity.processId && form.status === identity.status &&
    sameLeave(form, identity));
  // A scoped result only updates the reviewed card. Other visible forms and the full-list count stay intact.
  const snapshot = updated ? snapshotOf({ ...before.result, forms: before.result.forms.map(form =>
    form.status === 'ACTIVE' && sameLeave(form, updated) ? updated : form),
  }) : before;
  return { response, snapshot };
}

async function publishVerifiedAttendance(source, confirmed) {
  showResults(confirmed, source.id);
  const refreshed = await readLatestExceptions(source, confirmed.result.period);
  if (!refreshed) return false;
  const snapshot = snapshotOf({ ...confirmed.result, ...refreshed });
  if (!snapshot) return false;
  showResults(snapshot, source.id);
  return true;
}

async function readLatestExceptions(source, period, deadline = Date.now() + 15_000) {
  if (Date.now() >= deadline) return null;
  try {
    const result = await beforeDeadline(readAttendance(source, { exceptionsOnly: true, deadline }, {
      allowInactiveRead: true,
    }), deadline, '读取最新考勤异常超时。');
    if (!result?.error && result?.period && samePeriod(result.period, period) && Array.isArray(result.exceptions)) return result;
  } catch {
    // Keep the last exception list if the official refresh fails.
  }
  return null;
}

async function verifyAttendanceForms(source, before, verify, unmatchedMessage, identifyLeave, scopedWithdrawal) {
  const deadline = Date.now() + 40_000;
  let message = unmatchedMessage;
  for (const delay of [0, 250, 750, 1_500]) {
    const remaining = deadline - Date.now();
    if (remaining <= delay) break;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (Date.now() >= deadline) break;
    const { response, snapshot: after } = scopedWithdrawal
      ? await readScopedWithdrawalResult(source, before, deadline, identifyLeave)
      : await readLatestForms(source, before, deadline, identifyLeave);
    if (after) {
      const confirmation = verify(after.result.forms);
      if (confirmation) {
        await publishVerifiedAttendance(source, after);
        return confirmation;
      }
      message = unmatchedMessage;
    } else {
      message = response?.message || '未读齐 WE-Time 的请假单。';
      if (response?.error === 'LOGIN_REQUIRED') showReadFailure(response);
      if (showPartialAttendance(source, response, before.result)) {
        const refreshed = await readLatestExceptions(source, before.result.period);
        if (refreshed) showPartialAttendance(source, response, refreshed);
        break;
      }
      if (!['INCOMPLETE', 'BUSY', 'UNAVAILABLE'].includes(response?.error)) break;
    }
  }
  throw new Error(message);
}

async function refreshLeaveBatch(source, batch) {
  const deadline = Date.now() + 40_000;
  try {
    const result = await beforeDeadline(readAttendance(source, { refreshForms: true, deadline }, {
      allowInactiveRead: true,
    }), deadline, '刷新 WE-Time 考勤异常和请假单超时。');
    let snapshot = snapshotOf(result);
    let exceptionRefreshFailed = false;
    if (!snapshot && !result?.period && ['INCOMPLETE', 'UNAVAILABLE'].includes(result?.error)) {
      const fallback = await readLatestForms(source, batch.before, deadline);
      if (fallback.response?.error === 'LOGIN_REQUIRED') showReadFailure(fallback.response);
      snapshot = fallback.snapshot;
      if (snapshot) {
        const attendance = await readLatestExceptions(source, batch.period, Math.min(deadline, Date.now() + 15_000));
        if (attendance) snapshot = snapshotOf({ ...snapshot.result, ...attendance });
        else exceptionRefreshFailed = true;
      }
    }
    if (!snapshot) {
      if (result?.error === 'LOGIN_REQUIRED') showReadFailure(result);
      if (result?.period && samePeriod(result.period, batch.period) && showPartialAttendance(source, result)) {
        batch.before = { result: { ...batch.before.result, period: result.period, exceptions: result.exceptions } };
      }
      throw new Error(result?.message || '未读齐 WE-Time 的考勤异常或请假单。');
    }
    if (!samePeriod(snapshot.result.period, batch.period)) throw new Error('考勤周期已变化，请刷新核对。');
    batch.before = snapshot;
    showResults(snapshot, source.id);
    reconcileLeaveEntries(batch, snapshot.result.forms);
    if (exceptionRefreshFailed) batch.readError = '最新异常列表尚未读齐，请刷新核对。';
  } catch (error) {
    batch.readError = error.message;
  }
  requiresRefresh = Boolean(batch.readError) || unresolvedLeaveEntries(batch).length > 0;
}

async function submitLeaveBatch(batch) {
  const { tabId, period, kind } = batch;
  const source = await findSource(tabId);
  if (source?.id !== tabId) throw new Error('原 WE-Time 标签页已关闭或切换，请重新连接。');
  const options = batch.entries.every(entry => entry.future) ? { refreshForms: true }
    : { refreshForms: true, includePunches: true };
  const snapshot = await readAttendanceSnapshot(source, period, options);
  batch.before = snapshot;
  const acceptedPeriods = [];
  let paused = false;
  for (const [index, entry] of batch.entries.entries()) {
    if (batch.stop) break;
    const heading = batch.single ? '正在处理请假单' : `正在处理第 ${index + 1} / ${batch.entries.length} 条`;
    entry.phase = 1;
    renderLeaveBatch(batch, heading);
    let mayHaveSubmitted = false;
    try {
      const correction = batch.automatic ? arrivalCorrectionConflict(entry.row)
        : !entry.future && correctionConflict(tabId, entry.row, entry.calendarSlot);
      if (correction) {
        entry.state = 'skipped';
        entry.message = `已跳过，${correction}。`;
        continue;
      }
      const action = validateLeaveRequest(entry, snapshot, kind, batch.automatic ? entry.description : batch.description);
      const batchConflict = action?.row && findLeaveConflicts(action.row, acceptedPeriods).length > 0;
      if (!action || action.error || batchConflict) {
        entry.state = 'skipped';
        entry.message = '已跳过，' + (batchConflict ? '拟请假时段与本批已受理的请假时段重叠。'
          : leaveSkipReasons[action?.error] ?? '异常记录或拟请假时段已变化。');
        continue;
      }
      requiresRefresh = true;
      const result = await sendLeaveRequest(source, action, () => {
        mayHaveSubmitted = true;
        entry.phase = 2;
        renderLeaveEntry(entry);
      });
      if (result?.submitted !== true) {
        mayHaveSubmitted = result?.submissionRejected !== true && (mayHaveSubmitted || result?.submissionAttempted === true);
        if (result?.error === 'LOGIN_REQUIRED') showReadFailure(result);
        throw new Error(result?.message || (mayHaveSubmitted ? '未收到 WE-Time 提交回执。' : '无法完成此请假单的预填。'));
      }
      acceptedPeriods.push(action.row);
      entry.state = 'accepted';
      entry.phase = 3;
      entry.message = 'WE-Time 已受理，待核对请假单。';
    } catch (error) {
      requiresRefresh = mayHaveSubmitted || mustSignIn || error?.code === 'SOURCE_UNAVAILABLE';
      if (mayHaveSubmitted) entry.phase = 2;
      entry.state = mayHaveSubmitted ? 'uncertain' : 'failed';
      const status = mayHaveSubmitted ? '待核实提交结果' : '未提交';
      const reason = error?.code === 'WORKBENCH_INACTIVE'
        ? '考勤工作台当前不可见，请切回工作台后重新提交。' : error.message;
      entry.message = [status + '。', reason].filter(Boolean).join(' ');
      paused = true;
      break;
    } finally {
      if (entry.row) selectedRows.delete(entry.row.id);
    }
  }
  if (unresolvedLeaveEntries(batch).length) {
    renderLeaveBatch(batch, batch.single ? '正在刷新请假单和异常列表' : '正在统一核对本批请假单');
    await refreshLeaveBatch(source, batch);
  }
  if (batch.single) {
    const [{ state }] = batch.entries;
    if (state === 'failed' || state === 'skipped') return '请假单未提交';
    if (state === 'accepted') return '提交完成，正在同步列表';
    if (state === 'uncertain') return '请假单提交结果待核对';
    return '请假单已核对';
  }
  if (paused) return '批量请假已暂停';
  if (batch.stop) return '已停止后续提交';
  return requiresRefresh ? '批量请假等待核对' : '批量请假处理完成';
}

function notifySingleLeave(batch) {
  if (mustSignIn) return;
  const [entry] = batch.entries;
  if (entry.state === 'submitted') {
    notify('请假已提交，当前状态为' + STATUS_LABELS[entry.officialStatus] + '。');
    return;
  }
  const message = [entry.message, batch.readError].filter(Boolean).join(' ');
  if (message) notify(message, 'warning');
}

async function runLeaveRequests({ entries, description, kind, tabId, period, single = false, automatic = false }) {
  setBusy(true);
  try {
    await navigator.locks.request('we-time-batch-leave', { ifAvailable: true }, async lock => {
      if (!lock) {
        notify('另一个工作台正在处理请假，请等本次完成后重试。', 'warning');
        return;
      }
      clearDisplayedBatch();
      const batch = { entries, description, kind, tabId, period, single, automatic, stop: false, recheckAttempt: 0, recheckTimer: null };
      displayedBatch = batch;
      activeBatch = batch;
      let heading;
      try {
        renderLeaveBatch(batch, single ? '准备提交请假单' : '正在批量提交请假');
        heading = await submitLeaveBatch(batch);
        if (single) notifySingleLeave(batch);
        else if (requiresRefresh) {
          const nextStep = mustSignIn
            ? '请重新完成飞书认证，再核对本批提交结果。'
            : unresolvedLeaveEntries(batch).length ? '工作台会继续回查提交结果。也可点「刷新核对」。' : '请点「刷新核对」查看最新记录。';
          notify(nextStep, 'warning');
        }
      } catch (error) {
        heading = single ? '请假单未提交' : '批量请假已暂停';
        requiresRefresh = true;
        if (!batch.before) {
          batch.entries[0].state = 'failed';
          batch.entries[0].message = error.message;
        }
        notify(error.message, 'warning');
      } finally {
        activeBatch = null;
        renderLeaveBatch(batch, heading);
        scheduleLeaveBatchRecheck(batch);
      }
    });
  } catch {
    notify('暂时无法启动请假，请刷新工作台后重试。', 'warning');
  } finally {
    setBusy(false);
  }
}

function leaveBatchEntries(kind, calendar) {
  const choices = leaveChoices(calendar).entries;
  return attendanceSnapshot.rows.filter(row => row.canApply && selectedRows.has(row.id) && choices.has(row.id))
    .map(row => ({ row, plan: planLeavePeriod(row, kind), calendarSlot: choices.get(row.id).calendarSlot }));
}

function arrivalCorrectionConflict(row) {
  if (punchRecordView.tabId !== snapshotTabId || !punchRecordView.completeDates.has(row.date)) {
    return '补卡记录未读齐，请刷新核对';
  }
  const time = row.start.slice(11);
  const state = punchSlotState(snapshotTabId, row.date, time, 'arrival');
  if (state.active) return '上班补卡正在审核或已通过';
  if (state.blocked) return '正在等待上班补卡回执';
  return '';
}

function automaticTransferReview(maxLateMinutes) {
  const { rows, result: { period, forms } } = attendanceSnapshot;
  const today = attendanceTime().slice(0, 10);
  return planLateTransfers(rows.filter(row => row.date <= today), period, forms, arrivalCorrectionConflict, maxLateMinutes);
}

function lateTransferScope(minutes) {
  return `本周期迟到不超过 ${minutes / 60} 小时`;
}

function updateTransferHint() {
  ui.autoStart.title = `预览${lateTransferScope(Number(ui.autoLimit.value))}的记录，确认后申请调休假（A02）`;
}

function dismissLeaveBatch() {
  leaveBatchReview = null;
  ui.calendarBatchDialog.close();
}

function batchReviewSummary({ entries, automatic, kind, description, maxLateMinutes }, skipped) {
  const lines = [];
  if (automatic) {
    const days = new Set(entries.map(entry => entry.row.date)).size;
    const minutes = entries.reduce((total, entry) => total + entry.plan.minutes, 0);
    lines.push(`本次有 ${days} 天异常，共请调休假 ${minutes / 60} 小时。是否提交？`,
      `${lateTransferScope(maxLateMinutes)} · 调休假（A02） · 共 ${entries.length} 笔`);
  } else {
    lines.push(`共 ${entries.length} 条 · ${leaveKinds[kind]}`);
  }
  if (automatic) lines.push('实际扣减以 WE-Time 试算为准。请逐笔核对详细说明。');
  else lines.push(`请假说明 ${description || '按每笔时长填写'}`, '',
    ...entries.map(({ plan }) => displayInterval(plan.start, plan.end)));
  if (skipped.length) lines.push('', '以下记录不提交', ...skipped.map(({ row, reason }) => `${row.start} · ${reason}`));
  return lines.join('\n');
}

async function startLeaveBatch(automatic) {
  if (activeView !== 'attendance' || calendarPage || busy || requiresRefresh || snapshotTabId === null || !attendanceSnapshot ||
      ui.dialog.open || ui.calendarBatchDialog.open) return;
  const kind = automatic ? 'transfer' : ui.batchKind.value;
  if (!Object.hasOwn(leaveKinds, kind)) return;
  const maxLateMinutes = automatic ? Number(ui.autoLimit.value) : null;
  if (automatic && !lateTransferLimits.includes(maxLateMinutes)) return;
  const description = automatic ? '' : ui.batchDescription.value.trim();
  if (description.length > descriptionLimit) {
    notify('请假说明最多 200 字。', 'warning');
    return;
  }
  const calendar = calendarVisible();
  const { entries, skipped } = automatic ? automaticTransferReview(maxLateMinutes)
    : { entries: leaveBatchEntries(kind, calendar), skipped: [] };
  if (!entries.length) {
    if (!automatic) return;
    const reasons = [...new Set(skipped.map(item => item.reason))].join('。');
    notify(reasons ? `本次没有可提交的调休申请。${reasons}。`
      : `本周期没有符合条件的迟到异常（上限 ${maxLateMinutes / 60} 小时）。`, '', 'auto-transfer');
    return;
  }
  const batch = { entries, description, kind, automatic, maxLateMinutes, tabId: snapshotTabId, period: attendanceSnapshot.result.period };
  if (!automatic && !calendar) return runLeaveRequests(batch);

  leaveBatchReview = { snapshot: attendanceSnapshot, batch };
  byId('transfer-review').replaceChildren();
  byId('transfer-review').hidden = byId('transfer-review-notice').hidden = !automatic;
  ui.calendarBatchConfirm.disabled = false;
  if (automatic) {
    const rules = readTransferRules();
    leaveBatchReview.rules = JSON.stringify(rules);
    leaveBatchReview.descriptions = reviewTransferReasons(entries, rules);
  }
  ui.calendarBatchTitle.textContent = automatic ? '一键调休' : '核对批量请假';
  ui.calendarBatchConfirm.textContent = automatic ? '确认提交' : '确认批量提交';
  ui.calendarBatchSummary.textContent = batchReviewSummary(batch, skipped);
  ui.calendarBatchDialog.showModal();
}

async function confirmLeaveBatch() {
  const reviewed = leaveBatchReview;
  if (!reviewed || !ui.calendarBatchDialog.open || busy || requiresRefresh) return;
  const { snapshot, batch } = reviewed;
  if (activeView !== 'attendance' || snapshot !== attendanceSnapshot || snapshotTabId !== batch.tabId ||
      (batch.automatic && (batch.maxLateMinutes !== Number(ui.autoLimit.value) ||
        reviewed.rules !== JSON.stringify(readTransferRules()))) ||
      (!batch.automatic && (!calendarVisible() || batch.kind !== ui.batchKind.value ||
        batch.description !== ui.batchDescription.value.trim()))) {
    dismissLeaveBatch();
    notify('批量请假内容已变化，请重新核对。', 'warning');
    return;
  }
  if (batch.automatic) {
    const descriptions = reviewed.descriptions();
    if (!descriptions) return;
    batch.entries.forEach((entry, i) => { entry.description = descriptions[i]; });
  }
  dismissLeaveBatch();
  const current = batch.automatic ? automaticTransferReview(batch.maxLateMinutes).entries : leaveBatchEntries(batch.kind, true);
  if (current.length !== batch.entries.length || !current.every(({ row, plan, calendarSlot }, index) => {
    const entry = batch.entries[index];
    return row === entry.row && samePeriod(plan, entry.plan) &&
      calendarSlot?.time === entry.calendarSlot?.time && calendarSlot?.fullShift === entry.calendarSlot?.fullShift;
  })) {
    notify('所选异常已变化，请重新核对批量请假。', 'warning');
    return;
  }
  return runLeaveRequests(batch);
}

async function submitWithdrawal(command, tabId) {
  let submitted = false;
  let officialMessage;
  try {
    const source = await findSource(tabId);
    if (source?.id !== tabId) {
      clearResults();
      showConnect('原 WE-Time 标签页已经关闭或切换，请重新完成飞书认证。');
      return;
    }
    const { processId, type, start, end, status } = command.form;
    let snapshot;
    let action;
    let scopedWithdrawal = false;
    if (!processId) {
      const scoped = await readAttendance(source, { leaveOnly: true });
      if (!scoped?.error) {
        snapshot = attendanceSnapshot;
        scopedWithdrawal = true;
        // Binding a page row requires both a unique reviewed card and a unique official match.
        if (validateWithdrawal(command.form, snapshot.result.forms)) action = validateWithdrawal(command.form, scoped.forms);
      } else if (!canReadWithdrawalOnPage(scoped)) {
        requiresRefresh = true;
        showReadFailure(scoped);
        return;
      }
    }
    if (!scopedWithdrawal) {
      const latest = await readAttendance(source, processId ? { identifyLeave: { processId, type, start, end, status } } : undefined);
      snapshot = snapshotOf(latest);
      if (!snapshot) {
        requiresRefresh = true;
        showReadFailure(latest);
        return;
      }
      showResults(snapshot, source.id);
      action = validateWithdrawal(command.form, snapshot.result.forms);
    }
    if (!action) {
      notify('异常或请假单的状态已变化，或有多张相同的单据。请根据刷新后的结果核对。', 'warning');
      return;
    }
    requiresRefresh = true;
    submitted = true;
    const deadline = Date.now() + 60_000;
    const { form, officialForm } = action;
    const args = { operation: 'withdraw', form, submit: true, expiresAt: deadline - 1000 };
    const operation = officialForm
      ? sendAttendanceWrite(source, withdrawLeaveApi, stageWithdrawal, { ...args, form: officialForm },
        { ...args, expectedProcessId: officialForm.processId })
      : sendAttendanceAction(source, stageWithdrawal, args);
    const result = await beforeDeadline(operation, deadline, '等待 WE-Time 撤销确认超时。');
    if (result?.submissionRejected === true || (result?.submitted !== true && result?.submissionAttempted !== true)) {
      notify(result?.message || '这项操作未提交。请刷新核对后重试。', 'warning');
      return;
    }

    officialMessage = result.submitted !== true ? result.message : '';
    const previous = snapshot.result.forms.filter(entry => sameLeave(entry, form) && entry.status === 'CANCEL');
    await verifyAttendanceForms(source, snapshot, forms => {
      if (officialForm) return forms.some(entry => entry.processId === officialForm.processId && entry.status === 'CANCEL');
      const current = forms.filter(entry => sameLeave(entry, form));
      return !current.some(entry => entry.status === form.status) &&
        current.filter(entry => entry.status === 'CANCEL').length === previous.length + 1;
    }, '「我的表单」暂未核实这张请假单已撤销。', officialForm && { ...officialForm, status: 'CANCEL' }, scopedWithdrawal);
    notify('请假单已撤销。');
  } catch (error) {
    requiresRefresh = true;
    const heading = submitted ? '提交结果待核实。' : '暂时无法核对这项操作。';
    notify([heading, officialMessage, error.message, '请先刷新核对。'].filter(Boolean).join(' '), 'warning');
  }
}

async function stageAction(event) {
  event.preventDefault();
  if (busy || requiresRefresh || !pending || snapshotTabId === null) return;
  const command = pending;
  if (command.operation === 'punch') return submitPunchCorrection(command);
  const tabId = snapshotTabId;
  if (command.operation === 'apply') {
    const { row, plan, calendarSlot } = command;
    const kind = new FormData(ui.actionForm).get('kind');
    const latestPlan = planApplication(command, kind);
    if (!plan || kind !== command.kind || !latestPlan || !samePeriod(plan, latestPlan)) {
      updateApplicationPreview();
      if (pending.plan) ui.actionHelp.textContent += ' 请核对更新后的时段，再次确认提交。';
      return;
    }
    const future = Boolean(command.futureDate);
    if (future && findLeaveConflicts(plan, attendanceSnapshot.result.forms).length) return updateApplicationPreview();
    const description = ui.leaveDescription.value.trim() || (future ? futureLeaveDescription : '');
    if (description.length > descriptionLimit) {
      ui.actionHelp.textContent = '请假说明最多 200 字。';
      return;
    }
    ui.dialog.close();
    return runLeaveRequests({ entries: [{ row, plan, calendarSlot, future }], description, kind, tabId,
      period: attendanceSnapshot.result.period, single: true });
  }
  ui.dialog.close();
  setBusy(true);
  notify('正在重新核对这条记录…');
  try {
    await navigator.locks.request('we-time-batch-leave', { ifAvailable: true }, async lock => {
      if (!lock) {
        notify('另一个工作台正在处理请假，请等本次完成后重试。', 'warning');
        return;
      }
      await submitWithdrawal(command, tabId);
    });
  } catch {
    notify('暂时无法开始操作。请刷新工作台后重试。', 'warning');
  } finally {
    setBusy(false);
  }
}

const approval = createApprovalPanel({
  findCurrentSource, isBusy: () => busy, setBusy, onConnected, onConnectNeeded: showConnect,
  canContinue: () => activeView === 'approval' && awaitingLogin === null && document.hasFocus(),
});
const calendar = createAttendanceCalendar({
  selectRow, anomalyTime, createPunchAction, createSlotLeaveAction, createFutureLeaveAction, punchSlotState, approverField,
});

function refreshCurrent() {
  return activeView === 'approval' ? approval.refresh() : refresh();
}

function selectTab(view, focus = false) {
  if (busy || activeView === view) return;
  activeView = view;
  for (const [index, pane] of views.entries()) {
    const selected = pane === view;
    tabs[index].setAttribute('aria-selected', String(selected));
    tabs[index].tabIndex = selected ? 0 : -1;
    byId(pane + '-panel').hidden = !selected;
    if (selected && focus) tabs[index].focus();
  }
  if (view === 'approval' ? !approval.hasLoaded() : snapshotTabId === null) refreshCurrent();
  else if (view === 'approval') void approval.recheckOnReturn();
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(views[index]));
  tab.addEventListener('keydown', event => {
    const vertical = ui.workbenchTabs.getAttribute('aria-orientation') === 'vertical';
    const arrows = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    const destination = { [arrows[0]]: 1 - index, [arrows[1]]: 1 - index, Home: 0, End: 1 }[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    selectTab(views[destination], true);
  });
}

function setupBridgeWeather() {
  let weather;
  return () => {
    const { workbenchTheme, backgroundMotion } = document.body.dataset;
    if (workbenchTheme !== 'bridge') {
      weather?.destroy();
      weather = undefined;
      return;
    }
    weather ??= createBridgeWeather(byId('bridge-atmosphere'));
    weather.setPlaying(backgroundMotion === 'playing');
  };
}

function setupWorkbenchTheme(syncBridge) {
  const key = 'we-time-workbench-theme';
  const wideLayout = window.matchMedia('(min-width: 900px)');
  const updateTabOrientation = () => {
    const vertical = wideLayout.matches && document.body.dataset.workbenchTheme === 'lunar';
    ui.workbenchTabs.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
  };
  const apply = value => {
    const theme = value === 'lunar' || value === 'minimal' ? value : 'bridge';
    document.body.dataset.workbenchTheme = theme;
    ui.workbenchTheme.value = theme;
    syncBridge();
    updateTabOrientation();
    syncAttendanceLayout();
    syncLeaveSelection();
    return theme;
  };
  let saved;
  try {
    saved = window.localStorage.getItem(key);
  } catch { /* The default theme works without storage. */ }
  apply(saved);
  wideLayout.addEventListener('change', updateTabOrientation);
  ui.workbenchTheme.addEventListener('change', () => {
    const theme = apply(ui.workbenchTheme.value);
    try {
      window.localStorage.setItem(key, theme);
    } catch { /* Keep the choice for this workbench session. */ }
  });
}

function setupBackgroundMotion(syncBridge) {
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const key = 'we-time-background-motion';
  let saved;
  try {
    saved = window.localStorage.getItem(key);
  } catch { /* The system preference still applies if storage is unavailable. */ }
  const update = () => {
    const playing = saved === 'playing' || (saved !== 'paused' && !preference.matches);
    document.body.dataset.backgroundMotion = playing ? 'playing' : 'paused';
    ui.backgroundMotion.textContent = playing ? '暂停背景动效' : '播放背景动效';
    syncBridge();
  };
  ui.backgroundMotion.addEventListener('click', () => {
    saved = document.body.dataset.backgroundMotion === 'playing' ? 'paused' : 'playing';
    try {
      window.localStorage.setItem(key, saved);
    } catch { /* Keep the choice for this workbench session. */ }
    update();
  });
  preference.addEventListener('change', update);
  update();
}

function updateIdle() {
  return !busy && awaitingLogin === null && !document.querySelector('dialog[open]');
}

async function reloadExtensionWhenIdle(_version, prepare) {
  if (!updateIdle() || !navigator.locks || typeof chrome.runtime.reload !== 'function') return false;
  const options = { ifAvailable: true };
  return navigator.locks.request('we-time-batch-leave', options, async leaveLock => {
    if (!leaveLock) return false;
    return navigator.locks.request('we-time-batch-approval', options, async approvalLock => {
      if (!approvalLock || !updateIdle()) return false;
      if (prepare) {
        setBusy(true);
        try {
          if (!await prepare()) return false;
        } finally {
          setBusy(false);
        }
      }
      chrome.runtime.reload();
      return true;
    });
  });
}

const syncBridge = setupBridgeWeather();
setupWorkbenchTheme(syncBridge);
setupBackgroundMotion(syncBridge);
if (typeof ResizeObserver === 'function') {
  const toolbarObserver = new ResizeObserver(([toolbar]) => {
    ui.table.style.setProperty('--leave-toolbar-height', `${toolbar.borderBoxSize[0].blockSize}px`);
  });
  toolbarObserver.observe(byId('leave-toolbar'), { box: 'border-box' });
}
mountExtensionUpdate({
  button: byId('extension-update'),
  status: byId('extension-update-status'),
  idle: updateIdle,
  reloadWhenIdle: reloadExtensionWhenIdle,
});
chrome.storage.onChanged?.addListener((changes, area) => {
  const change = changes[tenantSettingsKey];
  if (area !== 'local' || !change) return;
  const previous = resolveTenantSettings(change.oldValue);
  const current = resolveTenantSettings(change.newValue);
  if (previous?.companyCode !== current?.companyCode || previous?.appId !== current?.appId) {
    window.location.reload();
  }
});
ui.inspectorClose.addEventListener('click', () => closeDocumentInspector(true));
ui.inspector.addEventListener('cancel', event => {
  event.preventDefault();
  closeDocumentInspector(true);
});
ui.connect.addEventListener('click', connect);
byId('estimate-close').addEventListener('click', () => ui.estimateDialog.close());
ui.estimate.addEventListener('click', async () => {
  if (busy || snapshotTabId === null || activeView !== 'attendance') return;
  const period = estimatePeriod();
  const status = byId('estimate-status');
  const values = byId('estimate-values');
  values.hidden = true;
  status.hidden = false;
  status.textContent = '正在读取打卡记录和调休单…';
  byId('estimate-period').textContent = period.start + ' 至 ' + period.end + '（含首尾两天）';
  ui.estimateDialog.showModal();
  setBusy(true);
  try {
    const source = await findCurrentSource({ includeDiscarded: true });
    if (!source || source.id !== snapshotTabId) throw new Error('请刷新核对后重新估算。');
    const recovery = await refreshSleepingSource(source, message => { status.textContent = message; });
    if (recovery?.error) throw new Error(recovery.message);
    const session = await checkSourceSession(source);
    if (!session?.ok) throw new Error(session?.message || '请重新完成飞书认证。');
    const result = await readAttendance(source, { estimate: period });
    if (result.error) throw new Error(result.message);
    if (!ui.estimateDialog.open) return;
    for (const key of ['earned', 'approved', 'pending', 'available']) {
      byId('estimate-' + key).textContent = Number(result[key].toFixed(2)) + ' 小时';
    }
    status.hidden = true;
    values.hidden = false;
  } catch (error) {
    status.textContent = error?.message || '暂时无法估算，请稍后重试。';
  } finally {
    setBusy(false);
  }
});

ui.calendarCurrent.addEventListener('click', () => switchCalendarPage(0));
ui.calendarPrev.addEventListener('click', () => switchCalendarPage(calendarPage - 1));
ui.calendarNext.addEventListener('click', () => switchCalendarPage(calendarPage + 1));
ui.futureLeave.addEventListener('click', () => {
  const tomorrow = attendanceTime(Date.now() + 86_400_000).slice(0, 10);
  review({ operation: 'apply', futureDate: tomorrow });
});
ui.refresh.addEventListener('click', () => {
  if (busy) return;
  if (displayedBatch) displayedBatch.dismissed = true;
  hideLeaveProgress();
  return refresh({ refreshForms: true });
});
for (const [control, calendar] of [[ui.selectAll, false], [ui.calendarSelectAll, true]]) {
  control.addEventListener('change', () => {
    if (busy || requiresRefresh || !attendanceSnapshot || calendarVisible() !== calendar) return;
    selectedRows.clear();
    if (control.checked) {
      for (const id of leaveChoices(calendar).entries.keys()) selectedRows.add(id);
    }
    syncLeaveSelection();
  });
}
ui.batchKind.addEventListener('change', syncLeaveSelection);
ui.batchStart.addEventListener('click', () => startLeaveBatch(false));
for (const minutes of lateTransferLimits) {
  const option = element('option', `${minutes / 60} 小时`);
  option.value = String(minutes);
  ui.autoLimit.append(option);
}
ui.autoLimit.value = String(defaultLateTransferLimit);
updateTransferHint();
ui.autoLimit.addEventListener('change', () => {
  updateTransferHint();
  if (ui.notice.dataset.source === 'auto-transfer') notify('');
});
mountTransferSettings(() => notify('一键调休的请假理由已保存。', '', 'auto-transfer'));
ui.autoStart.addEventListener('click', () => startLeaveBatch(true));
ui.calendarBatchCancel.addEventListener('click', dismissLeaveBatch);
ui.calendarBatchConfirm.addEventListener('click', confirmLeaveBatch);
ui.calendarBatchDialog.addEventListener('close', () => {
  if (!ui.calendarBatchDialog.open) leaveBatchReview = null;
});
ui.batchStop.addEventListener('click', () => {
  if (!activeBatch) return;
  activeBatch.stop = true;
  renderLeaveBatch(activeBatch, '正在停止后续提交');
});
ui.kindChoice.addEventListener('change', updateApplicationPreview);
ui.futureStart.addEventListener('input', () => {
  const start = ui.futureStart.value;
  if (start && (ui.futureEnd.value === ui.futureEnd.min || ui.futureEnd.value < start)) ui.futureEnd.value = start;
  ui.futureEnd.min = start || ui.futureStart.min;
  updateApplicationPreview();
});
ui.futureEnd.addEventListener('input', updateApplicationPreview);
ui.calendarLeaveStart.addEventListener('input', updateApplicationPreview);
ui.calendarLeaveEnd.addEventListener('input', updateApplicationPreview);
ui.leaveDescription.addEventListener('input', () => {
  if (pending?.operation === 'apply') pending.manualDescription = ui.leaveDescription.value.trim();
});
ui.actionForm.addEventListener('submit', stageAction);
ui.dismiss.addEventListener('click', () => ui.dialog.close());
ui.dialog.addEventListener('cancel', event => {
  if (busy && pending?.operation === 'punch') event.preventDefault();
});
ui.dialog.addEventListener('close', () => { pending = null; });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void finishPendingLogin();
    if (activeView === 'approval' && awaitingLogin === null) void approval.recheckOnReturn();
  }
});
window.addEventListener('focus', () => {
  if (activeView === 'approval' && awaitingLogin === null) void approval.recheckOnReturn();
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId === awaitingLogin && (change.url || change.status === 'complete')) return finishPendingLogin();
});
chrome.tabs.onRemoved.addListener(tabId => {
  if (tabId !== awaitingLogin) return;
  awaitingLogin = null;
  preferredTabId = null;
  ui.refresh.hidden = true;
  showConnect('飞书登录页已关闭。点「飞书认证」重试。');
});
refresh({ autoConnect: true });
