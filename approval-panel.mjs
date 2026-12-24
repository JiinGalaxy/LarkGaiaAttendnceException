import { readApprovalQueue, recheckApprovalResult, submitApprovalBatch } from './approval-page.mjs';
import { submitBoundApproval, submitLeaveApproval, supportsBoundApproval } from './approval-api.mjs';
import { isOrdinaryLeave } from './approval-api-records.mjs';
import { approvalApiRequest } from './approval-api-transport.mjs';
import { historyMonth, readApprovalApi, readApprovalResultApi, readMonthlyApprovals } from './approval-read-api.mjs';
import { approvalReadRequest } from './approval-read-transport.mjs';
import { transferLeaveName } from './we-time-model.mjs';
import { adjacentChineseHolidays } from './china-holiday-calendar.mjs';
import { findSource, refreshSleepingSource, runInSource, waitForSourceResult, watchSourceMessages } from './source-session.mjs';
import { createProgressCard, element } from './progress-card.mjs';

const queueWaitMs = 35_000;
const approvalWaitMs = 60_000;
const recheckWaitMs = 15_000;
const recheckDelays = [0, 1500, 4000];
const followUpDelays = [3000, 8000, 20_000];
const followUpWaitMs = 45_000;
const approvalLock = 'we-time-batch-approval';
const queueTimeout = { error: 'QUEUE_TIMEOUT', message: 'WE-Time 读取待办超时，请刷新待办。' };
const approvalTimeout = Symbol('approval response timed out');
const approvalProgress = {
  pending: '正在核对官方待办',
  submit: '正在向 WE-Time 提交同意',
  verify: '正在回查审批结果',
};

function waitForResponse(operation, milliseconds, fallback) {
  return waitForSourceResult(operation, milliseconds, () => fallback);
}

function readPageQueue(source, { refresh = false, waitMs = queueWaitMs, includeExceptionTimes = true, skipExceptionTimeIds } = {},
  timeout = waitMs) {
  const query = {};
  if (refresh) query.refresh = true;
  if (!includeExceptionTimes) query.includeExceptionTimes = false;
  if (skipExceptionTimeIds?.length) query.skipExceptionTimeIds = skipExceptionTimeIds;
  if (timeout + 500 < waitMs || (refresh && waitMs !== queueWaitMs)) {
    query.expiresAt = Date.now() + Math.max(0, timeout - 500);
    if (!refresh) query.skipExceptionTimeIds ??= [];
  }
  const args = Object.keys(query).length ? [query] : [];
  return waitForResponse(runInSource(source, readApprovalQueue, args, {
    background: true, allowInactiveRead: true,
  }), timeout, queueTimeout);
}

function readApprovalTransport(source, deadline) {
  return command => runInSource(source, approvalReadRequest, [{ ...command, expiresAt: deadline }], {
    background: true, allowInactiveRead: true, world: 'MAIN',
  });
}

const terminalReadError = result => ['LOGIN_REQUIRED', 'APPROVAL_DIALOG_OPEN', 'DRAFT_OPEN', 'SOURCE_SLEEPING', 'BUSY']
  .includes(result?.error);

async function readQueue(source, { refresh = false, waitMs = queueWaitMs, includeExceptionTimes = true,
  includeDetails = includeExceptionTimes } = {}) {
  const end = Date.now() + waitMs;
  const deadline = Math.min(Date.now() + 12_000, end - 1_000);
  const result = await readApprovalApi(readApprovalTransport(source, deadline), {
    includeExceptionTimes, includeDetails, deadline, allowPartial: true,
  });
  if (result.complete || terminalReadError(result)) return result;
  const partial = verifiedQueue(result);
  const remaining = end - Date.now();
  if (remaining <= 0) return partial ? result : queueTimeout;
  if (!partial) return readPageQueue(source, { refresh, waitMs, includeExceptionTimes }, remaining);
  const missingClocks = new Set(result.missingDetails?.filter(detail => detail.clock).map(detail => detail.id));
  const skipExceptionTimeIds = includeExceptionTimes ? partial.items
    .filter(item => attendanceExceptionTitle.test(item.title) && !missingClocks.has(item.id)).map(item => item.id) : undefined;
  const page = await safelyRead(() => readPageQueue(source, { refresh, waitMs, includeExceptionTimes, skipExceptionTimeIds }, remaining));
  return mergeApprovalReads(result, page);
}

function verifiedQueue(result) {
  if (result?.error || !Array.isArray(result?.items)) return null;
  const complete = result.complete === true;
  if (!complete && !result.items.length) return null;
  const seen = new Set();
  for (const item of result.items) {
    if (![item?.id, item?.title, item?.applicant].every(value => typeof value === 'string' && value.trim())
        || seen.has(item.id)) return null;
    seen.add(item.id);
  }
  return { items: result.items, complete };
}

function mergeApprovalReads(api, page) {
  if (terminalReadError(page)) return page;
  const fallback = verifiedQueue(page);
  if (!fallback?.complete || fallback.items.length !== api.total) return api;
  const byId = new Map(api.items.map(item => [item.id, item]));
  const pageIds = new Set(fallback.items.map(item => item.id));
  if (api.items.some(item => !pageIds.has(item.id))) return api;
  const missingDetails = new Map(api.missingDetails?.map(item => [item.id, item]));
  const items = fallback.items.map(card => {
    const item = byId.get(card.id);
    if (!item) return card;
    const missing = missingDetails.get(item.id);
    return { ...item,
      ...(missing?.clock && exceptionClock(card) ? { exceptionTime: card.exceptionTime } : {}),
      ...(missing?.reason && card.reason ? { detailReason: card.reason } : {}),
      ...(missing?.description && typeof card.description === 'string' ? { detailDescription: card.description } : {}),
    };
  });
  return { items, complete: true, total: api.total };
}

function sameRecord(a, b) {
  return a.id === b.id && (!a.native || !b.native || sameNative(a.native, b.native)) &&
    a.title === b.title && a.applicant === b.applicant &&
    a.period === b.period && a.summary === b.summary &&
    a.reason === b.reason && a.description === b.description && a.employeeNumber === b.employeeNumber;
}

function sameNative(left, right) {
  return left?.formType === right?.formType && left.processId === right.processId && left.workItemId === right.workItemId &&
    left.isNewWorkflow === right.isNewWorkflow &&
    left.taskIds.length === right.taskIds.length && left.taskIds.every(key => right.taskIds.includes(key));
}

const attendanceExceptionTitle = /^(?:(?:attendance )?exception (?:complaint|application|appeal) form|(?:考勤|打卡)?异常(?:申诉|申请)单)(?:\s*[-–—:：]\s*.+)?$/i;
const leaveCancellationTitle = /^(?:leave cancellation (?:request )?form|销假申请单|撤销请假申请单)(?:\s*[-–—:：]\s*.+)?$/i;
const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function exceptionClock(item) {
  return attendanceExceptionTitle.test(item.title) && typeof item.exceptionTime === 'string' &&
    clockTime.test(item.exceptionTime) ? item.exceptionTime : '';
}

async function bindPageApproval(source, record) {
  const formType = attendanceExceptionTitle.test(record.title) ? 'ExceptionHandlingprocess'
    : leaveCancellationTitle.test(record.title) ? 'PROCESSCANCELFORM' : null;
  if (!formType) return {};
  const deadline = Date.now() + 8_000;
  const reviewedClock = exceptionClock(record);
  const includeDetails = record.detailReason !== undefined || record.detailDescription !== undefined;
  const result = await readApprovalApi(readApprovalTransport(source, deadline), {
    formTypes: [formType], includeExceptionTimes: Boolean(reviewedClock), includeDetails, deadline,
  });
  if (terminalReadError(result)) return { message: result.message || '当前 WE-Time 会话不可用。请刷新待办。' };
  if (!result.complete) return {};
  const official = result.items.find(item => item.id === record.id);
  if (!official || official.native.formType !== formType || !sameRecord(official, record) ||
      (reviewedClock && reviewedClock !== exceptionClock(official)) || (includeDetails &&
        (official.detailReason !== record.detailReason || official.detailDescription !== record.detailDescription))) {
    return { message: '接口中的单据已变化或不在待办中，请刷新并重新核对。' };
  }
  return { official };
}

function displayedPeriod(item) {
  const period = typeof item.period === 'string' ? item.period.trim() : '';
  if (!attendanceExceptionTitle.test(item.title)) return period;
  const clock = exceptionClock(item);
  if (clock) return [period, clock].filter(Boolean).join(' ');
  return [period, '时间未列出'].filter(Boolean).join(' · ');
}

function transferLeaveHolidays(item) {
  const leaveName = item.title.split(' - ')[1]?.trim();
  if (item.leaveCode ? String(item.leaveCode).toUpperCase() !== 'A02' : !transferLeaveName.test(leaveName ?? '')) return [];
  if (item.leaveStartDate && item.leaveEndDate) return adjacentChineseHolidays(item.leaveStartDate, item.leaveEndDate);
  const dates = String(item.period ?? '').match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  if (!dates.length || dates.length > 2) return [];
  const [start, end = start] = dates;
  return adjacentChineseHolidays(start, end);
}

function leaveFlags(item) {
  if (item.leaveGrouped || (item.native ? item.native.formType !== 'PROCESSLEAVEFORM' : !isOrdinaryLeave(item))) return null;
  const holidays = transferLeaveHolidays(item);
  const description = item.detailDescription ?? item.description;
  const empty = typeof description === 'string' && !description.trim();
  return holidays.length || empty ? { holidays, empty } : null;
}

function sameLeaveFlags(previous, current) {
  const flags = leaveFlags(current);
  return flags && JSON.stringify(flags) === JSON.stringify(leaveFlags(previous));
}

function recordLabel(item) {
  return [item.title, item.applicant, displayedPeriod(item)].filter(Boolean).join(' · ');
}

function detailCell(value) {
  const detail = typeof value === 'string' ? value.trim() : '';
  return element('td', detail || '—', 'approval-detail');
}

const outcomeLabels = {
  approved: '已同意',
  rejected: '已驳回',
  accepted: '已提交',
  'not-submitted': '未提交',
  pending: '仍在待办',
  removed: '已移出待办',
  'read-failed': '读取待办失败',
};

const stepLabels = ['等待处理', '核对单据', '提交结果', '流程结束'];
const progressStages = {
  waiting: [0, 'current'],
  review: [1, 'current'],
  submit: [2, 'current'],
  paused: [2, 'paused'],
  approved: [3, 'complete'],
  'not-submitted': [1, 'stopped'],
  stopped: [0, 'stopped'],
};
const receiptNote = 'WE-Time 已返回成功。';

const decisionStatus = decision => decision === 'reject' ? 'rejected' : 'approved';

function approvalOutcome(id, result, decision) {
  if (result === approvalTimeout) {
    return { status: 'unconfirmed' };
  }
  if (result?.error && result.submissionAttempted !== true) {
    return { status: 'not-submitted', message: result.message };
  }
  const outcome = result?.results?.[0];
  if (result?.ok === true && Array.isArray(result.results) && result.results.length === 1 &&
      outcome?.id === id && ['accepted', decisionStatus(decision), 'unconfirmed', 'not-submitted'].includes(outcome.status)) return outcome;
  return { status: 'unconfirmed' };
}

const successful = entry => entry.accepted || entry.outcome.status === decisionStatus(entry.decision);
const unresolved = entry => !['accepted', decisionStatus(entry.decision), 'not-submitted'].includes(entry.outcome.status);
const hasPending = (queue, id, target) => queue.items.some(item => item.id === id ||
  (target && item.native && [item.native.workItemId, ...item.native.taskIds]
    .some(key => key === target.workItemId || target.taskIds.includes(key))));
const canVerify = entry => entry && (entry.verified || entry.apiTarget || entry.nativeCheck || entry.historyWasAbsent || entry.sawSuccess);

function batchCanResume(batch) {
  const entry = batch?.outcomes.at(-1);
  return Boolean(entry && batch.outcomes.length < batch.records.length &&
    (successful(entry) || (entry.outcome.status !== 'not-submitted' && canVerify(entry))));
}

async function safelyRead(operation) {
  try { return await operation(); } catch { return null; }
}

function watchPageProgress(source, onProgress) {
  const phases = ['review', 'submit', 'accepted'];
  let lastPhase = -1;
  return watchSourceMessages(source.id, 'we-time-approval-progress', message => {
    const next = phases.indexOf(message.phase);
    if (next <= lastPhase) return;
    lastPhase = next;
    onProgress(message.phase);
  });
}

export function createApprovalPanel({ findCurrentSource, isBusy, setBusy, onConnected, onConnectNeeded, canContinue = () => true }) {
  const byId = id => document.getElementById(id);
  const ui = {
    refresh: byId('refresh-approvals'),
    tabs: [byId('pending-tab'), byId('processed-tab')],
    pendingPanel: byId('pending-panel'),
    processedPanel: byId('processed-panel'),
    processedCount: byId('processed-count'),
    processedRecords: byId('processed-records'),
    processedRows: byId('processed-rows'),
    notice: byId('approval-notice'),
    queue: byId('approval-queue'),
    queueStatus: byId('approval-queue-status'),
    queueDetail: byId('approval-queue-detail'),
    results: byId('approval-results'),
    records: byId('approval-records'),
    count: byId('approval-count'),
    rows: byId('approval-rows'),
    selectAll: byId('approval-select-all'),
    agree: byId('approval-agree'),
    reject: byId('approval-reject'),
    flagged: byId('approval-flagged'),
    dialog: byId('approval-dialog'),
    form: byId('approval-form'),
    title: byId('approval-action-title'),
    previewCount: byId('approval-preview-count'),
    preview: byId('approval-preview'),
    help: byId('approval-action-help'),
    opinion: byId('approval-opinion'),
    dialogNotice: byId('approval-dialog-notice'),
    dismiss: byId('approval-dismiss'),
    copy: byId('approval-copy'),
    confirm: byId('approval-confirm'),
  };

  let historyOpen = false;
  let history = null;
  let items = [];
  let sourceTabId = null;
  let selected = new Set();
  const flags = new Map();
  let pending = null;
  let refreshRequired = false;
  let completeQueue = false;
  let lastBatch = null;
  let displayedBatch = null;
  let followUpTimer;
  const stillChecking = new Map();
  const resultProgress = new Map();

  function notify(message, tone = '') {
    ui.notice.textContent = message;
    ui.notice.hidden = !message;
    ui.notice.dataset.tone = tone;
  }

  function announceReadyQueue() {
    if (items.length) notify('');
    else notify('当前没有需要我审批的内容', 'empty');
  }

  function notifyProgress(batch, message) {
    notify(displayedBatch === batch ? message : '正在核对 WE-Time 待审核清单…');
  }

  function dialogMessage(message) {
    ui.dialogNotice.textContent = message;
    ui.dialogNotice.hidden = !message;
  }

  function dismissBatchView() {
    displayedBatch = null;
    resultProgress.clear();
    ui.results.replaceChildren();
    ui.results.hidden = true;
    ui.queue.hidden = true;
    ui.queueStatus.textContent = '';
    ui.queueDetail.textContent = '';
    ui.queueDetail.hidden = true;
  }

  function startBatchView(batch) {
    dismissBatchView();
    displayedBatch = batch;
    ui.queueStatus.textContent = '正在核对所选待办';
    ui.results.replaceChildren(...batch.records.map(record => {
      const view = createProgressCard(recordLabel(record), stepLabels, '单据审批进度');
      view.card.dataset.approvalStage = 'waiting';
      view.update(...progressStages.waiting);
      resultProgress.set(record.id, view);
      return view.card;
    }));
    ui.results.hidden = false;
    ui.queue.hidden = false;
  }

  function setProgress(batch, id, stage, note = '') {
    if (displayedBatch !== batch) return;
    const view = resultProgress.get(id);
    if (!view) return;
    view.card.dataset.approvalStage = stage;
    view.update(...progressStages[stage], note);
  }

  function showResult(batch, entry) {
    const { record, outcome } = entry;
    if (displayedBatch !== batch) return;
    const label = outcomeLabels[outcome.status];
    const detail = typeof outcome.message === 'string' ? outcome.message.trim() : '';
    const stage = entry.progressStage ?? (successful(entry) || entry.receiptAccepted ? 'approved' : unresolved(entry) ? 'paused' : outcome.status);
    const note = unresolved(entry)
      ? (entry.receiptAccepted ? 'WE-Time 已返回成功，待办同步暂未核实。' : 'WE-Time 审批结果尚未确认。') : '';
    setProgress(batch, record.id, stage, [label, detail, note].filter(Boolean).join(' · '));
  }

  function isQueueLocked() {
    return isBusy() || refreshRequired || !completeQueue;
  }

  function syncControls() {
    const locked = isQueueLocked();
    const selectable = items.filter(item => !stillChecking.has(item.id));
    ui.refresh.disabled = isBusy();
    for (const tab of ui.tabs) tab.setAttribute('aria-disabled', String(isBusy()));
    ui.agree.disabled = ui.reject.disabled = locked || !selected.size;
    const marked = selectable.filter(item => flags.has(item.id)).length;
    ui.flagged.textContent = '一键驳回（' + marked + '）';
    ui.flagged.disabled = locked || !marked;
    ui.selectAll.disabled = locked || !selectable.length;
    ui.selectAll.checked = selectable.length > 0 && selected.size === selectable.length;
    ui.selectAll.indeterminate = selected.size > 0 && selected.size < selectable.length;
    ui.count.textContent = '已选 ' + selected.size + ' 张 / ' + (completeQueue ? '共 ' : '已加载 ') + items.length + ' 张';
    for (const checkbox of ui.rows.querySelectorAll('input[type="checkbox"]')) {
      checkbox.checked = selected.has(checkbox.value);
      checkbox.disabled = locked || stillChecking.has(checkbox.value);
    }
    for (const button of ui.rows.querySelectorAll('button.approval-record-action')) {
      button.disabled = locked || stillChecking.has(button.value);
    }
  }

  function clearHistory() {
    history = null;
    ui.processedRows.replaceChildren();
    ui.processedRecords.hidden = true;
    ui.processedCount.textContent = '';
  }

  function reset() {
    clearHistory();
    clearTimeout(followUpTimer);
    lastBatch = null;
    stillChecking.clear();
    sourceTabId = null;
    items = [];
    selected = new Set();
    refreshRequired = false;
    completeQueue = false;
    dismissBatchView();
    ui.rows.replaceChildren();
    ui.records.hidden = true;
    syncControls();
  }

  function showItems(queue, id, { announce = true } = {}) {
    const reviewed = lastBatch?.sourceId === id ? lastBatch.outcomes.map(entry => entry.record) : [];
    const previous = sourceTabId === id
      ? new Map([...reviewed, ...items].filter(exceptionClock).map(item => [item.id, item])) : new Map();
    sourceTabId = id;
    items = queue.items.map(item => {
      const earlier = previous.get(item.id);
      return earlier && sameRecord(earlier, item) && !exceptionClock(item)
        ? { ...item, exceptionTime: earlier.exceptionTime } : item;
    });
    completeQueue = queue.complete;
    flags.clear();
    refreshRequired = false;
    selected = new Set();
    ui.rows.replaceChildren();
    for (const item of items) {
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.value = item.id;
      checkbox.setAttribute('aria-label', '选择 ' + recordLabel(item));
      checkbox.addEventListener('change', () => {
        if (isQueueLocked() || stillChecking.has(item.id)) return;
        if (checkbox.checked) selected.add(item.id);
        else selected.delete(item.id);
        syncControls();
      });
      const choose = element('td');
      choose.append(checkbox);
      const request = element('td');
      request.append(element('strong', item.title));
      if (typeof item.summary === 'string' && item.summary.trim()) {
        request.append(element('p', item.summary, 'muted'));
      }
      const flag = leaveFlags(item);
      if (flag) flags.set(item.id, flag);
      const holidays = flag?.holidays ?? [];
      const row = element('tr', '', holidays.length ? 'approval-holiday-row' : flag?.empty ? 'approval-blank-row' : '');
      const period = element('td', displayedPeriod(item) || '未列出');
      if (holidays.length) {
        period.append(element('p', '相邻休假日 ' + holidays.map(({ date, name }) => `${date} ${name}`).join('、'),
          'approval-holiday-reminder'));
      }
      const actions = element('td');
      actions.append(recordActions(item));
      const description = flag?.empty ? element('td', '说明为空', 'approval-blank-reminder')
        : detailCell(item.detailDescription ?? item.description);
      row.append(choose, request, element('td', item.applicant),
        period, detailCell(item.detailReason ?? item.reason), description, actions);
      ui.rows.append(row);
    }
    ui.records.hidden = !items.length;
    syncControls();
    if (!announce) return;
    if (!completeQueue) notify('待办清单尚未读齐。请刷新待办后再核对。', 'warning');
    else announceReadyQueue();
  }

  function readFailed(result) {
    if (result?.error === 'LOGIN_REQUIRED') {
      onConnectNeeded(result.message || 'WE-Time 登录已失效，请重新连接。', true);
    } else {
      notify(result?.message || '本次未读齐待审核清单，请刷新待办。', 'warning');
    }
  }

  async function refresh({ force = false, dismissProgress = false, recoverSleeping = false } = {}) {
    if (isBusy() || ui.dialog.open) return;
    if (historyOpen) return refreshHistory();
    if (dismissProgress) dismissBatchView();
    clearTimeout(followUpTimer);
    const reread = force || refreshRequired;
    const batch = lastBatch;
    setBusy(true);
    if (!batch) reset();
    notify('正在读取 WE-Time 待审核清单…');
    try {
      const source = await findCurrentSource({ includeDiscarded: recoverSleeping });
      if (!source) {
        onConnectNeeded();
        return;
      }
      if (recoverSleeping) {
        const recovery = await refreshSleepingSource(source, notify);
        if (recovery?.error) {
          readFailed(recovery);
          return;
        }
        if (recovery?.reloaded) notify('正在读取 WE-Time 待审核清单…');
      }
      if (batch && batch.sourceId === source.id) {
        await navigator.locks.request(approvalLock, { ifAvailable: true }, async lock => {
          if (!lock) {
            notify('另一个工作台正在处理审批，本工作台稍后再核对。', 'warning');
            return;
          }
          const latestIds = new Set(batch.outcomes.map(entry => entry.record.id));
          const earlier = [...stillChecking.values()].filter(entry => !latestIds.has(entry.record.id));
          const refreshed = await refreshBatch(source, batch, [...batch.outcomes, ...earlier], [0], null, {
            waitMs: batchCanResume(batch) ? followUpWaitMs : recheckWaitMs,
          });
          if (refreshed) onConnected(source);
          if (lastBatch === batch && refreshed?.complete && batchCanResume(batch) &&
              successful(batch.outcomes.at(-1)) && canContinue()) {
            batch.followUp = 0;
            await continueBatch(source, batch, refreshed, earlier);
          } else if (lastBatch === batch) showBatch(batch, refreshed, earlier);
        });
        return;
      }
      if (batch && source.id !== batch.sourceId) reset();
      const result = await readQueue(source, { refresh: reread });
      const next = verifiedQueue(result);
      if (!next) {
        readFailed(result);
        return;
      }
      onConnected(source);
      showItems(next, source.id);
    } catch {
      onConnectNeeded('暂时无法读取待审核清单。请重新连接或刷新待办。');
    } finally {
      setBusy(false);
      scheduleFollowUp();
    }
  }

  function recordActions(item) {
    const actions = element('div', '', 'actions approval-row-actions');
    const label = recordLabel(item);
    for (const [decision, text, style] of [['agree', '同意', 'primary'], ['reject', '驳回', 'secondary']]) {
      const button = element('button', text, 'button compact approval-record-action ' + style);
      button.type = 'button';
      button.value = item.id;
      button.setAttribute('aria-label', text + ' ' + label);
      button.addEventListener('click', () => review(decision, item.id));
      actions.append(button);
    }
    return actions;
  }

  function previewFlagged(draft) {
    const records = draft.records;
    const checks = [];
    const red = records.filter(item => flags.get(item.id).holidays.length).length;
    const orange = records.filter(item => flags.get(item.id).empty).length;
    const overlap = red + orange - records.length;
    function sync() {
      draft.records = records.filter((_, i) => checks[i].checked);
      ui.previewCount.textContent = '临近节假日 ' + red + ' 张 · 说明为空 ' + orange + ' 张' +
        (overlap ? ' · 其中 ' + overlap + ' 张同时符合两项' : '') + ' · 已选 ' + draft.records.length + ' / ' + records.length + ' 张';
      ui.confirm.disabled = !draft.records.length;
      ui.confirm.textContent = '确认驳回 ' + draft.records.length + ' 张';
    }
    ui.title.textContent = '一键驳回';
    ui.help.textContent = '可取消勾选。确认后只驳回上方勾选的请假单，整批结束后刷新待办。';
    ui.preview.replaceChildren(...records.map(item => {
      const { holidays, empty } = flags.get(item.id);
      const check = element('input');
      check.type = 'checkbox';
      check.checked = true;
      checks.push(check);
      check.addEventListener('change', sync);
      const detail = element('span');
      detail.append(element('strong', recordLabel(item)));
      if (holidays.length) detail.append(element('span',
        '相邻休假日 ' + holidays.map(day => day.date + ' ' + day.name).join('、'), 'approval-holiday-reminder'));
      detail.append(empty ? element('span', '说明为空', 'approval-blank-reminder') :
        element('span', '详细说明 ' + (item.detailDescription || item.description || '未列出'), 'muted'));
      const label = element('label');
      label.append(check, detail);
      const line = element('li');
      line.append(label);
      return line;
    }));
    sync();
  }

  function review(decision, itemId, marked = false) {
    if (isQueueLocked() || !sourceTabId || ui.dialog.open) return;
    const single = itemId !== undefined;
    const records = items.filter(item => !stillChecking.has(item.id) &&
      (marked ? flags.has(item.id) : single ? item.id === itemId : selected.has(item.id)));
    if (!records.length) return;
    const agree = decision === 'agree';
    const action = agree ? '同意' : '驳回';
    pending = { decision, records, sourceTabId, marked };
    ui.dialog.dataset.flagged = String(marked);
    ui.confirm.disabled = false;
    ui.title.textContent = (single ? '核对' : '核对批量') + action;
    ui.confirm.textContent = (single ? '确认' : '逐条提交') + action;
    if (single) {
      ui.help.textContent = agree
        ? '确认后同意这张单据，并刷新待办。'
        : '确认后按下方意见驳回这张单据，并刷新待办。';
    } else {
      ui.help.textContent = agree
        ? '工作台逐条提交。收到成功回执就继续，整批结束后统一刷新待办。需要填写意见时使用「同意」，也会按 WE-Time 设置采用默认意见。'
        : '确认后，工作台将按下方意见逐条提交驳回，整批结束后统一刷新待办。';
    }
    ui.previewCount.textContent = single ? '本次处理 1 张单据' : '已选 ' + records.length + ' 张单据';
    if (marked) previewFlagged(pending);
    else ui.preview.replaceChildren(...records.map(item => element('li', recordLabel(item))));
    ui.opinion.readOnly = agree;
    ui.opinion.value = agree ? '同意' : '不同意';
    ui.opinion.setCustomValidity('');
    dialogMessage('');
    ui.dialog.showModal();
  }

  function getOpinion() {
    return pending?.decision === 'agree' ? '同意' : ui.opinion.value.trim();
  }

  async function copyOpinion() {
    const opinion = getOpinion();
    if (!opinion) {
      dialogMessage('请先填写审核意见。');
      ui.opinion.focus();
      return;
    }
    try {
      await navigator.clipboard.writeText(opinion);
      dialogMessage('已复制审核意见。');
    } catch {
      ui.opinion.select();
      dialogMessage('已选中审核意见，可使用系统复制快捷键。');
    }
  }

  function showOutcomes(batch, outcomes, refreshed, earlier, detail, checking) {
    const tracked = [...outcomes, ...earlier];
    for (const entry of tracked) {
      if (unresolved(entry)) {
        stillChecking.set(entry.record.id, entry);
        selected.delete(entry.record.id);
      } else stillChecking.delete(entry.record.id);
    }
    const needsCheck = tracked.some(unresolved);
    refreshRequired = refreshed?.complete !== true;
    syncControls();
    if (displayedBatch === batch) {
      const counts = new Map();
      for (const entry of outcomes) {
        showResult(batch, entry);
        const { status } = entry.outcome;
        counts.set(status, (counts.get(status) ?? 0) + 1);
      }
      const summary = [...counts].map(([status, count]) => outcomeLabels[status] + ' ' + count + ' 张');
      if (checking) summary.push('正在统一核对待办');
      else if (!refreshed && !counts.has('read-failed')) summary.push('未能刷新官方待办');
      ui.queueStatus.textContent = summary.length ? summary.join('，') : '审批进度';
      ui.queueDetail.textContent = detail;
      ui.queueDetail.hidden = !detail;
      const checksRemain = earlier.some(unresolved);
      notify(checksRemain ? '仍有较早的审批结果待核实。' : '', checksRemain ? 'warning' : '');
      return;
    }
    if (checking) {
      notify('正在读取 WE-Time 待审核清单…');
    } else if (refreshRequired) {
      notify('待办清单尚未读齐。请刷新待办后再核对。', 'warning');
    } else if (needsCheck) {
      notify('有审批结果待核实，相关单据暂不可重复提交。', 'warning');
    } else {
      const stopped = outcomes.find(entry => !entry.progressStage && entry.outcome.status === 'not-submitted');
      const warning = stopped?.outcome.message || detail;
      if (warning) notify(warning, 'warning');
      else announceReadyQueue();
    }
  }

  function showBatch(batch, queue, earlier = [], checking = false) {
    const waiting = batch.records.slice(batch.outcomes.length);
    const resumable = batchCanResume(batch);
    const following = resumable && batch.followUp < followUpDelays.length;
    const ready = resumable && successful(batch.outcomes.at(-1));
    const waitingMessage = ready ? '返回「我的审核」后继续。' : resumable
      ? '等待上一张核实后继续。' : '批次已停止，本张没有提交。';
    let detail = '';
    if (resumable) {
      detail = `批量审批已暂停在第 ${batch.outcomes.length} / ${batch.records.length} 张。` +
        (ready ? waitingMessage : following ? '工作台将自动回查官方记录，核实后继续。' :
          '暂未核实官方结果，请点「刷新待办」继续核对。');
    } else if (waiting.length) {
      detail = '批量审批已停止。请核对后再选择剩余单据。';
    }
    showOutcomes(batch, [...batch.outcomes, ...waiting.map(record => ({
      record, progressStage: resumable ? 'waiting' : 'stopped',
      outcome: { status: 'not-submitted', message: waitingMessage },
    }))], queue, earlier, detail, checking);
  }

  function scheduleFollowUp() {
    clearTimeout(followUpTimer);
    const batch = lastBatch;
    if (historyOpen || !batchCanResume(batch) || !canContinue() || ui.dialog.open) return;
    const delay = followUpDelays[batch.followUp];
    if (delay === undefined) return;
    followUpTimer = setTimeout(() => {
      if (lastBatch !== batch || !canContinue() || ui.dialog.open) return;
      if (isBusy()) {
        scheduleFollowUp();
        return;
      }
      batch.followUp++;
      void refresh({ force: true });
    }, delay);
  }

  async function recheckEntry(source, batch, entry, delays, initialQueue = null, waitMs = recheckWaitMs) {
    const { record, decision = 'agree' } = entry;
    const confirmedStatus = decisionStatus(decision);
    setProgress(batch, record.id, entry.receiptAccepted ? 'approved' : 'submit',
      entry.receiptAccepted ? receiptNote : '正在自动回查 WE-Time。');
    let freshest = initialQueue;
    let readError = '';
    for (const delay of delays) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const expiresAt = Date.now() + waitMs - 500;
      let result;
      if (!entry.verified && entry.apiTarget) {
        const nativeDeadline = Math.min(expiresAt, Date.now() + 6_000);
        const official = await readApprovalResultApi(readApprovalTransport(source, nativeDeadline), entry.apiTarget,
          { deadline: nativeDeadline, decision });
        const queue = verifiedQueue(official);
        if (official[confirmedStatus] === true) entry.verified = true;
        if (queue?.complete) freshest = queue;
        if ((entry.verified && queue?.complete) || terminalReadError(official)) result = official;
      }
      if (!result && !entry.verified && entry.nativeCheck) {
        const target = entry.nativeTarget;
        const [approved, latest] = await Promise.all([
          safelyRead(() => waitForResponse(entry.nativeCheck(expiresAt), waitMs, false)),
          safelyRead(() => target
            ? waitForResponse(runInSource(source, recheckApprovalResult, [{
              verifyId: record.id, historyWasAbsent: false, target, expiresAt,
            }], { background: true, allowInactiveRead: true }), waitMs, queueTimeout)
            : readQueue(source, { refresh: true, waitMs, includeExceptionTimes: false })),
        ]);
        const verified = verifiedQueue(latest);
        entry.verified = approved === true ||
          (latest?.approved === true && verified?.complete === true && !hasPending(verified, record.id));
        result = latest;
        const remaining = expiresAt - Date.now();
        if (target && !verified?.complete && remaining >= 1500) {
          result = await safelyRead(() => readQueue(source, {
              refresh: true, waitMs: remaining, includeExceptionTimes: false,
          })) ?? latest;
        }
      } else if (!result && decision === 'agree' && !entry.verified && (entry.historyWasAbsent || entry.sawSuccess)) {
        result = await safelyRead(() => waitForResponse(runInSource(source, recheckApprovalResult, [{
          verifyId: record.id, historyWasAbsent: entry.historyWasAbsent, sawSuccess: entry.sawSuccess, expiresAt,
        }], { background: true, allowInactiveRead: true }), waitMs, queueTimeout));
        const verified = verifiedQueue(result);
        entry.verified = result?.approved === true && verified?.complete === true && !hasPending(verified, record.id);
      } else if (!result) {
        result = await safelyRead(() => readQueue(source, { refresh: true, waitMs, includeExceptionTimes: false }));
      }
      const queue = verifiedQueue(result);
      if (['APPROVAL_DIALOG_OPEN', 'SOURCE_SLEEPING', 'DRAFT_OPEN', 'LOGIN_REQUIRED'].includes(result?.error) &&
          typeof result.message === 'string' && result.message.trim()) readError = result.message.trim();
      if (!queue?.complete) {
        if (entry.verified && !freshest) {
          entry.outcome = { status: confirmedStatus };
          return null;
        }
        continue;
      }
      freshest = queue;
      if (hasPending(queue, record.id, entry.apiTarget)) continue;
      if (entry.verified) {
        entry.outcome = { status: confirmedStatus };
        return queue;
      }
      if (!canVerify(entry)) break;
    }
    // A complete pending-list refresh describes the queue, but only signed history confirms approval.
    const readFailure = [...new Set([entry.submissionMessage, readError || '未能读齐 WE-Time 的最新待办。'].filter(Boolean))]
      .join(' ');
    entry.outcome = !freshest
      ? { status: 'read-failed', message: readFailure }
      : hasPending(freshest, record.id, entry.apiTarget)
        ? { status: 'pending', message: 'WE-Time 的最新待办仍包含这张单据。' }
        : { status: 'removed', message: `WE-Time 的${outcomeLabels[confirmedStatus]}记录尚未确认这张单据。` };
    return freshest;
  }

  async function refreshBatch(source, batch, outcomes, delays, queue = null, { recheckUnresolved = true, waitMs } = {}) {
    if (!queue && (!recheckUnresolved || !outcomes.some(entry => !entry.accepted && unresolved(entry)))) {
      const reread = outcomes.some(({ outcome }) => outcome.status !== 'not-submitted');
      const next = verifiedQueue(await safelyRead(() => readQueue(source, { refresh: reread })));
      if (next?.complete) queue = next;
    }
    for (const entry of outcomes) {
      if (entry.accepted) continue;
      const conflicting = successful(entry) && queue && hasPending(queue, entry.record.id, entry.apiTarget);
      if (!conflicting && !(recheckUnresolved && unresolved(entry))) continue;
      notifyProgress(batch, `正在自动核对 ${recordLabel(entry.record)} 的审批结果…`);
      queue = await recheckEntry(source, batch, entry, delays, queue, waitMs);
    }
    if (queue) {
      for (const entry of outcomes) {
        if (entry.accepted) {
          entry.outcome = hasPending(queue, entry.record.id, entry.apiTarget)
            ? { status: 'pending', message: 'WE-Time 已返回成功，最新待办仍包含这张单据。' }
            : { status: decisionStatus(entry.decision), message: entry.successMessage };
        } else if (successful(entry) && hasPending(queue, entry.record.id, entry.apiTarget)) {
          entry.outcome = { status: 'pending', message: 'WE-Time 的最新待办仍包含这张单据。' };
        }
      }
      showItems(queue, source.id, { announce: false });
    }
    return queue;
  }

  async function submitSelected({ decision, records, sourceTabId: id, marked }, opinion) {
    const command = { ids: records.map(item => item.id), decision, opinion };
    const batch = { sourceId: id, records, command, outcomes: [], followUp: 0, marked };
    const source = await findSource(id);
    if (source?.id !== id) {
      reset();
      onConnectNeeded('原 WE-Time 标签页已经关闭或切换，请重新连接后核对。');
      return;
    }
    startBatchView(batch);
    const stopReview = () => {
      if (displayedBatch !== batch) return;
      ui.queueStatus.textContent = '审批未提交';
      for (const record of records) setProgress(batch, record.id, 'not-submitted');
    };
    const includeDetails = records.some(item => item.detailReason !== undefined || item.detailDescription !== undefined);
    const checkedPunchClock = item => supportsBoundApproval(item.native, decision) && exceptionClock(item);
    const latest = await readQueue(source, { includeExceptionTimes: records.some(checkedPunchClock), includeDetails });
    const next = verifiedQueue(latest);
    if (!next) {
      stopReview();
      refreshRequired = true;
      readFailed(latest);
      return;
    }
    if (!next.complete) {
      stopReview();
      refreshRequired = true;
      notify('待办清单尚未读齐。请刷新待办后再核对。', 'warning');
      return;
    }
    const current = new Map(next.items.map(item => [item.id, item]));
    if (!records.every(item => {
      const official = current.get(item.id);
      const clock = checkedPunchClock(item);
      return official && sameRecord(item, official) && (!item.native || official.native) &&
        (!marked || sameLeaveFlags(item, official)) &&
        (!clock || clock === exceptionClock(official)) && (!includeDetails ||
          item.detailReason === official.detailReason && item.detailDescription === official.detailDescription);
    })) {
      stopReview();
      showItems(next, id);
      notify('所选单据已变化，请重新核对清单并选择。', 'warning');
      return;
    }

    if (decision === 'reject' && records.some(item => {
      const official = current.get(item.id);
      return !supportsBoundApproval(official.native, decision) && !isOrdinaryLeave(item);
    })) {
      stopReview();
      notify('所选单据中有无法通过接口核对工作项的记录。请刷新待办，或取消选择该单据后重新确认。', 'warning');
      return;
    }
    clearTimeout(followUpTimer);
    lastBatch = batch;
    await continueBatch(source, batch, next);
  }

  async function continueBatch(source, batch, next, earlier = []) {
    const { sourceId: id, records, command, outcomes } = batch;
    const { decision, opinion } = command;
    let remainingQueue = next.items;
    let current = new Map(remainingQueue.map(item => [item.id, item]));
    let refreshed = null;
    let recheckedLast = false;
    for (let index = outcomes.length; index < records.length; index++) {
      if (index && (!successful(outcomes.at(-1)) || !canContinue())) break;
      const record = records[index];
      const reviewedDetails = supportsBoundApproval(record.native, decision)
        ? ['exceptionTime', 'detailReason', 'detailDescription'].filter(field => record[field] !== undefined) : [];
      let official = current.get(record.id);
      if (official?.native && sameRecord(record, official) && reviewedDetails.some(field => official[field] === undefined)) {
        // A receipt recheck reads headers only. Recover the details the user confirmed before resuming.
        const detailed = verifiedQueue(await safelyRead(() => readQueue(source)));
        if (detailed?.complete) {
          refreshed = detailed;
          current = new Map(detailed.items.map(item => [item.id, item]));
        }
        official = detailed?.complete ? current.get(record.id) : null;
      }
      if (!official || !sameRecord(record, official) || (record.native && !official.native) ||
          (batch.marked && !sameLeaveFlags(record, official)) ||
          reviewedDetails.some(field => record[field] !== official[field])) {
        outcomes.push({ record, decision, outcome: { status: 'not-submitted', message: '官方单据已变化或不在待办中，请重新核对。' } });
        break;
      }
      refreshed = null;
      recheckedLast = false;
      const label = `第 ${index + 1} / ${records.length} 张单据`;
      if (decision === 'agree' && !official.native) {
        const binding = await bindPageApproval(source, record);
        if (binding.message) {
          outcomes.push({ record, decision, outcome: { status: 'not-submitted', message: binding.message } });
          break;
        }
        if (binding.official) official = binding.official;
      }
      let apiTarget = official.native ?? null;
      const bound = supportsBoundApproval(apiTarget, decision);
      const direct = bound || isOrdinaryLeave(record);
      let phase = 'pending';
      let processing = true;
      let nativeCheck = null;
      let nativeTarget = null;
      let receiptAccepted = false;
      let stopProgress = () => {};
      const acceptReceipt = () => {
        if (!processing) return;
        receiptAccepted = true;
        setProgress(batch, record.id, 'approved', receiptNote);
      };
      setProgress(batch, record.id, 'review', '正在核对单据并准备审批意见。');
      if (!direct) notifyProgress(batch, `正在处理${label}，等待 WE-Time 返回审批结果…`);
      let result;
      try {
        const expiresAt = Date.now() + approvalWaitMs - 1000;
        const submitOnPage = () => {
          const { token, stop } = watchPageProgress(source, step => {
            if (!processing) return;
            if (step === 'accepted') acceptReceipt();
            else setProgress(batch, record.id, step);
          });
          stopProgress = stop;
          return runInSource(source, submitApprovalBatch, [{
            ...command, ids: [record.id], reviewed: record, submit: true, deferVerification: true, expiresAt,
            ...(token ? { progressToken: token } : {}),
          }], { background: true });
        };
        // Chromium omits null-valued object properties from executeScript arguments.
        const request = (params, { readOnly = false } = {}) =>
          runInSource(source, approvalApiRequest, [JSON.stringify(params)], {
            background: true, world: 'MAIN', allowInactiveRead: readOnly,
          });
        const options = { decision, opinion, expiresAt, onAccepted: acceptReceipt, onProgress(stage) {
          if (!processing) return;
          phase = stage;
          if (!receiptAccepted && stage !== 'pending') setProgress(batch, record.id, 'submit');
          const message = stage === 'submit' && decision === 'reject' ? '正在向 WE-Time 提交驳回' : approvalProgress[stage];
          notifyProgress(batch, `${label}，${message}…`);
        } };
        let submission;
        if (bound) {
          submission = submitBoundApproval(apiTarget, request, { ...options, onDispatch() {
            if (!processing || !canContinue()) throw new Error('工作台已切换，审批未提交。');
          } });
        } else if (direct) {
          submission = submitLeaveApproval(record, request, { ...options, deferVerification: true, onDispatch(recheck, target) {
            if (!processing) return;
            const nextTarget = { formType: 'PROCESSLEAVEFORM', processId: String(target.processId), workItemId: String(target.workItemId),
              taskIds: target.taskIds.map(String), isNewWorkflow: target.isNewWorkflow };
            if (apiTarget && !sameNative(apiTarget, nextTarget)) throw new Error('所选单据的工作项已变化。');
            nativeCheck = recheck;
            apiTarget = nextTarget;
            if (decision === 'agree' && target?.taskIds?.length === 1 && String(target.taskIds[0]) === String(target.workItemId)) {
              nativeTarget = { processId: String(target.processId), workItemId: String(target.workItemId) };
            }
          } });
        }
        const operation = submission ? submission.then(outcome => {
          if (decision === 'reject' || !outcome.useOfficialPage || !processing || Date.now() >= expiresAt) {
            return { ok: true, results: [{ id: record.id, ...outcome }] };
          }
          nativeCheck = null;
          nativeTarget = null;
          setProgress(batch, record.id, 'review', '正在 WE-Time 页面准备审批意见。');
          notifyProgress(batch, `${label}，正在通过 WE-Time 页面提交同意并核对…`);
          return submitOnPage();
        }) : decision === 'agree' ? submitOnPage() : { ok: true, results: [{ id: record.id, status: 'not-submitted',
          message: '无法确认这张单据的接口工作项，请刷新待办后重新核对。' }] };
        result = await waitForResponse(operation, approvalWaitMs, approvalTimeout);
      } catch {
        // A lost response does not prove that the official request was never sent.
      } finally {
        processing = false;
        stopProgress();
      }
      const outcome = result === approvalTimeout && direct && phase === 'pending'
        ? { status: 'not-submitted', message: '提交前读取官方待办超时。' }
        : approvalOutcome(record.id, result, decision);
      const accepted = outcome.status === 'accepted';
      const entry = {
        record, decision, outcome, nativeCheck, nativeTarget, apiTarget, receiptAccepted: accepted || receiptAccepted, accepted,
        successMessage: accepted ? outcome.message : '',
        submissionMessage: outcome.status === 'unconfirmed' && typeof outcome.message === 'string' ? outcome.message.trim() : '',
        verified: outcome.status === decisionStatus(decision),
        historyWasAbsent: outcome.historyWasAbsent === true,
        sawSuccess: outcome.sawSuccess === true || receiptAccepted,
      };
      outcomes.push(entry);
      if (unresolved(entry)) {
        notifyProgress(batch, `${label}，正在自动核对审批结果…`);
        refreshed = await recheckEntry(source, batch, entry, recheckDelays);
        recheckedLast = true;
      }
      showResult(batch, entry);
      if (refreshed) {
        remainingQueue = refreshed.items;
        current = new Map(remainingQueue.map(item => [item.id, item]));
        const submitted = new Set(outcomes.filter(item => item.accepted).map(item => item.record.id));
        showItems({ ...refreshed, items: remainingQueue.filter(item => !submitted.has(item.id)) }, id, { announce: false });
      } else if (successful(entry)) {
        remainingQueue = remainingQueue.filter(item => item.id !== record.id);
        showItems({ items: remainingQueue, complete: next.complete }, id, { announce: false });
      }
      if (recheckedLast && !refreshed) break;
    }
    showBatch(batch, refreshed, earlier, !recheckedLast && !refreshed);
    if (!recheckedLast || refreshed) {
      refreshed = await refreshBatch(source, batch, outcomes, recheckDelays, refreshed, { recheckUnresolved: false });
      showBatch(batch, refreshed, earlier);
    }
  }

  async function startApproval(event) {
    event.preventDefault();
    if (isQueueLocked() || !pending?.records.length || !ui.dialog.open) return;
    const opinion = getOpinion();
    if (!opinion || opinion.length > 200) {
      ui.opinion.setCustomValidity(opinion ? '驳回意见最多 200 字。' : '请填写驳回意见。');
      ui.opinion.reportValidity();
      return;
    }
    const reviewed = { ...pending, records: [...pending.records] };
    ui.dialog.close();
    setBusy(true);
    notify('正在重新核对所选单据…');

    try {
      await navigator.locks.request(approvalLock, { ifAvailable: true }, async lock => {
        if (!lock) {
          notify('另一个工作台正在提交审批，请在那边查看进度。', 'warning');
          return;
        }
        await submitSelected(reviewed, opinion);
      });
    } catch {
      refreshRequired = true;
      notify('待办单据暂时无法核对，请刷新待办后再试。', 'warning');
    } finally {
      setBusy(false);
      scheduleFollowUp();
    }
  }

  function displayHistoryPage(list, page) {
    const entries = page.items.map(item => {
      const row = element('tr');
      const approved = item.decision === 'agree';
      const result = element('td', approved ? '通过' : '驳回', approved ? 'approved-result' : 'rejected-result');
      row.append(element('td', item.applicant || '—'), element('td', item.title),
        element('td', displayedPeriod(item) || '未列出'), detailCell(item.description || item.reason), result);
      // New pages usually append, but the other decision stream can already have older rows.
      const times = list.signedTimes;
      let index = times.length;
      while (index && times[index - 1] < item.signedAt) index--;
      if (index === times.length) ui.processedRows.append(row);
      else ui.processedRows.insertBefore(row, ui.processedRows.children[index]);
      times.splice(index, 0, item.signedAt);
      return { item, row };
    });
    if (entries.length) ui.processedRecords.hidden = false;
    const progress = page.next ? '正在后台加载…' : '正在补充单据详情…';
    ui.processedCount.textContent = '本月已加载 ' + list.signedTimes.length + ' 张 · ' + progress;
    notify('');
    return entries;
  }

  function historyInterrupted(list, error) {
    if (error?.error === 'LOGIN_REQUIRED' || error?.error === 'HISTORY_CHANGED' || list.month !== historyMonth()) {
      clearHistory();
      return readFailed(list.month !== historyMonth() ? { message: '已进入新月份，请刷新已处理记录。' } : error);
    }
    const count = list.signedTimes.length;
    ui.processedCount.textContent = count ? '本月已加载 ' + count + ' 张' : '';
    if (terminalReadError(error)) return readFailed(error);
    notify(count ? '本月审批记录未全部加载，请点「刷新已处理」重试。' : '无法读取本月审批记录，请稍后刷新。', 'warning');
  }

  async function loadHistory(source, list) {
    // A refresh, account reset or switch to Pending invalidates the old list and all its callbacks.
    const current = () => history === list && list.month === historyMonth();
    let cursor = null;
    try {
      do {
        const deadline = Date.now() + queueWaitMs;
        const request = readApprovalTransport(source, deadline);
        let entries;
        const result = await readMonthlyApprovals(command =>
          current() ? request(command) : { error: 'CANCELLED' }, {
          deadline, cursor,
          onPage(page) {
            if (current()) entries = displayHistoryPage(list, page);
          },
        });
        if (history !== list) return;
        if (!current() || result.error) return historyInterrupted(list, result);
        if (!cursor) onConnected(source);
        if (history !== list) return;
        list.approver = result.approver;
        list.incomplete ||= result.incomplete;
        entries ??= displayHistoryPage(list, result);
        for (const { item, row } of entries) {
          if (item.exceptionTime) row.children[2].textContent = displayedPeriod(item);
          const description = item.detailDescription || item.detailReason;
          if (description) row.children[3].textContent = description;
        }
        cursor = result.next;
      } while (cursor);
      const count = list.signedTimes.length;
      list.complete = true;
      ui.processedCount.textContent = count ? '本月已处理 ' + count + ' 张' : '';
      if (!count) notify('本月还没有已处理的审批记录', 'empty');
      else if (list.incomplete) notify('部分单据详情未读齐，请刷新已处理记录。', 'warning');
    } catch {
      if (history === list) historyInterrupted(list);
    } finally {
      list.loading = false;
    }
  }

  async function refreshHistory({ returning = false } = {}) {
    if (isBusy() || !historyOpen) return;
    if (returning && history?.loading && history.month === historyMonth()) return;
    if (!returning || history?.month !== historyMonth() || !history?.complete) clearHistory();
    if (!history) notify('正在读取本月已处理的审批记录…');
    setBusy(true);
    try {
      const source = await findCurrentSource({ includeDiscarded: true });
      if (history && history.sourceId !== source?.id) clearHistory();
      if (!source) return onConnectNeeded();
      const recovery = await refreshSleepingSource(source, notify);
      if (recovery?.error) {
        clearHistory();
        return readFailed(recovery);
      }
      if (history && !recovery?.reloaded) {
        const request = readApprovalTransport(source, Date.now() + 2000);
        const context = await waitForResponse(request({ op: 'monthly-context' }), 2000, null);
        if (context?.ok && context.approver === history.approver && history.month === historyMonth()) return;
      }
      clearHistory();
      notify('正在读取本月已处理的审批记录…');
      history = { month: historyMonth(), sourceId: source.id, signedTimes: [], loading: true, complete: false };
      // Return the promise without holding the workbench lock during the background reads.
      return loadHistory(source, history);
    } catch {
      clearHistory();
      notify('无法读取本月审批记录，请稍后刷新。', 'warning');
    } finally {
      setBusy(false);
    }
  }

  function selectApprovalTab(index) {
    if (isBusy() || ui.dialog.open || historyOpen === (index === 1)) return;
    clearTimeout(followUpTimer);
    historyOpen = index === 1;
    ui.pendingPanel.hidden = historyOpen;
    ui.processedPanel.hidden = !historyOpen;
    ui.refresh.textContent = historyOpen ? '刷新已处理' : '刷新待办';
    ui.tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
    });
    if (!historyOpen) clearHistory();
    return refresh({ recoverSleeping: true });
  }

  ui.tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectApprovalTab(index));
    tab.addEventListener('keydown', event => {
      if (isBusy() || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
      ui.tabs[next].focus();
      selectApprovalTab(next);
    });
  });

  ui.refresh.addEventListener('click', () => refresh({ force: true, dismissProgress: true, recoverSleeping: true }));
  ui.selectAll.addEventListener('change', () => {
    if (isQueueLocked()) return;
    selected = ui.selectAll.checked ? new Set(items.filter(item => !stillChecking.has(item.id)).map(item => item.id)) : new Set();
    syncControls();
  });
  ui.agree.addEventListener('click', () => review('agree'));
  ui.reject.addEventListener('click', () => review('reject'));
  ui.flagged.addEventListener('click', () => review('reject', undefined, true));
  ui.opinion.addEventListener('input', () => ui.opinion.setCustomValidity(''));
  ui.copy.addEventListener('click', copyOpinion);
  ui.dismiss.addEventListener('click', () => ui.dialog.close());
  ui.form.addEventListener('submit', startApproval);
  ui.dialog.addEventListener('close', () => {
    pending = null;
    scheduleFollowUp();
  });

  function recheckOnReturn() {
    if (historyOpen) return refreshHistory({ returning: true });
    if (lastBatch && (batchCanResume(lastBatch) || stillChecking.size || refreshRequired)) {
      return refresh({ force: true });
    }
  }

  return { refresh, reset, notify, syncControls, recheckOnReturn, hasLoaded: () => historyOpen ? !!history : sourceTabId !== null };
}
