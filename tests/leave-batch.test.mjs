import { tenant, tenantStorage, tenantUrl } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { buildWeTimeLoginUrl } from '../routes.mjs';
import { attendanceTime } from '../we-time-model.mjs';

class DomNode {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.dataset = {};
    this.children = [];
    this.handlers = new Map();
    this.className = attrs.class ?? '';
    this.value = attrs.value ?? '';
    this.type = attrs.type ?? '';
    this.checked = false;
    this.disabled = 'disabled' in attrs;
    this.hidden = 'hidden' in attrs;
    this.open = false;
    this.textContent = '';
    this.classList = {
      add: name => {
        this.className = [this.className, name].filter(Boolean).join(' ');
      },
      contains: name => this.className.split(/\s+/).includes(name),
    };
  }

  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }

  getAttribute(name) {
    return this.attrs[name] ?? null;
  }

  contains(node) {
    return node === this || this.children.some(child => child.contains(node));
  }

  querySelectorAll(selector) {
    const matches = selector.match(/^(\w+)?(?:\.([\w-]+))?(?:\[(\w+)="([^"]+)"\])?$/);
    assert.ok(matches, 'Unsupported test selector ' + selector);
    const [, tag, className, attribute, value] = matches;
    const descendants = [];
    function visit(node) {
      for (const child of node.children) {
        if ((!tag || child.tagName === tag.toUpperCase()) &&
            (!className || child.classList.contains(className)) &&
            (!attribute || (child[attribute] || child.getAttribute(attribute)) === value)) {
          descendants.push(child);
        }
        visit(child);
      }
    }
    visit(this);
    return descendants;
  }

  addEventListener(type, handler) {
    const handlers = this.handlers.get(type) ?? [];
    handlers.push(handler);
    this.handlers.set(type, handlers);
  }

  async dispatch(type) {
    const event = { type, target: this, preventDefault() {} };
    for (let current = this; current; current = current.parentElement) {
      event.currentTarget = current;
      for (const handler of current.handlers.get(type) ?? []) await handler(event);
    }
  }

  async click() {
    if (this.disabled) return;
    if (this.type === 'checkbox') this.checked = !this.checked;
    await this.dispatch('click');
    if (this.type === 'checkbox') await this.dispatch('change');
  }

  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { this.focused = true; }
  scrollIntoView() {}
  reset() {}
}

const markup = await readFile(new URL('../dashboard.html', import.meta.url), 'utf8');
let instances = 0;
const newer = '2026-11-26';
const older = '2026-11-25';
const exceptions = [newer, older].map(date => ({
  id: date, date, type: '迟到(次)', expected: '09:00', actual: '09:07',
}));
const period = { start: '2026-11-01', end: '2026-11-30' };
const missedPunchDates = ['2026-12-04', '2026-12-03'];
const missedPunchRows = missedPunchDates.flatMap(date => [
  { id: `${date}-arrival`, date, type: '上班未刷卡', expected: '09:00' },
  { id: `${date}-departure`, date, type: '下班未刷卡', expected: '18:00' },
]);
const decemberPeriod = { start: '2026-12-01', end: '2026-12-31' };
const sourceUrl = tenantUrl('#/work');
const loginLanding = tenantUrl('#/dashboard');
const foregroundLogin = { url: buildWeTimeLoginUrl(tenant), active: true };
const existingLeave = {
  id: 'form-existing', type: '调休假Transfer Leave', status: 'ACTIVE',
  start: newer + ' 09:00', end: newer + ' 09:30',
};
const olderForms = Array.from({ length: 19 }, (_, index) => {
  const date = '2026-10-' + String(index + 1).padStart(2, '0');
  return { ...existingLeave, id: 'old-' + index, start: date + ' 09:00', end: date + ' 09:30' };
});

async function waitUntil(condition, message) {
  for (let attempt = 0; attempt < 50 && !condition(); attempt++) await setImmediate();
  assert.ok(condition(), message);
}

async function workbench(t, {
  storage = tenantStorage,
  conflict = false, holdFirstSubmission = false, unverified = false, lockAvailable = true,
  existingSource = true, hostGranted = true, grantOnRequest = hostGranted, sourceError, startupAuthError, startupSourceStatus, toolbarSource = true, sourceWindowId = 1,
  sessionExpiresAfterSubmit = false, initialForms = [], delayAfterSubmit = 0, postWriteFullReadFails = false,
  exceptionRows = exceptions, recomputeExceptionsAfterSubmit = false, postWriteExceptionReadFails = false,
  submittedStatus = 'ACTIVE', loseSubmissionResponse = false, attendancePeriod = period, punchStageError = '',
  initialPunchForms = [], punchReceiptLost = false, publishPunchRecord = true, punchWriteHolds = {},
  punchListComplete = true, punchCompleteDates = [], reducedMotion = false, savedTheme, wideLayout = true,
  holdAttendanceRead = false,
  postWriteFormsPageLimit = Infinity,
  holdLeavePreflight = false,
  leaveApi = 'unavailable',
  attendanceApi = false,
  punchWriteApi = 'unavailable', withdrawalApi = 'unavailable',
  scopedWithdrawalForms,
  browserNodeLists = false,
} = {}) {
  const elements = new Map();
  for (const [, tag, attrText] of markup.matchAll(/<([a-z][\w-]*)\b([^>]*\bid="[^"]+"[^>]*)>/gi)) {
    const attrs = Object.fromEntries([...attrText.matchAll(/([\w-]+)(?:="([^"]*)")?/g)]
      .map(([, name, value]) => [name, value ?? '']));
    elements.set(attrs.id, new DomNode(tag, attrs));
  }
  const byId = id => elements.get(id) ?? null;
  if (browserNodeLists) {
    for (const id of ['rows', 'calendar-rows']) {
      const container = byId(id);
      const query = container.querySelectorAll.bind(container);
      container.querySelectorAll = selector => {
        const nodes = query(selector);
        return Object.assign({
          length: nodes.length,
          [Symbol.iterator]: () => nodes.values(),
        }, nodes);
      };
    }
  }
  byId('leave-batch-kind').value = 'transfer';

  const read = [];
  const requests = [];
  const apiRequests = [];
  const attendanceApiCalls = [];
  const prepared = [];
  const punchCorrections = [];
  const nativePunchWrites = [];
  const nativeWithdrawals = [];
  const punchForms = structuredClone(initialPunchForms);
  let displayPunches = true;
  let punchLookupComplete = punchListComplete;
  const withdrawals = [];
  const steps = [];
  const forms = structuredClone(initialForms);
  const delayedForms = [];
  const formReads = [];
  const readOptions = [];
  const heldReads = [];
  const progressListeners = new Set();
  const extensionId = 'attendance-extension-fixture';
  let blockedExceptionRead = false;
  let formsPageLimit = Infinity;
  const rowsAtSubmit = [];
  const firstSubmission = holdFirstSubmission ? Promise.withResolvers() : null;
  const leavePreflight = holdLeavePreflight ? Promise.withResolvers() : null;
  const previousGlobals = new Map();
  const install = (name, value) => {
    previousGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, value });
  };
  t.after(() => {
    for (const [name, descriptor] of previousGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  const document = Object.assign(new DomNode('document'), {
    body: new DomNode('body'),
    hasFocus: () => true,
    createElement: tag => new DomNode(tag),
    getElementById: byId,
  });
  const rechecks = new Map();
  let timerId = 0;
  const localEntries = new Map([['we-time-punch-write-holds', JSON.stringify(punchWriteHolds)]]);
  if (savedTheme !== undefined) localEntries.set('we-time-workbench-theme', savedTheme);
  install('window', {
    addEventListener() {},
    matchMedia: query => ({ matches: query.includes('min-width') ? wideLayout : reducedMotion, addEventListener() {} }),
    localStorage: {
      getItem: key => localEntries.get(key) ?? null,
      setItem: (key, value) => localEntries.set(key, value),
      removeItem: key => localEntries.delete(key),
    },
    setTimeout(callback) {
      rechecks.set(++timerId, callback);
      return timerId;
    },
    clearTimeout(id) { rechecks.delete(id); },
  });
  let actionKind = 'transfer';
  let workbenchVisibility;
  Object.defineProperty(document, 'visibilityState', {
    get: () => workbenchVisibility ?? (activeId === 1 ? 'visible' : 'hidden'),
  });
  install('document', document);
  install('FormData', class {
    constructor(form) { assert.equal(form, byId('action-form')); }
    get(name) { return name === 'kind' ? actionKind : null; }
  });
  const query = toolbarSource ? '?source=2' : '';
  install('location', new URL('chrome-extension://attendance/dashboard.html' + query));
  const locks = [];
  install('navigator', {
    locks: {
      async request(name, options, callback) {
        locks.push([name, options]);
        return callback(lockAvailable ? {} : null);
      },
    },
  });

  let activeId = 1;
  let workbenchUnfocused = false;
  const urls = new Map([[1, String(location)]]);
  const tabStatuses = new Map();
  const frozenTabs = new Set();
  const reloads = [];
  if (existingSource) urls.set(2, sourceUrl);
  if (startupSourceStatus) tabStatuses.set(2, startupSourceStatus);
  const logins = [];
  const tabRemoved = new Set();
  const tabUpdated = new Set();
  const authenticatedTabs = new Set();
  const permissionRequests = [];
  const sessionChecks = [];
  const focusChanges = [];
  const injections = [];
  const tab = id => {
    if (!urls.has(id)) throw new Error('Tab closed');
    return {
      id, windowId: id === 2 ? sourceWindowId : 1, active: id === activeId,
      url: urls.get(id), status: tabStatuses.get(id) ?? 'complete',
      frozen: frozenTabs.has(id),
    };
  };
  const updateTabStatus = (id, status) => {
    tabStatuses.set(id, status);
    for (const callback of tabUpdated) callback(id, { status }, tab(id));
  };
  const activate = id => {
    const workbenchWasVisible = activeId === 1;
    activeId = id;
    if (workbenchWasVisible !== (id === 1)) {
      queueMicrotask(() => { void document.dispatch('visibilitychange'); });
    }
  };
  install('chrome', {
    storage,
    ...((holdAttendanceRead || holdFirstSubmission) ? { runtime: {
      id: extensionId,
      onMessage: {
        addListener: callback => progressListeners.add(callback),
        removeListener: callback => progressListeners.delete(callback),
      },
    } } : {}),
    tabs: {
      get: async id => tab(id),
      getCurrent: async () => tab(1),
      query: async ({ active, windowId } = {}) => [...urls.keys()].map(tab)
        .filter(candidate => (active === undefined || candidate.active === active) &&
          (windowId === undefined || candidate.windowId === windowId)),
      async create({ url, active }) {
        logins.push({ url, active });
        const id = 2 + logins.length;
        urls.set(id, url);
        tabStatuses.set(id, 'loading');
        if (active) activate(id);
        return tab(id);
      },
      async update(id, { active }) {
        focusChanges.push({ tabId: id, active });
        if (active) activate(id);
        return tab(id);
      },
      async reload(id) {
        assert.equal(id, 2);
        reloads.push(id);
        frozenTabs.delete(id);
        updateTabStatus(id, 'loading');
      },
      onRemoved: {
        addListener: callback => tabRemoved.add(callback),
        removeListener: callback => tabRemoved.delete(callback),
      },
      onUpdated: {
        addListener: callback => tabUpdated.add(callback),
        removeListener: callback => tabUpdated.delete(callback),
      },
    },
    windows: {
      get: async id => ({ id, focused: !workbenchUnfocused && tab(activeId).windowId === id }),
      async update(id, { focused }) {
        focusChanges.push({ windowId: id, focused });
      },
    },
    permissions: {
      contains: async () => hostGranted,
      request: async permission => {
        permissionRequests.push(permission);
        hostGranted = grantOnRequest;
        return hostGranted;
      },
    },
    scripting: {
      async executeScript({ target, func, args, world }) {
        assert.ok([sourceUrl, loginLanding].includes(urls.get(target.tabId)));
        if (['punchSubmitApi', 'withdrawLeaveApi'].includes(func.name)) {
          assert.equal(world, 'MAIN');
          assert.equal(activeId, 1);
          const [command] = args;
          const punch = func.name === 'punchSubmitApi';
          const outcome = punch ? punchWriteApi : withdrawalApi;
          (punch ? nativePunchWrites : nativeWithdrawals).push(command);
          if (outcome === 'unavailable') return [{ result: {
            error: 'API_UNAVAILABLE', useOfficialPage: true, submissionAttempted: false,
          } }];
          if (outcome === 'unconfirmed') return [{ result: { error: 'UNCONFIRMED', submissionAttempted: true } }];
          assert.equal(command.submit, true);
          if (punch) {
            const { date, time } = command;
            punchForms.push({ id: `native-punch-${nativePunchWrites.length}`, date, time, status: 'ACTIVE' });
          } else {
            const form = forms.find(form => form.id === command.form.processId);
            assert.equal(form?.status, 'ACTIVE');
            form.status = 'CANCEL';
            if (outcome === 'lost-receipt') return [{ result: { error: 'UNCONFIRMED', submissionAttempted: true } }];
          }
          return [{ result: { ok: true, submitted: true, submissionAttempted: true } }];
        }
        if (func.name === 'attendanceReadRequest') {
          if (args[0]?.op === 'check-session') {
            assert.equal(world, 'MAIN');
            sessionChecks.push({ tab: target.tabId, beforeRead: read.length === 0 && attendanceApiCalls.length === 0 });
            const error = target.tabId === 2 ? startupAuthError || (sourceError === 'LOGIN_REQUIRED' ? sourceError : '') : '';
            return [{ result: error ? { error, message: '模拟认证状态' } : { ok: true } }];
          }
          if (!attendanceApi) return [{ result: { error: 'UNAVAILABLE' } }];
          assert.equal(world, 'MAIN');
          const [command] = args;
          const scopedLeave = command.op === 'form-heads' && command.formTypes.length === 1 &&
            command.formTypes[0] === 'PROCESSLEAVEFORM';
          if (attendanceApi === 'forms-unavailable-after-withdrawal' && nativeWithdrawals.length && command.op === 'form-heads') {
            return [{ result: { error: 'UNAVAILABLE' } }];
          }
          attendanceApiCalls.push(command);
          steps.push(command.op);
          if (attendanceApi === 'leave-scope-only' && command.op === 'form-heads' && !scopedLeave) {
            return [{ result: { error: 'UNAVAILABLE' } }];
          }
          const sent = data => [{ result: { ok: true, data } }];
          switch (command.op) {
            case 'punch-sheet': {
              const sheet = [];
              for (let ms = Date.parse(command.beginDate); ms <= Date.parse(command.endDate); ms += 86400000) {
                sheet.push({ CALENDARDATE: new Date(ms).toISOString().slice(0, 10), TimeFrom: '', TimeTo: '' });
              }
              return sent(sheet);
            }
            case 'daily-punches': return sent([]);
            case 'current-approvers': return sent({ names: ['甲', '乙'] });
            case 'exception-periods':
              return sent({ selectedPeriod: '1', periods: [{
                periodNumber: 1, startDate: attendancePeriod.start, endDate: attendancePeriod.end,
              }] });
            case 'exception-details': {
              const corrected = new Set(recomputeExceptionsAfterSubmit ? apiRequests.map(({ row }) => row.date) : []);
              const grouped = Object.groupBy(exceptionRows.filter(({ date }) => !corrected.has(date)), ({ type }) => type);
              return sent(Object.entries(grouped).map(([ExceptionName, rows]) => ({
                ExceptionName, num: rows.length, data: rows.map(({ date, expected, actual }) => ({
                  ExceptionDate: date, PlanPunchTime: expected, ActualPunchTime: actual,
                })),
              })));
            }
            case 'form-types':
              return sent([{ Type: 'PROCESSLEAVEFORM' }, { Type: 'ExceptionHandlingprocess' }]);
            case 'form-heads': {
              const leaveRecords = scopedLeave ? scopedWithdrawalForms ?? forms : forms;
              const heads = [...leaveRecords.map(form => ({ formType: 'PROCESSLEAVEFORM', formDetail: {
                ProcessId: form.id, ApproveState: form.status, LeaveName: form.type, ReasonDetail: form.description,
                StartDate: form.start.slice(0, 10), StartTime: form.start.slice(11),
                EndDate: form.end.slice(0, 10), EndTime: form.end.slice(11),
              } })), ...(scopedLeave ? [] : punchForms).map(form => ({ formType: 'ExceptionHandlingprocess', formDetail: {
                ProcessId: form.id, WorkItemId: form.id, ItemCounts: 1, ApproveState: form.status, ExceptionDate: form.date,
              } }))];
              const offset = (command.page - 1) * 10;
              const detail = heads.slice(offset, offset + 10).map(head => ({ ApplyDTM: '2026-12-08 09:00:00', ...head }));
              return sent({ count: heads.length, detail });
            }
            case 'punch-detail': {
              const form = punchForms.find(form => form.id === command.processId);
              assert.ok(form);
              return sent({ formDetail: { ProcessId: form.id, data: [{
                ExceptionDate: form.date, ModifiedPunchTime: form.time, Reason: form.reason, ReasonDetail: form.description,
              }] } });
            }
            default:
              assert.fail(`unexpected attendance API operation ${command.op}`);
          }
        }
        injections.push({ operation: func.name, sourceTab: target.tabId, frontTab: activeId });
        if (func.name === 'checkWeTimeLogin') return [{ result: authenticatedTabs.has(target.tabId) }];
        if (func.name === 'readWeTimePage') {
          readOptions.push(args[0]);
          if (leavePreflight && args[0]?.includePunches && args[0]?.refreshForms) await leavePreflight.promise;
          if (args[0]?.punchOnly === true) {
            return [{ result: {
              punchForms: structuredClone(punchForms.filter(form => form.date === args[0].punchDate &&
                !['REJECT', 'CANCEL'].includes(form.status)).map(({ reason, description, ...form }) => form)),
              complete: true,
              ...(args[0].includeLeaveForms ? { forms: structuredClone(forms), formCount: forms.length } : {}),
            } }];
          }
          if (conflict && read.length === 1) {
            forms.push({
              id: 'existing-form', type: '调休假Transfer Leave', status: 'ACTIVE',
              start: newer + ' 09:20', end: newer + ' 09:45',
            });
          }
          steps.push('read');
          if ((args[0]?.exceptionsOnly === true || (args[0]?.refreshForms && !args[0]?.includePunches)) &&
              (postWriteExceptionReadFails === true || (postWriteExceptionReadFails === 'once' && !blockedExceptionRead))) {
            blockedExceptionRead = true;
            return [{ result: { error: 'INCOMPLETE', message: '模拟最新异常仍在加载' } }];
          }
          if (args[0]?.formsOnly === true || args[0]?.refreshForms === true) {
            for (const entry of delayedForms) {
              if (entry.remaining-- === 0) forms.push(entry.form);
            }
            if (args[0]?.formsOnly === true) formReads.push(forms.map(form => form.id));
          } else if (postWriteFullReadFails && delayedForms.some(entry => entry.remaining >= 0)) {
            return [{ result: { error: 'INCOMPLETE', message: '模拟异常列表暂不可用' } }];
          }
          read.push(forms.map(form => form.id));
          if (target.tabId === 2 && sourceError) {
            return [{ result: { error: sourceError, message: '模拟读取提示' } }];
          }
          if (sessionExpiresAfterSubmit && requests.length > 0) {
            return [{ result: { error: 'LOGIN_REQUIRED', message: '模拟 WE-Time 登录失效' } }];
          }
          const targetLeave = args[0]?.identifyLeave;
          const officialForms = { forms: forms.map(form => targetLeave?.processId === form.id &&
            ['type', 'start', 'end', 'status'].every(field => targetLeave[field] === form[field])
            ? { ...form, processId: form.id } : structuredClone(form)), formCount: forms.length };
          const currentExceptions = exceptionRows.filter(row =>
            !(recomputeExceptionsAfterSubmit && requests.some(request => request.row.date === row.date)) &&
            !(recomputeExceptionsAfterSubmit && punchForms.some(form => form.date === row.date && form.time === row.expected)));
          const officialExceptions = { period: attendancePeriod, exceptions: currentExceptions };
          const pageLimit = requests.length ? Math.min(formsPageLimit, postWriteFormsPageLimit) : formsPageLimit;
          if (!args[0]?.exceptionsOnly && forms.length > pageLimit) {
            return [{ result: {
              error: 'INCOMPLETE', message: `「我的表单」当前筛选范围已读取 ${pageLimit}/${forms.length} 条。`,
              ...(args[0]?.formsOnly ? {} : officialExceptions),
              partialForms: { forms: structuredClone(forms.slice(-pageLimit)), formCount: forms.length, loadedCount: pageLimit },
            } }];
          }
          const officialPunches = args[0]?.includePunches ? {
            punchForms: displayPunches ? structuredClone(punchForms) : [],
            punchComplete: punchLookupComplete, punchCompleteDates,
          } : {};
          const result = args[0]?.formsOnly === true ? officialForms : args[0]?.exceptionsOnly === true
            ? officialExceptions : { ...officialExceptions, ...officialForms, ...officialPunches };
          if (holdAttendanceRead && args[0]?.includePunches) {
            const held = Promise.withResolvers();
            heldReads.push(held);
            await held.promise;
          }
          return [{ result }];
        }
        const [command] = args;
        if (func.name === 'leaveApiRequest') {
          assert.equal(world, 'MAIN');
          assert.equal(command.operation, 'apply');
          assert.equal(command.submit, true);
          if (chrome.runtime?.onMessage) assert.equal(typeof command.progressToken, 'string');
          assert.ok(Number.isSafeInteger(command.expiresAt) && command.expiresAt > Date.now());
          apiRequests.push(command);
          if (leaveApi === 'unavailable') {
            return [{ result: { error: 'API_UNAVAILABLE', submissionAttempted: false, useOfficialPage: true } }];
          }
          steps.push('api ' + command.row.date);
          if (leaveApi === 'rejected') {
            return [{ result: {
              error: 'VALIDATION', submissionAttempted: true, submissionRejected: true, message: '模拟额度不足',
            } }];
          }
          if (leaveApi === 'ambiguous') {
            return [{ result: { error: 'UNCONFIRMED', submissionAttempted: true, useOfficialPage: true } }];
          }
          if (leaveApi === 'disconnected') throw new Error('模拟接口发出后失去连接');
          if (firstSubmission && apiRequests.length === 1) await firstSubmission.promise;
          const form = {
            id: 'api-submitted-' + apiRequests.length,
            type: command.kind === 'annual' ? '法定年假 Annual Leave' : '调休假Transfer Leave',
            status: submittedStatus,
            start: command.row.start,
            end: command.row.end,
          };
          forms.push(form);
          return [{ result: { ok: true, submitted: true, submissionAttempted: true, formId: form.id } }];
        }
        if (func.name === 'stagePunchCorrection') {
          punchCorrections.push(args);
          if (punchStageError) return [{ result: { error: 'UNAVAILABLE', message: punchStageError } }];
          if (!command.submit) return [{ result: { ok: true, prepared: true } }];
          if (publishPunchRecord) {
            punchForms.push({ id: 'punch-' + punchCorrections.length, date: command.date, time: command.time, status: 'ACTIVE' });
          }
          if (punchReceiptLost) return [{ result: { error: 'UNCONFIRMED', submissionAttempted: true } }];
          return [{ result: { ok: true, submitted: true, submissionAttempted: true } }];
        }
        if (command.submit === undefined && ['stageApplication', 'stageWithdrawal'].includes(func.name)) {
          prepared.push(command);
          steps.push('prepare ' + command.operation);
          return [{ result: { ok: true, message: '模拟准备完成' } }];
        }
        if (func.name === 'stageWithdrawal') {
          withdrawals.push(command);
          steps.push('withdraw');
          assert.equal(command.submit, true);
          const form = forms.find(form => Object.entries(command.form).every(([key, value]) => form[key] === value));
          assert.ok(form, 'expected a single exact request to withdraw');
          form.status = 'CANCEL';
          return [{ result: { ok: true, submitted: true, withdrawn: true } }];
        }
        assert.equal(func.name, 'stageApplication');
        if (sessionExpiresAfterSubmit && requests.length > 0) {
          return [{ result: { error: 'LOGIN_REQUIRED', message: '模拟 WE-Time 登录失效' } }];
        }
        rowsAtSubmit.push(byId('rows').querySelectorAll('.status').map(node => node.textContent));
        requests.push(command);
        steps.push('submit ' + command.row.date);
        assert.equal(command.operation, 'apply');
        assert.equal(command.submit, true);
        if (firstSubmission && requests.length === 1) await firstSubmission.promise;
        if (!unverified) {
          const form = {
            id: 'submitted-' + requests.length,
            type: command.kind === 'annual' ? '法定年假 Annual Leave' : '调休假Transfer Leave',
            status: submittedStatus,
            start: command.row.start,
            end: command.row.end,
          };
          if (delayAfterSubmit) delayedForms.push({ form, remaining: delayAfterSubmit });
          else forms.push(form);
        }
        if (loseSubmissionResponse) throw new Error('模拟 WE-Time 页面跳转截断了提交返回');
        return [{ result: { ok: true, submitted: true } }];
      },
    },
  });

  await import('../dashboard.mjs?workbench-test=' + ++instances);
  const selectAll = byId('leave-select-all');
  const start = byId('leave-batch-start');
  const rows = () => byId('rows').querySelectorAll('.leave-select-row');
  const whenIdle = () => waitUntil(() => !byId('refresh').disabled, 'workbench should finish reading');
  const closeTab = id => {
    const windowId = tab(id).windowId;
    if (id === activeId) activeId = 1;
    urls.delete(id);
    for (const callback of tabRemoved) callback(id, { windowId, isWindowClosing: false });
  };
  const returnToWorkbench = async ({ closeLogin = false } = {}) => {
    if (closeLogin) closeTab(3);
    activeId = 1;
    await document.dispatch('visibilitychange');
    await whenIdle();
  };
  const navigateLogin = async (url, { signedIn = false, id = 3, status = 'complete', hashChanged = true } = {}) => {
    urls.set(id, url);
    tabStatuses.set(id, status);
    if (signedIn) authenticatedTabs.add(id);
    else authenticatedTabs.delete(id);
    const event = hashChanged ? { url, status } : { status };
    for (const callback of tabUpdated) {
      await callback(id, event, tab(id));
    }
    await setImmediate();
  };
  const switchAway = () => {
    activeId = 99;
    urls.set(activeId, 'https://example.test/');
  };
  const selectBatch = async kind => {
    await waitUntil(() => rows().length === 2 && !selectAll.disabled, 'eligible rows should be selectable');
    assert.equal(start.disabled, true);
    if (kind) {
      byId('leave-batch-kind').value = kind;
      await byId('leave-batch-kind').dispatch('change');
    }
    await selectAll.click();
    assert.equal(rows().filter(row => row.checked).length, 2);
    assert.equal(start.disabled, false);
  };
  const submitBatch = async () => {
    await start.click();
    await waitUntil(() => !byId('refresh').disabled && locks.length > 0, 'batch should leave the running state');
  };
  return {
    byId, body: document.body, localEntries, focusChanges, formReads, injections, logins, permissionRequests, sessionChecks, prepared, punchCorrections,
    read, readOptions, requests, apiRequests, attendanceApiCalls, rowsAtSubmit, withdrawals, heldReads,
    nativePunchWrites, nativeWithdrawals,
    reloads,
    freezeSource: () => frozenTabs.add(2),
    finishSourceReload: () => updateTabStatus(2, 'complete'),
    async sendAttendanceProgress(message, overrides = {}) {
      const sender = { id: extensionId, tab: { id: 2 }, frameId: 0, ...overrides };
      for (const listener of progressListeners) await listener(message, sender, () => {});
      await setImmediate();
    },
    navigateLogin, returnToWorkbench, selectBatch, steps, submitBatch, switchAway, whenIdle,
    addOfficialForm: form => forms.push(structuredClone(form)),
    setFormsPageLimit: limit => { formsPageLimit = limit; },
    setWorkbenchDisplay({ visibility, unfocused }) {
      workbenchVisibility = visibility;
      workbenchUnfocused = unfocused;
    },
    addOfficialPunchForm: form => punchForms.push(structuredClone(form)),
    retirePunch(id) { punchForms.find(form => form.id === id).status = 'CANCEL'; },
    hidePunchesOnPartialRead() { displayPunches = false; punchLookupComplete = false; },
    async runRecheck() {
      const [timer] = rechecks;
      assert.ok(timer, 'an automatic recheck should be scheduled');
      rechecks.delete(timer[0]);
      await timer[1]();
      await whenIdle();
    },
    get pendingRechecks() { return rechecks.size; },
    async selectActionKind(kind) {
      actionKind = kind;
      await byId('kind-choice').dispatch('change');
    },
    get activeTabId() { return activeId; },
    closeSource: () => closeTab(2),
    releaseFirstSubmission: firstSubmission?.resolve,
    releaseLeavePreflight: leavePreflight?.resolve,
  };
}

test('initial load and manual refresh read the signed-in tab in the background', async t => {
  const entry = await workbench(t, { toolbarSource: false });
  await entry.whenIdle();
  assert.equal(entry.byId('workbench').hidden, false);
  await entry.byId('refresh').click();
  assert.deepEqual(entry.steps, ['read', 'read']);
  assert.deepEqual(entry.readOptions, [{ includePunches: true }, { includePunches: true, refreshForms: true }]);
  assert.deepEqual(entry.injections, Array.from({ length: 2 }, () =>
    ({ operation: 'readWeTimePage', sourceTab: 2, frontTab: 1 })));
  assert.deepEqual(entry.focusChanges, []);
  assert.deepEqual(entry.logins, []);
  assert.deepEqual(entry.permissionRequests, []);
});

test('manual attendance refresh waits for a frozen source to reload in the background', async t => {
  const entry = await workbench(t);
  await entry.whenIdle();
  entry.freezeSource();
  const refreshing = entry.byId('refresh').click();

  try {
    await setImmediate();
    assert.deepEqual(entry.reloads, [2]);
    assert.equal(entry.byId('refresh').disabled, true);
    assert.deepEqual(entry.steps, ['read']);
  } finally {
    entry.finishSourceReload();
    await refreshing;
  }

  await entry.whenIdle();
  assert.deepEqual(entry.reloads, [2]);
  assert.deepEqual(entry.steps, ['read', 'read']);
  assert.deepEqual(entry.readOptions.at(-1), { includePunches: true, refreshForms: true });
  assert.equal(entry.activeTabId, 1);
  assert.deepEqual(entry.focusChanges, []);
  assert.deepEqual(entry.logins, []);
  assert.deepEqual(entry.requests, []);
});

test('attendance refresh displays verified stages while the detail read is still pending', async t => {
  const entry = await workbench(t, {
    holdAttendanceRead: true, initialForms: [existingLeave],
    initialPunchForms: [{ id: 'official-punch', date: older, time: '09:00', status: 'ACTIVE' }],
  });
  await waitUntil(() => entry.heldReads.length === 1, 'the initial attendance read should be in flight');
  const rows = entry.byId('rows');
  const refresh = entry.byId('refresh');
  const token = entry.readOptions[0]?.progressToken;
  const event = { type: 'we-time-attendance-progress', token, stage: 'exceptions', data: { period, exceptions } };
  try {
    assert.equal(typeof token, 'string');
    await entry.sendAttendanceProgress(event, { id: 'other-extension' });
    await entry.sendAttendanceProgress(event, { tab: { id: 99 } });
    await entry.sendAttendanceProgress(event, { frameId: 1 });
    await entry.sendAttendanceProgress({ ...event, token: token + '-stale' });
    assert.equal(rows.children.length, 0);

    await entry.sendAttendanceProgress(event);
    assert.deepEqual(rows.querySelectorAll('.date').map(node => node.textContent), [newer, older]);
    assert.equal(rows.querySelectorAll('.status').length, 0);
    assert.equal(refresh.disabled, true);
    assert.ok(rows.querySelectorAll('.record-action').every(button => button.disabled));
    assert.ok(rows.querySelectorAll('.leave-select-row').every(box => box.disabled));
    assert.ok(rows.querySelectorAll('.punch-correction-action').every(button => button.disabled));

    const pages = {
      ...event, stage: 'form-pages', data: {
        period, exceptions, partialForms: { forms: [existingLeave], formCount: 27, loadedCount: 20 },
      },
    };
    await entry.sendAttendanceProgress(pages);
    assert.deepEqual(rows.querySelectorAll('.status').map(node => node.textContent), ['审核中']);
    assert.match(entry.byId('notice').textContent, /已读取 20\/27 条/);
    assert.ok(rows.querySelectorAll('.record-action').every(button => button.disabled));
    await entry.sendAttendanceProgress({ ...pages, data: {
      ...pages.data, partialForms: { forms: [], formCount: 27, loadedCount: 10 },
    } });
    assert.deepEqual(rows.querySelectorAll('.status').map(node => node.textContent), ['审核中']);

    await entry.sendAttendanceProgress({
      ...event, stage: 'forms', data: { period, exceptions, forms: [existingLeave], formCount: 1 },
    });
    assert.deepEqual(rows.querySelectorAll('.status').map(node => node.textContent), ['审核中']);
    assert.equal(refresh.disabled, true);
    assert.ok(rows.querySelectorAll('.record-action').every(button => button.disabled));
    await entry.sendAttendanceProgress({ ...event, data: { period, exceptions: [] } });
    assert.deepEqual(rows.querySelectorAll('.status').map(node => node.textContent), ['审核中']);
  } finally {
    entry.heldReads[0].resolve();
    await entry.whenIdle();
  }

  assert.deepEqual(rows.querySelectorAll('.status').map(node => node.textContent), ['审核中', '审核中']);
  assert.equal(rows.querySelectorAll('.leave-select-row').filter(box => !box.disabled).length, 0);
  await entry.sendAttendanceProgress({ ...event, data: { period, exceptions: [] } });
  assert.equal(rows.children.length, 2);
  assert.deepEqual(entry.focusChanges, []);
  assert.deepEqual(entry.requests, []);
  assert.deepEqual(entry.punchCorrections, []);
});

test('attendance refresh leaves partial rows read-only and reports an incomplete read after a failure', async t => {
  const entry = await workbench(t, { holdAttendanceRead: true });
  await waitUntil(() => entry.heldReads.length === 1, 'the initial attendance read should be in flight');
  const rows = entry.byId('rows');
  try {
    await entry.sendAttendanceProgress({
      type: 'we-time-attendance-progress', token: entry.readOptions[0]?.progressToken,
      stage: 'exceptions', data: { period, exceptions },
    });
    assert.equal(rows.children.length, 2);
  } finally {
    entry.heldReads[0].reject(new Error('模拟补卡查询过程中原页面断开'));
    await entry.whenIdle();
  }
  assert.equal(rows.children.length, 2);
  assert.ok(rows.querySelectorAll('.muted').some(node => node.textContent === '处理单据未读齐。'));
  assert.ok(!rows.querySelectorAll('.muted').some(node => node.textContent.includes('正在读取')));
  assert.ok(rows.querySelectorAll('.record-action').every(button => button.disabled));
  assert.ok(rows.querySelectorAll('.leave-select-row').every(box => box.disabled));
  assert.equal(entry.byId('refresh').disabled, false);
  assert.equal(entry.byId('leave-batch-start').disabled, true);
  assert.ok(rows.querySelectorAll('.punch-correction-action').every(button => button.disabled));
  assert.deepEqual(entry.requests, []);
  assert.deepEqual(entry.punchCorrections, []);
});

test('attendance count includes only leave overlapping the attendance period', async t => {
  const monthForms = Array.from({ length: 6 }, (_, index) => {
    const date = '2026-11-0' + (index + 2);
    return { ...existingLeave, id: 'month-' + index, start: date + ' 09:00', end: date + ' 09:30' };
  });
  const carryover = { ...existingLeave, id: 'carryover', start: '2026-10-31 18:00', end: '2026-11-01 10:00' };
  const entry = await workbench(t, { initialForms: [...olderForms, ...monthForms, carryover, existingLeave] });
  await entry.whenIdle();
  assert.match(entry.byId('result-count').textContent, /本周期 8 张请假单/);
  assert.doesNotMatch(entry.byId('result-count').textContent, /27/);
  assert.equal(entry.byId('rows').querySelectorAll('.status')[0].textContent, '审核中');
});

test('manual refresh shows matched forms from loaded pages while the incomplete result remains read-only', async t => {
  const entry = await workbench(t, { initialForms: [...olderForms, existingLeave] });
  await entry.whenIdle();
  entry.setFormsPageLimit(10);
  await entry.byId('refresh').click();
  const rows = entry.byId('rows');
  assert.equal(rows.querySelectorAll('.status')[0].textContent, '审核中');
  assert.ok(rows.querySelectorAll('.muted').some(node => node.textContent === '处理单据未读齐。'));
  assert.ok(rows.querySelectorAll('.record-action').every(action => action.disabled));
  assert.match(entry.byId('result-count').textContent, /本周期已读取 1 张请假单（未读齐）/);
  assert.match(entry.byId('notice').textContent, /当前筛选范围/);

  entry.setFormsPageLimit(Infinity);
  await entry.byId('refresh').click();
  assert.equal(rows.querySelectorAll('.leave-select-row').filter(box => !box.disabled).length, 1);
});

test('the bridge is a background and uses the shared motion preference across themes', async t => {
  const entry = await workbench(t, { reducedMotion: true });
  await entry.whenIdle();
  assert.equal(entry.byId('bridge-toggle'), null);
  assert.ok(entry.byId('bridge-atmosphere'));
  const row = entry.byId('rows').querySelectorAll('.leave-select-row')[0];
  await row.click();
  const selector = entry.byId('workbench-theme');
  const motion = entry.byId('background-motion');
  await motion.click();
  for (const theme of ['lunar', 'minimal', 'bridge']) {
    selector.value = theme;
    await selector.dispatch('change');
    assert.equal(entry.body.dataset.backgroundMotion, 'playing');
  }
  await motion.click();
  assert.equal(entry.body.dataset.backgroundMotion, 'paused');
  assert.equal(row.checked, true);
  assert.equal(entry.read.length, 1);
  assert.deepEqual(entry.requests, []);
});

test('background motion starts paused with reduced motion and can be enabled explicitly', async t => {
  const entry = await workbench(t, { reducedMotion: true });
  await entry.whenIdle();
  assert.equal(entry.body.dataset.backgroundMotion, 'paused');
  const control = entry.byId('background-motion');
  assert.equal(control.textContent, '播放背景动效');
  await control.click();
  assert.equal(entry.body.dataset.backgroundMotion, 'playing');
  assert.equal(control.textContent, '暂停背景动效');
  await control.click();
  assert.equal(entry.localEntries.get('we-time-background-motion'), 'paused');
  assert.equal(entry.body.dataset.backgroundMotion, 'paused');
  assert.equal(entry.read.length, 1);
});

test('switches appearance without reloading records, losing selections or changing motion', async t => {
  const entry = await workbench(t, { reducedMotion: true, savedTheme: 'unsupported' });
  await entry.whenIdle();
  const selector = entry.byId('workbench-theme');
  assert.equal(entry.body.dataset.workbenchTheme, 'bridge');
  assert.equal(selector.value, 'bridge');
  assert.equal(entry.byId('workbench-tabs').getAttribute('aria-orientation'), 'horizontal');

  const row = entry.byId('rows').querySelectorAll('.leave-select-row')[0];
  await row.click();
  const reads = entry.read.length;
  selector.value = 'lunar';
  await selector.dispatch('change');

  assert.equal(entry.body.dataset.workbenchTheme, 'lunar');
  assert.equal(entry.localEntries.get('we-time-workbench-theme'), 'lunar');
  assert.equal(entry.byId('workbench-tabs').getAttribute('aria-orientation'), 'vertical');
  assert.equal(entry.body.dataset.backgroundMotion, 'paused');
  assert.equal(entry.byId('rows').querySelectorAll('.leave-select-row')[0], row);
  assert.equal(row.checked, true);
  assert.equal(entry.byId('attendance-tab').getAttribute('aria-selected'), 'true');
  assert.equal(entry.read.length, reads);
  assert.deepEqual(entry.requests, []);
});

test('restores the selected theme when the workbench opens again on a narrow screen', async t => {
  const entry = await workbench(t, { savedTheme: 'lunar', wideLayout: false });
  await entry.whenIdle();
  assert.equal(entry.body.dataset.workbenchTheme, 'lunar');
  assert.equal(entry.byId('workbench-theme').value, 'lunar');
  assert.equal(entry.byId('workbench-tabs').getAttribute('aria-orientation'), 'horizontal');
});

for (const savedTheme of ['bridge', 'lunar']) {
  test('advance leave works on an empty list, including a cross-month annual request in ' + savedTheme, async t => {
    const entry = await workbench(t, { savedTheme, exceptionRows: [], leaveApi: 'accepted' });
    const { byId, apiRequests } = entry;
    await entry.whenIdle();
    assert.equal(byId('table-area').hidden, true);
    assert.equal(byId('future-leave').hidden, false);
    await byId('future-leave').click();
    assert.equal(byId('action-dialog').open, true);
    assert.equal(byId('future-leave-start').value, attendanceTime(Date.now() + 86400000).slice(0, 10));
    assert.equal(byId('calendar-leave-start').value, '09:00');
    assert.equal(byId('calendar-leave-end').value, '18:00');
    await byId('dismiss-action').click();
    assert.equal(apiRequests.length, 0);
    await byId('future-leave').click();
    await entry.selectActionKind('annual');
    byId('future-leave-start').value = '2099-12-31';
    await byId('future-leave-start').dispatch('input');
    assert.equal(byId('future-leave-end').value, '2099-12-31');
    byId('future-leave-end').value = '2100-01-02';
    await byId('future-leave-end').dispatch('input');
    byId('leave-description').value = '  回乡  ';
    await byId('leave-description').dispatch('input');
    byId('calendar-leave-end').value = '16:30';
    await byId('calendar-leave-end').dispatch('input');
    assert.match(byId('action-planned-period').textContent, /2099-12-31 09:00.*2100-01-02 16:30/);
    assert.equal(apiRequests.length, 0);
    await byId('action-form').dispatch('submit');
    await entry.whenIdle();
    assert.equal(apiRequests.length, 1);
    assert.deepEqual(apiRequests[0].row, { date: '2099-12-31', start: '2099-12-31 09:00', end: '2100-01-02 16:30' });
    assert.equal(apiRequests[0].kind, 'annual');
    assert.equal(apiRequests[0].description, '回乡');
    assert.equal(byId('rows').children.length, 0);
    assert.match(byId('notice').textContent, /已提交.*审核中/);
    assert.ok(entry.readOptions.slice(-2).every(options => options?.refreshForms));
  });
}

test('minimal calendar opens a future date directly and refreshes the right month', async t => {
  const entry = await workbench(t, {
    savedTheme: 'minimal', attendancePeriod: { start: '2099-12-01', end: '2099-12-31' },
    exceptionRows: [], leaveApi: 'accepted',
  });
  await entry.whenIdle();
  const { byId } = entry;
  const day = date => byId('calendar-rows').children.flatMap(week => week.children).find(cell => cell.dataset.date === date);
  assert.equal(byId('calendar-leave-select-all').disabled, true);
  assert.equal(day('2099-12-20').querySelectorAll('.leave-select-row').length, 0);
  assert.equal(day('2099-12-20').querySelectorAll('.calendar-future-leave').length, 1);
  await byId('calendar-next').click();
  assert.equal(byId('exception-batch').hidden, true);
  assert.match(byId('calendar-month').textContent, /2100 年 1 月/);
  assert.equal(day('2099-12-31').querySelectorAll('.calendar-future-leave').length, 0);
  await day('2100-01-04').querySelectorAll('.calendar-future-leave')[0].click();
  assert.equal(byId('future-leave-start').value, '2100-01-04');
  assert.equal(byId('future-leave-end').value, '2100-01-04');
  assert.equal(byId('confirm-action').disabled, false);
  await byId('action-form').dispatch('submit');
  await entry.whenIdle();
  assert.equal(entry.apiRequests.length, 1);
  assert.equal(entry.apiRequests[0].kind, 'transfer');
  assert.equal(entry.apiRequests[0].description, '因为个人原因请假');
  assert.equal(day('2100-01-04').querySelectorAll('.calendar-future-leave').length, 0);
  assert.equal(day('2100-01-04').querySelectorAll('.calendar-leave-pending').length, 2);
  await byId('calendar-current').click();
  assert.equal(byId('exception-batch').hidden, false);
  assert.equal(byId('calendar-prev').disabled, true);
});

test('calendar select-all and one-click transfers never include future dates, even with a premature exception', async t => {
  const now = Date.parse('2026-11-26T03:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const entry = await workbench(t, {
    savedTheme: 'minimal', exceptionRows: [...exceptions, { ...exceptions[0], id: 'future', date: '2026-11-27' }],
  });
  await entry.whenIdle();
  const { byId } = entry;
  const boxes = () => byId('calendar-rows').querySelectorAll('.leave-select-row').filter(box => box.checked);
  await byId('calendar-leave-select-all').click();
  assert.deepEqual(boxes().map(box => box.dataset.calendarDate), [older, newer]);
  await byId('calendar-next').click();
  assert.equal(byId('leave-batch-start').disabled, true);
  await byId('calendar-prev').click();
  assert.equal(boxes().length, 2);
  await byId('leave-auto-start').click();
  assert.match(byId('calendar-batch-summary').textContent, /2 天异常/);
  await byId('calendar-batch-cancel').click();
  assert.deepEqual(entry.apiRequests, []);
});

test('advance leave blocks invalid and overlapping times and rechecks fresh forms before submitting', async t => {
  const date = '2099-12-27';
  const form = { ...existingLeave, start: date + ' 10:00', end: date + ' 11:00' };
  const entry = await workbench(t, { exceptionRows: [], initialForms: [form], leaveApi: 'accepted' });
  const { byId } = entry;
  await entry.whenIdle();
  await byId('future-leave').click();
  for (const start of ['2020-01-01', date]) {
    byId('future-leave-start').value = start;
    await byId('future-leave-start').dispatch('input');
    assert.equal(byId('confirm-action').disabled, true);
    await byId('action-form').dispatch('submit');
    assert.equal(byId('action-dialog').open, true);
  }
  assert.match(byId('action-help').textContent, /已有审核中/);
  byId('calendar-leave-end').value = '10:00';
  await byId('calendar-leave-end').dispatch('input');
  assert.equal(byId('confirm-action').disabled, false);
  entry.addOfficialForm({ ...form, id: 'newly-approved', status: 'COMPLETED', start: date + ' 09:30' });
  await byId('action-form').dispatch('submit');
  await entry.whenIdle();
  assert.equal(entry.apiRequests.length, 0);
  assert.match(byId('notice').textContent, /重叠/);
});

test('a later start becomes invalid during review and cannot be submitted as an exception', async t => {
  let now = Date.parse('2026-12-28T00:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const entry = await workbench(t, { exceptionRows: [], leaveApi: 'accepted' });
  await entry.whenIdle();
  const { byId } = entry;
  await byId('future-leave').click();
  byId('future-leave-start').value = '2026-12-28';
  await byId('future-leave-start').dispatch('input');
  assert.equal(byId('confirm-action').disabled, false);
  now = Date.parse('2026-12-28T01:00:00Z');
  await byId('action-form').dispatch('submit');
  assert.equal(byId('confirm-action').disabled, true);
  assert.equal(byId('action-dialog').open, true);
  assert.equal(entry.apiRequests.length, 0);
});

test('shows a Monday-first calendar with shared leave selection, slot history and pending leave excluding punch actions', async t => {
  const date = '2026-12-07';
  const slotLeave = (id, start, end, status) => ({
    id, type: '调休假', status, start: date + ' ' + start, end: date + ' ' + end,
    reason: '其他', description: id === 'morning' ? '因交通拥堵' : '个人事务',
  });
  const entry = await workbench(t, {
    savedTheme: 'minimal', attendancePeriod: decemberPeriod,
    exceptionRows: [
      { id: 'late', date, type: '迟到(次)', expected: '09:00', actual: '09:18' },
      { id: 'early', date, type: '早退(次)', expected: '18:00', actual: '17:40' },
    ],
    initialForms: [slotLeave('morning', '09:00', '09:30', 'ACTIVE'), slotLeave('evening', '17:30', '18:00', 'CANCEL')],
  });
  await entry.whenIdle();
  assert.equal(entry.byId('attendance-calendar').hidden, false);
  assert.equal(entry.byId('attendance-list').hidden, true);
  const weeks = entry.byId('calendar-rows').children;
  assert.ok(weeks.every(week => week.children.length === 7));
  assert.equal(weeks[0].children[0].dataset.date, '2026-11-30');

  const day = weeks.flatMap(week => week.children).find(cell => cell.dataset.date === date);
  const [morning, evening] = day.querySelectorAll('.calendar-slot');
  assert.equal(morning.querySelectorAll('.calendar-leave-pending').length, 1);
  assert.equal(morning.querySelectorAll('.calendar-apply-action').length, 0);
  assert.equal(morning.querySelectorAll('.punch-correction-action').length, 0);
  assert.equal(evening.querySelectorAll('.calendar-leave-retired').length, 1);
  assert.equal(evening.querySelectorAll('.calendar-apply-action').length, 1);
  assert.equal(evening.querySelectorAll('.punch-correction-action')[0].textContent, '补卡 18:00');
  await morning.querySelectorAll('.calendar-leave')[0].click();
  assert.equal(entry.byId('leave-history-dialog').open, true);
  const record = entry.byId('leave-history-rows').children[0];
  assert.equal(record.children[4].textContent, '其他');
  assert.equal(record.children[5].textContent, '因交通拥堵');
  await entry.byId('leave-history-close').click();

  await evening.querySelectorAll('.calendar-apply-action')[0].click();
  assert.equal(entry.byId('calendar-leave-times').hidden, true);
  assert.equal(entry.byId('calendar-leave-start').disabled, true);
  assert.match(entry.byId('action-planned-period').textContent, /17:30.*18:00/);
  await entry.byId('dismiss-action').click();
  await evening.querySelectorAll('.leave-select-row')[0].click();
  assert.equal(entry.byId('leave-batch-count').textContent, '已选 1 条异常');
  const selector = entry.byId('workbench-theme');
  selector.value = 'bridge';
  await selector.dispatch('change');
  assert.equal(entry.byId('attendance-calendar').hidden, true);
  assert.equal(entry.byId('rows').querySelectorAll('.leave-select-row').filter(box => box.checked).length, 1);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.punch-correction-action').map(action => action.textContent),
    ['打卡异常申请 18:00']);
  assert.deepEqual(entry.requests, []);
});

test('calendar select-all tracks eligible exceptions across weeks and excludes a slot covered by active leave', async t => {
  const restored = '2026-12-07';
  const occupied = '2026-12-10';
  const wholeShift = '2026-12-15';
  const entry = await workbench(t, {
    browserNodeLists: true,
    savedTheme: 'minimal', attendancePeriod: decemberPeriod,
    exceptionRows: [
      { id: 'late-restored', date: restored, type: '迟到(次)', expected: '09:00', actual: '09:18' },
      { id: 'late-occupied', date: occupied, type: '迟到(次)', expected: '09:00', actual: '09:18' },
      { id: 'shift-in', date: wholeShift, type: '上班未刷卡', expected: '08:30' },
      { id: 'shift-out', date: wholeShift, type: '下班未刷卡', expected: '17:30' },
    ],
    initialForms: [
      { ...existingLeave, id: 'retired', start: restored + ' 09:00', end: restored + ' 09:30', status: 'CANCEL' },
      { ...existingLeave, id: 'active', start: occupied + ' 11:00', end: occupied + ' 11:30' },
    ],
  });
  await entry.whenIdle();
  const all = entry.byId('calendar-leave-select-all');
  const count = entry.byId('leave-batch-count');
  const start = entry.byId('leave-batch-start');
  const calendarRows = entry.byId('calendar-rows');
  const calendarBoxes = () => [...calendarRows.querySelectorAll('.leave-select-row')];
  const selector = entry.byId('workbench-theme');
  assert.ok(all, 'calendar select-all control is present');
  assert.equal(all.disabled, false);
  assert.equal(all.checked, false);
  assert.equal(all.indeterminate, false);
  assert.equal(start.disabled, true);

  selector.value = 'bridge';
  await selector.dispatch('change');
  const occupiedRow = [...entry.byId('rows').querySelectorAll('.leave-select-row')]
    .find(box => box.getAttribute('aria-label').includes(occupied));
  assert.equal(occupiedRow.disabled, false);
  await occupiedRow.click();
  assert.equal(start.disabled, false);
  selector.value = 'minimal';
  await selector.dispatch('change');
  assert.equal(start.disabled, true);
  assert.equal(count.textContent, '已选 0 条异常');

  await all.click();
  const checked = calendarBoxes().filter(box => box.checked);
  assert.equal(checked.length, 2);
  assert.ok(checked.some(box => box.getAttribute('aria-label').includes(restored)));
  assert.ok(checked.some(box => box.getAttribute('aria-label').includes(wholeShift)));
  assert.equal(all.checked, true);
  assert.equal(all.indeterminate, false);
  assert.equal(count.textContent, '已选 2 条异常');
  assert.equal(start.disabled, false);
  await start.click();
  const dialog = entry.byId('calendar-batch-dialog');
  assert.equal(dialog.open, true);
  const summary = entry.byId('calendar-batch-summary').textContent;
  assert.ok(summary.includes(restored) && summary.includes(wholeShift) && !summary.includes(occupied));
  assert.deepEqual(entry.requests, []);
  await entry.byId('calendar-batch-cancel').click();
  assert.equal(dialog.open, false);

  await start.click();
  selector.value = 'bridge';
  await selector.dispatch('change');
  await entry.byId('calendar-batch-confirm').click();
  assert.equal(dialog.open, false);
  assert.deepEqual(entry.requests, []);
  selector.value = 'minimal';
  await selector.dispatch('change');

  await checked[0].click();
  assert.equal(all.checked, false);
  assert.equal(all.indeterminate, true);
  assert.equal(count.textContent, '已选 1 条异常');
  await all.click();
  assert.equal(all.checked, true);
  await all.click();
  assert.equal(calendarBoxes().some(box => box.checked), false);
  assert.equal(all.checked, false);
  assert.equal(all.indeterminate, false);
  assert.equal(start.disabled, true);
});

test('calendar batch skips a newly covered slot before writing and submits the other selected slot', async t => {
  const first = '2026-12-07';
  const second = '2026-12-15';
  const entry = await workbench(t, {
    savedTheme: 'minimal', attendancePeriod: decemberPeriod, leaveApi: 'accepted',
    exceptionRows: [first, second].map(date => ({
      id: date, date, type: '迟到(次)', expected: '09:00', actual: '09:18',
    })),
  });
  await entry.whenIdle();
  const all = entry.byId('calendar-leave-select-all');
  assert.ok(all, 'calendar select-all control is present');
  await all.click();
  await entry.byId('leave-batch-start').click();
  assert.equal(entry.byId('calendar-batch-dialog').open, true);
  assert.deepEqual(entry.apiRequests, []);
  entry.addOfficialForm({ ...existingLeave, start: first + ' 11:00', end: first + ' 11:30' });
  await entry.byId('calendar-batch-confirm').click();
  await entry.whenIdle();
  assert.deepEqual(entry.apiRequests.map(request => request.row), [
    { date: second, start: second + ' 09:00', end: second + ' 09:30' },
  ]);
  assert.ok(entry.readOptions.some(options => options?.refreshForms));
});

test('calendar leave hides on normal slots and lets a single missed punch use manually reviewed times', async t => {
  const date = '2026-12-10';
  const approved = { ...existingLeave, status: 'COMPLETED', start: `${date} 09:00`, end: `${date} 09:30` };
  const entry = await workbench(t, {
    savedTheme: 'minimal', attendancePeriod: decemberPeriod, initialForms: [approved], leaveApi: 'accepted',
    exceptionRows: [
      { id: 'late', date, type: '迟到(次)', expected: '09:00', actual: '09:26' },
      { id: 'missed-departure', date, type: '下班未刷卡', expected: '18:00' },
    ],
  });
  await entry.whenIdle();
  const weeks = entry.byId('calendar-rows').children;
  assert.equal(weeks[0].children[0].querySelectorAll('.calendar-apply-action').length, 0);
  assert.equal(weeks[0].children[1].querySelectorAll('.calendar-apply-action').length, 0);
  const day = weeks.flatMap(week => week.children).find(cell => cell.dataset.date === date);
  const [morning, evening] = day.querySelectorAll('.calendar-slot');
  assert.equal(morning.querySelectorAll('.calendar-apply-action').length, 0);
  await evening.querySelectorAll('.calendar-apply-action')[0].click();
  assert.equal(entry.byId('action-dialog').open, true);
  assert.equal(entry.byId('calendar-leave-times').hidden, false);
  assert.equal(entry.byId('confirm-action').disabled, true);
  const start = entry.byId('calendar-leave-start');
  const end = entry.byId('calendar-leave-end');
  start.value = '13:00';
  end.value = '13:25';
  await end.dispatch('input');
  assert.equal(entry.byId('confirm-action').disabled, true);
  end.value = '13:30';
  await end.dispatch('input');
  assert.equal(entry.byId('confirm-action').disabled, false);
  assert.match(entry.byId('action-planned-period').textContent, /13:00.*13:30/);
  assert.deepEqual(entry.apiRequests, []);

  await entry.byId('action-form').dispatch('submit');
  await entry.whenIdle();
  assert.deepEqual(entry.apiRequests.map(request => request.row), [{ date, start: `${date} 13:00`, end: `${date} 13:30` }]);
  const updatedDay = entry.byId('calendar-rows').children.flatMap(week => week.children).find(cell => cell.dataset.date === date);
  assert.equal(updatedDay.querySelectorAll('.calendar-apply-action').length, 0);
});

test('calendar leave checks the whole slot again before dispatching a request', async t => {
  const date = '2026-12-10';
  const entry = await workbench(t, {
    savedTheme: 'minimal', attendancePeriod: decemberPeriod, leaveApi: 'accepted',
    exceptionRows: [{ id: 'missed-arrival', date, type: '上班未刷卡', expected: '09:00' }],
  });
  await entry.whenIdle();
  const day = entry.byId('calendar-rows').children.flatMap(week => week.children).find(cell => cell.dataset.date === date);
  await day.querySelectorAll('.calendar-apply-action')[0].click();
  entry.byId('calendar-leave-start').value = '09:00';
  entry.byId('calendar-leave-end').value = '09:30';
  await entry.byId('calendar-leave-end').dispatch('input');
  entry.addOfficialForm({ ...existingLeave, start: `${date} 11:00`, end: `${date} 11:30` });

  await entry.byId('action-form').dispatch('submit');
  await entry.whenIdle();
  assert.equal(entry.readOptions.at(-1)?.refreshForms, true);
  assert.deepEqual(entry.apiRequests, []);
  assert.match(entry.byId('notice').textContent, /该时段已有审核中或已通过的请假单/);
});

test('calendar full-shift missed punches use one leave action prefilled with official shift times', async t => {
  const date = '2026-12-04';
  const entry = await workbench(t, {
    savedTheme: 'minimal', attendancePeriod: decemberPeriod, leaveApi: 'accepted',
    exceptionRows: [
      { id: 'missing-arrival', date, type: '上班未刷卡', expected: '08:30' },
      { id: 'missing-departure', date, type: '下班未刷卡', expected: '17:30' },
    ],
  });
  await entry.whenIdle();
  const day = entry.byId('calendar-rows').children.flatMap(week => week.children).find(cell => cell.dataset.date === date);
  const [morning, evening] = day.querySelectorAll('.calendar-slot');
  assert.equal(morning.querySelectorAll('.calendar-apply-action').length, 1);
  assert.equal(evening.querySelectorAll('.calendar-apply-action').length, 0);
  assert.equal(morning.querySelectorAll('.calendar-slot-clock')[0].textContent, '08:30');
  assert.equal(evening.querySelectorAll('.calendar-slot-clock')[0].textContent, '17:30');
  assert.doesNotMatch(morning.querySelectorAll('.leave-select-row')[0].getAttribute('aria-label'), /拟请假/);
  assert.equal(evening.querySelectorAll('.leave-select-row').length, 0);
  assert.equal(morning.querySelectorAll('.punch-correction-action').length, 1);
  assert.equal(evening.querySelectorAll('.punch-correction-action').length, 1);

  await morning.querySelectorAll('.calendar-apply-action')[0].click();
  assert.equal(entry.byId('calendar-leave-times').hidden, false);
  assert.equal(entry.byId('calendar-leave-start').value, '08:30');
  assert.equal(entry.byId('calendar-leave-end').value, '17:30');
  assert.equal(entry.byId('action-planned-period').hidden, true);
  assert.equal(entry.byId('confirm-action').disabled, false);
  assert.deepEqual(entry.apiRequests, []);
  await entry.byId('action-form').dispatch('submit');
  await entry.whenIdle();
  assert.deepEqual(entry.apiRequests.map(request => request.row), [{ date, start: `${date} 08:30`, end: `${date} 17:30` }]);
});

test('calendar punch correction preflight blocks a later approved leave in the same slot', async t => {
  const date = '2026-12-10';
  const entry = await workbench(t, {
    savedTheme: 'minimal', attendancePeriod: decemberPeriod,
    exceptionRows: [{ id: 'late', date, type: '迟到(次)', expected: '09:00', actual: '09:26' }],
  });
  await entry.whenIdle();
  const day = entry.byId('calendar-rows').children.flatMap(week => week.children)
    .find(cell => cell.dataset.date === date);
  const [punch] = day.querySelectorAll('.punch-correction-action');
  await punch.click();
  assert.equal(entry.byId('action-dialog').open, true);
  entry.addOfficialForm({ ...existingLeave, status: 'COMPLETED', start: date + ' 11:00', end: date + ' 11:30' });
  await entry.byId('action-form').dispatch('submit');
  await entry.whenIdle();
  assert.deepEqual(entry.punchCorrections, []);
  assert.deepEqual(entry.nativePunchWrites, []);
  assert.match(entry.byId('notice').textContent, /已有审核中或已通过的请假单/);
});

test('checks newly pending leave before dispatching an already reviewed punch correction', async t => {
  const entry = await workbench(t);
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('.punch-correction-action')[0];
  await action.click();
  assert.equal(entry.byId('action-dialog').open, true);
  entry.addOfficialForm(existingLeave);

  await entry.byId('action-form').dispatch('submit');
  await entry.whenIdle();
  assert.equal(entry.byId('action-dialog').open, false);
  assert.match(entry.byId('notice').textContent, /已有审核中的请假单/);
  assert.deepEqual(entry.punchCorrections, []);
  assert.deepEqual(entry.nativePunchWrites, []);
  assert.equal(entry.byId('rows').querySelectorAll('.punch-correction-action').length, 1);
});

test('only an opened pending application reads its current approvers', async t => {
  const entry = await workbench(t, { attendanceApi: true, initialForms: [existingLeave] });
  await entry.whenIdle();
  const queries = () => entry.attendanceApiCalls.filter(call => call.op === 'current-approvers');
  assert.equal(queries().length, 0);
  await entry.byId('rows').querySelectorAll('button').find(node => node.textContent === '详情').click();
  const field = entry.byId('document-inspector-values').querySelectorAll('.current-approver')[0];
  await waitUntil(() => field.textContent === '甲、乙');
  assert.deepEqual(queries().map(q => [q.formType, q.processId]), [['PROCESSLEAVEFORM', existingLeave.id]]);
  assert.deepEqual(entry.requests, []);
});

for (const duplicate of [false, true]) {
  test('page-only leave identity requires a unique personal form for approvers, duplicate=' + duplicate, async t => {
    const official = { ...existingLeave, id: 'real-form' };
    const entry = await workbench(t, { attendanceApi: 'leave-scope-only', initialForms: [existingLeave],
      scopedWithdrawalForms: duplicate ? [official, { ...official, id: 'other' }] : [official] });
    await entry.whenIdle();
    await entry.byId('rows').querySelectorAll('button').find(node => node.textContent === '详情').click();
    const field = entry.byId('document-inspector-values').querySelectorAll('.current-approver')[0];
    await waitUntil(() => !field.textContent.includes('正在查询'));
    const lookups = entry.attendanceApiCalls.filter(call => call.op === 'current-approvers');
    assert.deepEqual(lookups.map(call => call.processId), duplicate ? [] : ['real-form']);
    assert.match(field.textContent, duplicate ? /暂未获取/ : /甲、乙/);
    assert.deepEqual(entry.requests, []);
  });
}

test('document details open in a modal, return focus on dismiss and close on refresh', async t => {
  const note = '预约调休\n详细安排';
  const entry = await workbench(t, { initialForms: [{ ...existingLeave, description: note }] });
  await entry.whenIdle();
  const panel = entry.byId('document-inspector');
  assert.equal(panel.tagName, 'DIALOG');
  assert.equal(panel.open, false);
  const details = entry.byId('rows').querySelectorAll('button').find(node => node.textContent === '详情');
  await details.click();
  assert.equal(panel.open, true);
  assert.equal(details.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(details.getAttribute('aria-expanded'), 'true');
  await waitUntil(() => entry.byId('document-inspector-values').querySelectorAll('.current-approver')[0].textContent !== '正在查询…');
  const values = entry.byId('document-inspector-values').querySelectorAll('dd').map(node => node.textContent);
  assert.deepEqual(values, [existingLeave.type, '审核中', '暂未获取，请在 WE-Time 核对', newer + ' 09:00 至 ' + newer + ' 09:30', note]);
  assert.equal(entry.read.length, 1);
  await entry.byId('document-inspector-close').click();
  assert.equal(panel.open, false);
  assert.equal(details.focused, true);
  await details.click();
  await panel.dispatch('cancel');
  assert.equal(panel.open, false);
  assert.equal(details.getAttribute('aria-expanded'), 'false');
  assert.equal(entry.byId('document-inspector-values').children.length, 0);
  await details.click();
  await entry.byId('refresh').click();
  assert.equal(panel.open, false);
  assert.deepEqual(entry.requests, []);
  assert.deepEqual(entry.withdrawals, []);
});

test('confirming one leave submits and verifies it in the background', async t => {
  const entry = await workbench(t, { sourceWindowId: 2,
    initialPunchForms: [{ id: 'existing-punch', date: older, time: '09:00', status: 'COMPLETED' }],
  });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '请假');
  await action.click();
  assert.equal(entry.byId('action-dialog').open, true);
  assert.deepEqual(entry.requests, []);
  assert.equal(entry.byId('leave-description').value, '因交通拥堵');
  entry.byId('leave-description').value = '  预约已改期  ';
  await entry.byId('leave-description').dispatch('input');
  await entry.byId('action-form').dispatch('submit');
  assert.deepEqual(entry.steps, ['read', 'read', 'submit ' + newer, 'read']);
  assert.equal(entry.requests.length, 1);
  assert.equal(entry.requests[0].submit, true);
  assert.equal(entry.requests[0].description, '预约已改期');
  assert.deepEqual(entry.prepared, []);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.status').map(node => node.textContent), ['审核中', '已通过']);
  assert.deepEqual(entry.focusChanges, []);
  assert.equal(entry.activeTabId, 1);
  assert.deepEqual(entry.injections.slice(-2), [
    { operation: 'stageApplication', sourceTab: 2, frontTab: 1 },
    { operation: 'readWeTimePage', sourceTab: 2, frontTab: 1 },
  ]);
});

test('single leave preview sends nothing and confirmation uses the shared leave API', async t => {
  const entry = await workbench(t, { leaveApi: 'accepted' });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '请假');
  await action.click();
  assert.equal(entry.byId('action-dialog').open, true);
  assert.deepEqual(entry.apiRequests, []);
  assert.deepEqual(entry.requests, []);

  await entry.byId('action-form').dispatch('submit');

  assert.deepEqual(entry.apiRequests.map(({ row }) => row.date), [newer]);
  assert.deepEqual(entry.requests, []);
  assert.deepEqual(entry.steps, ['read', 'read', 'api ' + newer, 'read']);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.status').map(node => node.textContent), ['审核中']);
});

test('switching leave types updates automatic text and preserves a manual description', async t => {
  const entry = await workbench(t);
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '请假');
  await action.click();
  const description = entry.byId('leave-description');
  assert.equal(description.value, '因交通拥堵');
  await entry.selectActionKind('annual');
  assert.equal(description.value, '因为个人原因请假');
  description.value = '预约就诊';
  await description.dispatch('input');
  await entry.selectActionKind('transfer');
  assert.equal(description.value, '预约就诊');
  assert.deepEqual(entry.requests, []);
});

test('processing records show matching leave and punch forms on the same row and keep disjoint punches separate', async t => {
  assert.match(markup, />处理单据<\/th>/);
  const date = missedPunchDates[0];
  const leaveNote = '家中有事\n具体安排 <已告知>';
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod,
    initialForms: [{ ...existingLeave, start: date + ' 09:00', end: date + ' 09:30', description: leaveNote }],
    initialPunchForms: [
      { id: 'punch-in', date, time: '09:00', direction: 'arrival', status: 'ACTIVE', reason: '其他', description: '早上漏刷' },
      { id: 'punch-out', date, time: '18:00', direction: 'departure', status: 'COMPLETED' },
      { id: 'conflicting-direction', date, time: '09:00', direction: 'departure', status: 'REJECT' },
    ],
  });
  await entry.whenIdle();
  const rows = entry.byId('rows').children;
  const [arrival] = rows.filter(row => row.children[1].textContent === date && row.children[3].textContent === '上班未刷卡');
  const [departure] = rows.filter(row => row.children[1].textContent === date && row.children[3].textContent === '下班未刷卡');
  assert.deepEqual(arrival.children[4].querySelectorAll('strong').map(node => node.textContent),
    [existingLeave.type, '上班补卡申请']);
  assert.deepEqual(arrival.children[4].querySelectorAll('.status').map(node => node.textContent), ['审核中', '审核中']);
  assert.deepEqual(arrival.children[4].querySelectorAll('.form-note').map(node => node.textContent),
    [`详细说明 · ${leaveNote}`, '原因「其他」', '早上漏刷']);
  assert.deepEqual(arrival.children[4].querySelectorAll('.text-button').map(node => node.textContent), ['撤销', '详情', '详情']);
  assert.deepEqual(departure.children[4].querySelectorAll('strong').map(node => node.textContent), ['下班补卡申请']);
  assert.deepEqual(departure.children[4].querySelectorAll('.status').map(node => node.textContent), ['已通过']);
  assert.deepEqual(departure.children[4].querySelectorAll('.form-note'), []);
  assert.ok(!rows.filter(row => row.children[1].textContent !== date)
    .some(row => row.children[4].querySelectorAll('.form-card').length));

  entry.addOfficialPunchForm({ id: 'older-punch', date: missedPunchDates[1], time: '09:00', status: 'CANCEL' });
  await entry.byId('refresh').click();
  assert.ok(entry.byId('rows').querySelectorAll('.status').some(node => node.textContent === '已撤销'));
});

test('each processing cell shows its newest record and toggles the remaining records in creation order', async t => {
  const date = missedPunchDates[0];
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod,
    initialForms: [
      { ...existingLeave, id: 'leave-old', type: '较早请假单', status: 'CANCEL', start: date + ' 09:00',
        end: date + ' 09:30', createdAt: Date.parse('2026-12-01T08:00:00Z') },
      { ...existingLeave, id: 'leave-new', type: '较新请假单', start: date + ' 09:00', end: date + ' 09:30',
        createdAt: Date.parse('2026-12-03T08:00:00Z') },
    ],
    initialPunchForms: [
      { id: 'punch-in', date, time: '09:00', status: 'ACTIVE', createdAt: Date.parse('2026-12-02T08:00:00Z') },
      { id: 'punch-out', date, time: '18:00', status: 'COMPLETED' },
    ],
  });
  await entry.whenIdle();
  const rows = entry.byId('rows').children;
  const arrival = rows.find(row => row.children[1].textContent === date && row.children[3].textContent === '上班未刷卡').children[4];
  const departure = rows.find(row => row.children[1].textContent === date && row.children[3].textContent === '下班未刷卡').children[4];
  assert.deepEqual(arrival.querySelectorAll('strong').map(node => node.textContent), ['较新请假单', '上班补卡申请', '较早请假单']);
  const toggle = arrival.querySelectorAll('.form-expansion')[0];
  const history = arrival.querySelectorAll('.form-history')[0];
  assert.ok(history.hidden);
  assert.equal(toggle.textContent, '+');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-controls'), history.id);
  assert.equal(departure.querySelectorAll('.form-expansion').length, 0);
  await toggle.click();
  assert.equal(history.hidden, false);
  assert.equal(toggle.textContent, '-');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  await history.querySelectorAll('.text-button')[0].click();
  const inspector = entry.byId('document-inspector');
  assert.equal(inspector.open, true);
  await toggle.click();
  assert.equal(history.hidden, true);
  assert.equal(inspector.open, false);
  assert.equal(toggle.textContent, '+');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(entry.requests, []);
});

test('an incomplete punch lookup leaves verified leave and punch data visible', async t => {
  const date = missedPunchDates[0];
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod, punchListComplete: false,
    punchCompleteDates: [date],
    initialForms: [{ ...existingLeave, start: date + ' 09:00', end: date + ' 09:30' }],
    initialPunchForms: [{ id: 'punch-out', date, time: '18:00', status: 'COMPLETED' }],
  });
  await entry.whenIdle();
  const today = entry.byId('rows').children.filter(row => row.children[1].textContent === date);
  assert.deepEqual(today.flatMap(row => row.children[4].querySelectorAll('strong')).map(node => node.textContent).sort(),
    [existingLeave.type, '下班补卡申请'].sort());
  assert.equal(today.flatMap(row => row.children[4].querySelectorAll('.punch-read-warning')).length, 0);
  const otherDay = entry.byId('rows').children.filter(row => row.children[1].textContent !== date);
  for (const row of otherDay) assert.match(row.children[4].querySelectorAll('.punch-read-warning')[0].textContent, /未读齐/);
});

test('a partial refresh keeps previously verified punch cards on an incomplete date', async t => {
  const date = missedPunchDates[0];
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod,
    initialPunchForms: [{ id: 'punch-out', date, time: '18:00', status: 'COMPLETED' }],
  });
  await entry.whenIdle();
  entry.hidePunchesOnPartialRead();
  await entry.byId('refresh').click();
  const row = entry.byId('rows').children.find(node => node.children[1].textContent === date &&
    node.children[3].textContent === '下班未刷卡');
  assert.equal(row.children[4].querySelectorAll('.status')[0]?.textContent, '已通过');
  assert.match(row.children[4].querySelectorAll('.punch-read-warning')[0].textContent, /未读齐/);
});

test('two missing punches stay separate and expose one whole-shift leave preview per date', async t => {
  const entry = await workbench(t, { exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod });
  await entry.whenIdle();
  const rows = entry.byId('rows').children;
  assert.equal(rows.length, 4);

  for (const date of missedPunchDates) {
    const dailyRows = rows.filter(row => row.querySelectorAll('.date')[0].textContent === date);
    const [arrival] = dailyRows.filter(row => row.children[3].textContent === '上班未刷卡');
    const [departure] = dailyRows.filter(row => row.children[3].textContent === '下班未刷卡');
    assert.equal(dailyRows.length, 2);
    assert.ok(arrival && departure);
    const interval = arrival.querySelectorAll('.interval')[0];
    assert.equal(interval.textContent, '应打卡 09:00');
    assert.equal(interval.querySelectorAll('.shift-interval')[0].textContent, '拟请假 09:00–18:00');
    assert.equal(departure.querySelectorAll('.shift-interval').length, 0);
    assert.match(departure.querySelectorAll('.interval')[0].textContent, /应打卡 18:00/);
    assert.equal(arrival.querySelectorAll('.leave-select-row')[0].disabled, false);
    assert.equal(departure.querySelectorAll('.leave-select-row')[0].disabled, true);
    const canRequestLeave = row => row.querySelectorAll('button').some(button => button.textContent === '请假' && !button.disabled);
    assert.equal(canRequestLeave(arrival), true);
    assert.equal(canRequestLeave(departure), false);
  }

  await entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '请假' && !button.disabled).click();
  assert.equal(entry.byId('action-dialog').open, true);
  assert.match(entry.byId('action-detail').textContent, /上下班均缺卡/);
  assert.equal(entry.byId('action-planned-period').hidden, false);
  assert.match(entry.byId('action-planned-period').textContent, /拟请假时段 09:00–18:00/);
  assert.deepEqual(entry.requests, []);
});

test('a missed-punch row sends the reviewed correction once, then refreshes the official data in the background', async t => {
  const entry = await workbench(t, { exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod, recomputeExceptionsAfterSubmit: true });
  await entry.whenIdle();
  const rows = entry.byId('rows').children;

  for (const row of rows) {
    const departure = row.children[3].textContent === '下班未刷卡';
    const expectedLabel = `打卡异常申请 ${departure ? '18:00' : '09:00'}`;
    assert.deepEqual(row.querySelectorAll('button').filter(button =>
      !button.disabled && button.textContent.startsWith('打卡异常申请')).map(button => button.textContent), [expectedLabel]);
  }

  await entry.byId('leave-select-all').click();
  assert.equal(entry.byId('rows').querySelectorAll('.leave-select-row').filter(box => box.checked).length, 2);
  assert.deepEqual(entry.punchCorrections, []);
  const departure = rows.find(row => row.children[3].textContent === '下班未刷卡');
  await departure.querySelectorAll('button').find(button => button.textContent === '打卡异常申请 18:00').click();

  assert.equal(entry.byId('action-dialog').open, true);
  assert.equal(entry.byId('punch-details').hidden, false);
  assert.equal(entry.byId('punch-date').textContent, missedPunchDates[0]);
  assert.equal(entry.byId('punch-time').textContent, '18:00');
  assert.equal(entry.byId('punch-reason').textContent, '其他');
  assert.equal(entry.byId('punch-description').value, '漏打卡补卡');
  assert.deepEqual(entry.punchCorrections, []);
  entry.byId('punch-description').value = '  离开办公室时漏刷\n请核对  ';
  await entry.byId('action-form').dispatch('submit');

  assert.equal(entry.byId('action-dialog').open, false);
  assert.equal(entry.punchCorrections.length, 1);
  const [[{ expiresAt, ...command }]] = entry.punchCorrections;
  assert.ok(Number.isSafeInteger(expiresAt));
  assert.deepEqual(command, { date: missedPunchDates[0], time: '18:00', description: '离开办公室时漏刷\n请核对', submit: true });
  assert.deepEqual(entry.requests, []);
  assert.deepEqual(entry.injections.find(call => call.operation === 'stagePunchCorrection'),
    { operation: 'stagePunchCorrection', sourceTab: 2, frontTab: 1 });
  assert.deepEqual(entry.focusChanges, []);
  assert.equal(entry.activeTabId, 1);
  assert.ok(entry.readOptions.filter(option => option?.punchOnly).length >= 2);
  assert.ok(entry.readOptions.some(option => option?.exceptionsOnly));
  assert.equal(entry.byId('rows').children.length, 3);
  assert.match(entry.byId('notice').textContent, /补卡申请已提交/);
});

test('recovers a lost punch receipt using the official result without dispatching a duplicate', async t => {
  const date = missedPunchDates[0];
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod, punchReceiptLost: true,
    initialPunchForms: [{ id: 'canceled-punch', date, time: '18:00', status: 'CANCEL' }],
  });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '打卡异常申请 18:00');
  await action.click();
  await entry.byId('action-form').dispatch('submit');
  assert.match(entry.byId('notice').textContent, /补卡申请已提交/);
  assert.equal(entry.punchCorrections.length, 1);
  const next = entry.byId('rows').querySelectorAll('.punch-correction-action')
    .find(button => button.textContent === '补卡已提交 18:00');
  assert.ok(next);
  assert.equal(next.disabled, true);
  const matching = entry.byId('rows').children.find(row => row.children[1].textContent === date &&
    row.children[3].textContent === '下班未刷卡');
  assert.deepEqual(matching.children[4].querySelectorAll('.status').map(node => node.textContent), ['已撤销', '审核中']);
  assert.deepEqual(entry.focusChanges, []);
});

test('automatically retries an exception-list refresh that failed after a confirmed punch', async t => {
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod,
    postWriteExceptionReadFails: 'once', recomputeExceptionsAfterSubmit: true,
  });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '打卡异常申请 18:00');
  await action.click();
  await entry.byId('action-form').dispatch('submit');
  assert.match(entry.byId('notice').textContent, /补卡申请已提交.*暂未更新/);
  await entry.runRecheck();
  assert.equal(entry.byId('rows').children.length, 3);
  assert.doesNotMatch(entry.byId('notice').textContent, /暂未更新/);
  assert.equal(entry.punchCorrections.length, 1);
});

test('a matching in-flight correction blocks a second submission even when it arrives after preview', async t => {
  const entry = await workbench(t, { exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '打卡异常申请 18:00');
  await action.click();
  entry.addOfficialPunchForm({ id: 'existing', date: missedPunchDates[0], time: '18:00', status: 'ACTIVE' });
  await entry.byId('action-form').dispatch('submit');
  assert.equal(entry.punchCorrections.length, 0);
  assert.match(entry.byId('notice').textContent, /已有补卡申请/);
  assert.equal(entry.byId('rows').querySelectorAll('.status')[0].textContent, '审核中');
});

test('a recently dispatched correction is held across workbench pages while official records catch up', async t => {
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod,
    punchWriteHolds: { [`2 ${missedPunchDates[0]} 18:00`]: Date.now() + 10_000 },
  });
  await entry.whenIdle();
  const locked = entry.byId('rows').children.filter(row => row.children[1].textContent === missedPunchDates[0]);
  const [action] = locked.flatMap(row => row.querySelectorAll('.punch-correction-action')).filter(button => button.textContent.includes('18:00'));
  assert.equal(action.disabled, true);
  assert.match(action.textContent, /等待补卡回执/);
  assert.ok(locked.every(row => row.querySelectorAll('.leave-select-row')[0].disabled));
  await action.click();
  assert.equal(entry.byId('action-dialog').open, false);
  assert.equal(entry.punchCorrections.length, 0);
});

test('checks a delayed punch record again in the background without sending another application', async t => {
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod, punchReceiptLost: true, publishPunchRecord: false,
  });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '打卡异常申请 18:00');
  await action.click();
  await entry.byId('action-form').dispatch('submit');
  assert.match(entry.byId('notice').textContent, /提交结果尚未确认/);
  entry.addOfficialPunchForm({ id: 'late-punch', date: missedPunchDates[0], time: '18:00', status: 'ACTIVE' });
  await entry.runRecheck();
  assert.match(entry.byId('notice').textContent, /补卡申请已提交/);
  assert.equal(entry.punchCorrections.length, 1);
  assert.equal(entry.pendingRechecks, 0);
});

test('canceling or encountering a pre-submit error preserves the user’s ability to edit the correction', async t => {
  const message = '测试 WE-Time 草稿暂不可用';
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod, punchStageError: message,
  });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '打卡异常申请 09:00');
  await action.click();
  await entry.byId('dismiss-action').click();
  assert.equal(entry.byId('action-dialog').open, false);
  assert.deepEqual(entry.punchCorrections, []);
  await action.click();
  const description = entry.byId('punch-description');
  description.value = '字'.repeat(201);
  await entry.byId('action-form').dispatch('submit');
  assert.match(entry.byId('action-help').textContent, /200 字/);
  assert.deepEqual(entry.punchCorrections, []);
  description.value = '上班漏刷';
  await entry.byId('action-form').dispatch('submit');
  assert.equal(entry.byId('action-dialog').open, true);
  assert.equal(entry.byId('action-help').textContent, message);
  assert.equal(description.value, '上班漏刷');
  assert.equal(description.disabled, false);
  assert.equal(entry.byId('confirm-action').disabled, false);
  assert.equal(entry.punchCorrections.length, 1);
});

test('only individual punch actions remain alongside batch leave controls', async t => {
  const entry = await workbench(t, { exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod });
  await entry.whenIdle();

  assert.equal(entry.byId('punch-select-all'), null);
  assert.equal(entry.byId('punch-batch-start'), null);
  assert.equal(entry.byId('punch-batch-preview'), null);
  const rows = entry.byId('rows');
  assert.equal(rows.querySelectorAll('.punch-select-candidate').length, 0);
  assert.equal(rows.querySelectorAll('.punch-correction-action').length, missedPunchRows.length);
  for (const row of rows.children) {
    const expectedTime = row.children[3].textContent === '下班未刷卡' ? '18:00' : '09:00';
    assert.deepEqual(row.querySelectorAll('.punch-correction-action').map(button => button.textContent), [
      `打卡异常申请 ${expectedTime}`,
    ]);
  }
  const selectableLeave = rows.querySelectorAll('.leave-select-row').find(box => !box.disabled);
  assert.ok(selectableLeave);
  await selectableLeave.click();
  assert.equal(entry.byId('leave-batch-start').disabled, false);
  assert.deepEqual(entry.punchCorrections, []);
});

test('a single punch submits its reviewed date and time through the signed-in API', async t => {
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod, punchWriteApi: 'accepted',
  });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('.punch-correction-action')
    .find(button => button.textContent === '打卡异常申请 09:00');
  await action.click();
  assert.deepEqual(entry.nativePunchWrites, []);
  entry.byId('punch-description').value = '  补打遗漏的卡  ';
  await entry.byId('action-form').dispatch('submit');
  assert.equal(entry.nativePunchWrites.length, 1);
  const [{ expiresAt, ...command }] = entry.nativePunchWrites;
  assert.ok(Number.isSafeInteger(expiresAt));
  assert.deepEqual(command, { date: missedPunchDates[0], time: '09:00', description: '补打遗漏的卡', submit: true });
  assert.deepEqual(entry.punchCorrections, []);
  assert.ok(entry.readOptions.some(option => option?.exceptionsOnly));
  assert.match(entry.byId('notice').textContent, /补卡申请已提交/);
});

test('a single punch only reads back after an uncertain API receipt', async t => {
  const entry = await workbench(t, {
    exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod, punchWriteApi: 'unconfirmed',
  });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('.punch-correction-action')
    .find(button => button.textContent === '打卡异常申请 09:00');
  await action.click();
  await entry.byId('action-form').dispatch('submit');
  assert.equal(entry.nativePunchWrites.length, 1);
  assert.deepEqual(entry.punchCorrections, []);
  assert.match(entry.byId('notice').textContent, /提交结果尚未确认/);
  const [{ date, time }] = entry.nativePunchWrites;
  entry.addOfficialPunchForm({ id: 'late-native-punch', date, time, status: 'ACTIVE' });
  await entry.runRecheck();
  assert.equal(entry.nativePunchWrites.length, 1);
  assert.deepEqual(entry.punchCorrections, []);
  assert.match(entry.byId('notice').textContent, /补卡申请已提交/);
  assert.equal(entry.pendingRechecks, 0);
});

test('choosing one of two single punch actions on a merged row sends only that time', async t => {
  const date = missedPunchDates[0];
  const entry = await workbench(t, {
    attendancePeriod: decemberPeriod,
    exceptionRows: ['迟到(次)', '旷工(次)'].map((type, id) => ({
      id, date, type, start: `${date} 09:00`, end: `${date} 10:00`,
    })),
  });
  await entry.whenIdle();
  assert.equal(entry.byId('rows').children.length, 1);
  const actions = entry.byId('rows').querySelectorAll('.punch-correction-action');
  assert.deepEqual(actions.map(button => button.textContent), [
    '打卡异常申请 09:00', '打卡异常申请 18:00',
  ]);
  await actions[1].click();
  assert.equal(entry.byId('punch-date').textContent, date);
  assert.equal(entry.byId('punch-time').textContent, '18:00');
  await entry.byId('action-form').dispatch('submit');
  assert.deepEqual(entry.punchCorrections.map(([{ time }]) => time), ['18:00']);
});

test('confirming one matching withdrawal verifies the new status in the background', async t => {
  const entry = await workbench(t, { initialForms: [existingLeave] });
  await entry.whenIdle();
  const action = entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '撤销');
  await action.click();
  assert.equal(entry.byId('action-dialog').open, true);
  assert.deepEqual(entry.withdrawals, []);
  await entry.byId('action-form').dispatch('submit');
  assert.deepEqual(entry.steps, ['read', 'read', 'withdraw', 'read', 'read']);
  const { id, ...form } = existingLeave;
  const [{ expiresAt, ...withdrawal }] = entry.withdrawals;
  assert.equal(entry.withdrawals.length, 1);
  assert.ok(Number.isSafeInteger(expiresAt) && expiresAt > Date.now());
  assert.deepEqual(withdrawal, { operation: 'withdraw', form, submit: true });
  assert.deepEqual(entry.prepared, []);
  assert.deepEqual(entry.formReads, [[id]]);
  assert.equal(entry.byId('rows').querySelectorAll('.status')[0].textContent, '已撤销');
  assert.deepEqual(entry.focusChanges, []);
  assert.equal(entry.activeTabId, 1);
  assert.deepEqual(entry.injections.slice(-3), [
    { operation: 'stageWithdrawal', sourceTab: 2, frontTab: 1 },
    { operation: 'readWeTimePage', sourceTab: 2, frontTab: 1 },
    { operation: 'readWeTimePage', sourceTab: 2, frontTab: 1 },
  ]);
});

test('withdrawal submits the confirmed official process once, reads back the same record, and hides approved cancellations', async t => {
  const approved = { ...existingLeave, id: 'approved', status: 'COMPLETED' };
  const entry = await workbench(t, { initialForms: [existingLeave, approved], attendanceApi: true, withdrawalApi: 'accepted' });
  await entry.whenIdle();
  const revoke = entry.byId('rows').querySelectorAll('button').filter(button => button.textContent === '撤销');
  assert.equal(revoke.length, 1);
  await revoke[0].click();
  assert.deepEqual(entry.nativeWithdrawals, []);
  await entry.byId('action-form').dispatch('submit');
  assert.equal(entry.nativeWithdrawals.length, 1);
  assert.equal(entry.nativeWithdrawals[0].form.processId, existingLeave.id);
  assert.equal(entry.nativeWithdrawals[0].form.status, 'ACTIVE');
  assert.deepEqual(entry.withdrawals, []);
  assert.ok(entry.byId('rows').querySelectorAll('.status').some(item => item.textContent === '已撤销'));
  assert.deepEqual(entry.focusChanges, []);
});

test('withdrawal verifies an exact page detail if its post-write forms API becomes unavailable', async t => {
  const entry = await workbench(t, {
    initialForms: [existingLeave], attendanceApi: 'forms-unavailable-after-withdrawal', withdrawalApi: 'accepted',
  });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '撤销').click();
  await entry.byId('action-form').dispatch('submit');
  assert.equal(entry.nativeWithdrawals.length, 1);
  assert.deepEqual(entry.withdrawals, []);
  assert.ok(entry.readOptions.some(option => option?.formsOnly && option.identifyLeave?.processId === existingLeave.id &&
    option.identifyLeave.status === 'CANCEL'));
  assert.equal(entry.byId('notice').textContent, '请假单已撤销。');
});

test('withdrawal binds a page row via the leave-only API and verifies a lost receipt without resending', async t => {
  const entry = await workbench(t, {
    initialForms: [existingLeave], attendanceApi: 'leave-scope-only', withdrawalApi: 'lost-receipt',
  });
  await entry.whenIdle();
  assert.equal(entry.injections.filter(call => call.operation === 'readWeTimePage').length, 1);
  await entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '撤销').click();
  await entry.byId('action-form').dispatch('submit');
  assert.equal(entry.nativeWithdrawals.length, 1);
  assert.equal(entry.nativeWithdrawals[0].form.processId, existingLeave.id);
  assert.deepEqual(entry.withdrawals, []);
  const scoped = entry.attendanceApiCalls.filter(call => call.op === 'form-heads' && call.formTypes.length === 1);
  assert.equal(scoped.length, 2);
  assert.ok(scoped.every(call => !call.period));
  assert.equal(entry.injections.filter(call => call.operation === 'readWeTimePage').length, 1);
  assert.equal(entry.byId('notice').textContent, '请假单已撤销。');
  assert.ok(entry.byId('rows').querySelectorAll('.status').some(item => item.textContent === '已撤销'));
});

test('withdrawal does not use the page when the complete scoped API does not uniquely match the reviewed row', async t => {
  for (const scopedWithdrawalForms of [[], [existingLeave, { ...existingLeave, id: 'duplicate' }]]) {
    const entry = await workbench(t, {
      initialForms: [existingLeave], attendanceApi: 'leave-scope-only', withdrawalApi: 'accepted', scopedWithdrawalForms,
    });
    await entry.whenIdle();
    await entry.byId('rows').querySelectorAll('button').find(button => button.textContent === '撤销').click();
    await entry.byId('action-form').dispatch('submit');
    assert.deepEqual(entry.nativeWithdrawals, []);
    assert.deepEqual(entry.withdrawals, []);
    assert.match(entry.byId('notice').textContent, /已变化|多张/);
  }
});

test('an unverified single leave locks further writes until refresh without switching tabs', async t => {
  const entry = await workbench(t, { unverified: true });
  await entry.whenIdle();
  const recordActions = () => entry.byId('rows').querySelectorAll('.record-action');
  await recordActions()[0].click();
  await entry.byId('action-form').dispatch('submit');

  assert.deepEqual(entry.steps, ['read', 'read', 'submit ' + newer, 'read']);
  assert.equal(entry.pendingRechecks, 1);
  assert.equal(entry.readOptions.at(-1)?.refreshForms, true);
  assert.equal(entry.requests.length, 1);
  assert.equal(entry.byId('rows').querySelectorAll('.status').length, 0);
  assert.ok(recordActions().every(action => action.disabled));
  assert.deepEqual(entry.focusChanges, []);
  assert.equal(entry.activeTabId, 1);
});

test('a single leave automatically checks for its delayed official form', async t => {
  const entry = await workbench(t, { delayAfterSubmit: 3, postWriteFullReadFails: true });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('.record-action')[0].click();
  await entry.byId('action-form').dispatch('submit');

  await entry.runRecheck();
  await entry.runRecheck();
  await entry.runRecheck();
  assert.deepEqual(entry.formReads, [[], [], ['submitted-1']]);
  assert.match(entry.byId('notice').textContent, /请假已提交，当前状态为审核中/);
  assert.equal(entry.requests.length, 1);
  assert.deepEqual(entry.focusChanges, []);
});

test('a lost submit response still refreshes official lists without submitting a second time', async t => {
  const entry = await workbench(t, { loseSubmissionResponse: true, recomputeExceptionsAfterSubmit: true });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('.record-action')[0].click();
  await entry.byId('action-form').dispatch('submit');

  assert.equal(entry.requests.length, 1);
  assert.deepEqual(entry.read.at(-1), ['submitted-1']);
  assert.equal(entry.readOptions.at(-1)?.refreshForms, true);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.date').map(node => node.textContent), [older]);
  assert.match(entry.byId('notice').textContent, /请假已提交/);
  assert.deepEqual(entry.focusChanges, []);
});

test('a confirmed single leave reloads the recalculated exception rows in the same workbench', async t => {
  const entry = await workbench(t, { recomputeExceptionsAfterSubmit: true });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('.record-action')[0].click();
  await entry.byId('action-form').dispatch('submit');

  assert.equal(entry.readOptions.at(-1)?.refreshForms, true);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.date').map(node => node.textContent), [older]);
  assert.match(entry.byId('notice').textContent, /请假已提交，当前状态为审核中/);
  assert.equal(entry.requests.length, 1);
  assert.deepEqual(entry.focusChanges, []);
});

test('a single leave receipt still refreshes exceptions when form pagination fails', async t => {
  const entry = await workbench(t, {
    initialForms: olderForms, recomputeExceptionsAfterSubmit: true, postWriteFormsPageLimit: 10,
  });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('.record-action')[0].click();
  await entry.byId('action-form').dispatch('submit');

  assert.equal(entry.requests.length, 1);
  assert.equal(entry.readOptions.at(-1)?.refreshForms, true);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.date').map(node => node.textContent), [older]);
  assert.match(entry.byId('notice').textContent, /WE-Time 已受理.*当前筛选范围/);
  assert.ok(entry.byId('rows').querySelectorAll('.record-action').every(action => action.disabled));
});

test('an incomplete exception refresh preserves the confirmed form and existing anomaly rows', async t => {
  const entry = await workbench(t, { postWriteExceptionReadFails: true });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('.record-action')[0].click();
  await entry.byId('action-form').dispatch('submit');

  assert.equal(entry.readOptions.at(-1)?.exceptionsOnly, true);
  assert.equal(entry.byId('rows').querySelectorAll('.date').length, 2);
  assert.equal(entry.byId('rows').querySelectorAll('.status')[0].textContent, '审核中');
  assert.match(entry.byId('notice').textContent, /请假已提交/);
  assert.equal(entry.requests.length, 1);
});

test('a submitted form being finalized updates the row and prevents a duplicate submission', async t => {
  const entry = await workbench(t, { submittedStatus: 'COMPLETING' });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('.record-action')[0].click();
  await entry.byId('action-form').dispatch('submit');

  assert.match(entry.byId('notice').textContent, /请假已提交，当前状态为审核中/);
  assert.equal(entry.byId('rows').querySelectorAll('.status')[0].textContent, '审核中');
  assert.equal(entry.byId('rows').querySelectorAll('.leave-select-row')[0].disabled, true);
  assert.equal(entry.requests.length, 1);
});

test('a single leave cannot write while the workbench leave lock is held', async t => {
  const entry = await workbench(t, { lockAvailable: false });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('.record-action')[0].click();
  await entry.byId('action-form').dispatch('submit');
  assert.deepEqual(entry.steps, ['read']);
  assert.deepEqual(entry.requests, []);
  assert.deepEqual(entry.focusChanges, []);
});

test('startup verifies a live existing source before loading attendance without opening login', async t => {
  const entry = await workbench(t, { attendanceApi: true });
  await entry.whenIdle();
  assert.deepEqual(entry.sessionChecks, [{ tab: 2, beforeRead: true }]);
  assert.equal(entry.byId('workbench').hidden, false);
  assert.equal(entry.byId('connect').hidden, true);
  assert.deepEqual(entry.logins, []);
  assert.deepEqual(entry.focusChanges, []);
});

test('startup leaves connection available without reading for an ambiguous or loading WE-Time session', async t => {
  for (const setup of [{ startupAuthError: 'UNAVAILABLE' }, { startupSourceStatus: 'loading' }]) {
    await t.test(JSON.stringify(setup), async child => {
      const entry = await workbench(child, setup);
      await entry.whenIdle();
      assert.deepEqual(entry.steps, []);
      assert.deepEqual(entry.logins, []);
      assert.deepEqual(entry.permissionRequests, []);
      assert.equal(entry.byId('connect').hidden, false);
      assert.equal(entry.byId('workbench').hidden, true);
    });
  }
});

test('startup opens login in front, then automatically returns to the originating workbench', async t => {
  const entry = await workbench(t, { existingSource: false, toolbarSource: false });
  await entry.whenIdle();
  await waitUntil(() => entry.logins.length > 0, 'expected one official login');
  assert.deepEqual(entry.logins, [foregroundLogin]);
  assert.equal(entry.activeTabId, 3);
  assert.deepEqual(entry.steps, []);
  assert.deepEqual(entry.permissionRequests, []);

  await entry.navigateLogin('https://accounts.feishu.cn/open-apis/authen/v1/index');
  await entry.navigateLogin('https://feishu30.gaiaworkforce.com/');
  await entry.navigateLogin(loginLanding, { signedIn: true, id: 99 });
  await entry.navigateLogin(loginLanding);
  assert.equal(entry.activeTabId, 3);
  assert.deepEqual(entry.focusChanges, []);
  assert.deepEqual(entry.steps, []);
  assert.equal(entry.byId('workbench').hidden, true);

  await entry.navigateLogin(loginLanding, { signedIn: true, hashChanged: false });
  await waitUntil(() => !entry.byId('workbench').hidden, 'expected automatic workbench refresh');
  assert.deepEqual(entry.logins, [foregroundLogin]);
  assert.equal(entry.activeTabId, 1);
  assert.deepEqual(entry.focusChanges, [{ tabId: 1, active: true }]);
  assert.deepEqual(entry.steps, ['read']);
  assert.ok(entry.injections.every(({ sourceTab }) => sourceTab === 3));
  assert.deepEqual(entry.injections.at(-1), { operation: 'readWeTimePage', sourceTab: 3, frontTab: 1 });
});

test('a startup LOGIN_REQUIRED report opens official login instead of reusing the expired tab', async t => {
  const entry = await workbench(t, { sourceError: 'LOGIN_REQUIRED' });
  await entry.whenIdle();
  await waitUntil(() => entry.logins.length > 0, 'expected automatic login after session expiry');
  assert.deepEqual(entry.sessionChecks, [{ tab: 2, beforeRead: true }]);
  assert.deepEqual(entry.steps, []);
  await entry.navigateLogin(loginLanding, { signedIn: true });
  await waitUntil(() => !entry.byId('workbench').hidden, 'expected automatic workbench refresh after expiry');
  assert.deepEqual(entry.logins, [foregroundLogin]);
  assert.deepEqual(entry.permissionRequests, []);
  assert.deepEqual(entry.steps, ['read']);
  assert.equal(entry.byId('workbench').hidden, false);
});

test('login completion does not steal focus after the user switches to an unrelated tab', async t => {
  const entry = await workbench(t, { existingSource: false, toolbarSource: false });
  await entry.whenIdle();
  entry.switchAway();
  await entry.navigateLogin(loginLanding, { signedIn: true });
  assert.equal(entry.activeTabId, 99);
  assert.deepEqual(entry.focusChanges, []);
  assert.deepEqual(entry.steps, []);

  await entry.returnToWorkbench();
  await waitUntil(() => !entry.byId('workbench').hidden, 'expected refresh on manually returning');
  assert.deepEqual(entry.steps, ['read']);
  assert.deepEqual(entry.focusChanges, []);
});

for (const sourceError of ['DRAFT_OPEN', 'INCOMPLETE']) {
  test('a startup ' + sourceError + ' report leaves official login untouched', async t => {
    const entry = await workbench(t, { sourceError });
    await entry.whenIdle();
    await entry.returnToWorkbench();
    assert.deepEqual(entry.logins, []);
    assert.deepEqual(entry.permissionRequests, []);
    assert.deepEqual(entry.steps, ['read']);
    assert.equal(entry.byId('notice').textContent, '模拟读取提示');
  });
}

test('first install connects without manual setup and saving the same tenant leaves work intact', async t => {
  let onChange;
  const storage = {
    local: { get: async () => ({}) },
    onChanged: { addListener(callback) { onChange = callback; } },
  };
  const entry = await workbench(t, { existingSource: false, hostGranted: false, toolbarSource: false, storage });
  await entry.whenIdle();
  assert.equal(entry.byId('connect').textContent, '飞书认证');
  assert.equal(entry.byId('connect').dataset.layout, 'welcome');
  assert.equal(entry.byId('notice').dataset.tone, 'intro');
  assert.deepEqual(entry.permissionRequests, []);
  assert.deepEqual(entry.logins, []);
  assert.deepEqual(entry.read, []);
  let reloads = 0;
  window.location = { reload() { reloads++; } };
  const goodwe = { companyCode: 'goodwe', appId: 'cli_a6c86b7482e1900c' };
  onChange({ weTimeTenant: { newValue: goodwe } }, 'local');
  assert.equal(reloads, 0);
  onChange({ weTimeTenant: { oldValue: goodwe, newValue: tenant } }, 'local');
  assert.equal(reloads, 1);
});

test('startup leaves host permission and login to an explicit click when access has not been granted', async t => {
  const entry = await workbench(t, { existingSource: false, hostGranted: false, toolbarSource: false });
  await entry.whenIdle();
  assert.deepEqual(entry.steps, []);
  assert.deepEqual(entry.logins, []);
  assert.deepEqual(entry.permissionRequests, []);
  assert.equal(entry.byId('connect').hidden, false);
  await entry.byId('connect').click();
  assert.equal(entry.permissionRequests.length, 1);
  assert.equal(entry.byId('connect').hidden, false);
  assert.equal(entry.byId('connect').disabled, false);
  assert.match(entry.byId('notice').textContent, /「飞书认证」/);
  assert.equal(entry.byId('notice').dataset.tone, 'warning');
  assert.deepEqual(entry.logins, []);
  assert.deepEqual(entry.steps, []);
});

test('first Feishu authentication hides the entry while signing in and after the automatic return', async t => {
  const entry = await workbench(t, {
    existingSource: false, toolbarSource: false, hostGranted: false, grantOnRequest: true,
  });
  await entry.whenIdle();
  const button = entry.byId('connect');
  assert.equal(button.textContent, '飞书认证');
  await button.click();
  assert.deepEqual(entry.logins, [foregroundLogin]);
  assert.equal(button.hidden, true);
  assert.deepEqual(entry.steps, []);
  await entry.navigateLogin(loginLanding, { signedIn: true });
  await waitUntil(() => !entry.byId('workbench').hidden, 'expected attendance after authentication');
  assert.equal(button.hidden, true);
  assert.deepEqual(entry.steps, ['read']);
});

test('invalid connection settings still lead to setup instead of authentication', async t => {
  const storage = { local: { get: async () => ({ weTimeTenant: {} }) } };
  const entry = await workbench(t, { storage, existingSource: false, hostGranted: false, toolbarSource: false });
  await entry.whenIdle();
  assert.equal(entry.byId('connect').textContent, '设置 WE-Time');
  assert.equal(entry.byId('notice').dataset.tone, 'warning');
  assert.deepEqual(entry.logins, []);
});

test('closing the pending official login allows manual reconnect without another automatic login', async t => {
  const entry = await workbench(t, { existingSource: false, toolbarSource: false });
  await entry.whenIdle();
  await waitUntil(() => entry.logins.length > 0, 'expected one official login');
  await entry.returnToWorkbench({ closeLogin: true });
  await entry.returnToWorkbench();
  assert.match(entry.byId('notice').textContent, /「飞书认证」/);
  assert.deepEqual(entry.logins, [foregroundLogin]);
  assert.deepEqual(entry.permissionRequests, []);
  assert.equal(entry.byId('connect').hidden, false);
  await entry.byId('connect').click();
  assert.deepEqual(entry.logins, [foregroundLogin, foregroundLogin]);
  assert.equal(entry.activeTabId, 4);
  await entry.navigateLogin(loginLanding, { signedIn: true, id: 4 });
  await waitUntil(() => !entry.byId('workbench').hidden, 'expected reconnect to return to the workbench');
  assert.deepEqual(entry.focusChanges, [{ tabId: 1, active: true }]);
  assert.deepEqual(entry.injections.at(-1), { operation: 'readWeTimePage', sourceTab: 4, frontTab: 1 });
});

test('batch keeps the workbench frontmost and advances after each receipt before one official refresh', async t => {
  const batch = await workbench(t, { sourceWindowId: 2 });
  await batch.selectBatch('annual');
  await batch.submitBatch();

  assert.deepEqual(batch.requests.map(({ row: { date, start, end }, kind }) => ({ date, start, end, kind })), [newer, older].map(date => ({
    date, start: date + ' 09:00', end: date + ' 10:00', kind: 'annual',
  })));
  assert.deepEqual(batch.steps, ['read', 'read', 'submit ' + newer, 'submit ' + older, 'read']);
  assert.ok(batch.requests.every(request => request.requireReceipt));
  assert.equal(batch.readOptions.at(-1)?.refreshForms, true);
  assert.deepEqual(batch.read.at(-1), ['submitted-1', 'submitted-2']);
  assert.equal(batch.byId('action-dialog').open, false);
  assert.deepEqual(batch.focusChanges, []);
  assert.deepEqual(batch.logins, []);
  assert.ok(batch.injections.every(({ sourceTab, frontTab }) => sourceTab === 2 && frontTab === 1));
});

test('batch uses the attendance API for initial, preflight and final reads without opening pages', async t => {
  const batch = await workbench(t, { attendanceApi: true, leaveApi: 'accepted', recomputeExceptionsAfterSubmit: true });
  const snapshotCalls = ['exception-details', 'exception-periods', 'form-heads', 'form-types'];
  await batch.whenIdle();
  assert.deepEqual(batch.attendanceApiCalls.map(({ op }) => op).sort(), snapshotCalls);
  const preflightStart = batch.steps.length;
  await batch.selectBatch('transfer');
  await batch.submitBatch();

  const first = batch.steps.indexOf('api ' + newer);
  assert.deepEqual(batch.steps.slice(preflightStart, first).sort(), snapshotCalls);
  assert.deepEqual(batch.steps.slice(first, first + 2), ['api ' + newer, 'api ' + older]);
  assert.deepEqual(batch.steps.slice(first + 2).sort(), snapshotCalls);
  assert.deepEqual(batch.apiRequests.map(({ row }) => row.date), [newer, older]);
  assert.deepEqual(batch.injections.map(({ operation }) => operation), ['leaveApiRequest', 'leaveApiRequest']);
  assert.deepEqual(batch.focusChanges, []);
  assert.deepEqual(batch.logins, []);
  assert.match(batch.byId('result-count').textContent, /0 条异常明细/);
  assert.match(batch.byId('leave-queue-status').textContent, /已提交 2/);
});

test('the attendance API opens relevant punch detail for display and keeps canceled status', async t => {
  const [relevantDate, otherDate] = missedPunchDates;
  const entry = await workbench(t, {
    attendanceApi: true, exceptionRows: missedPunchRows.filter(row => row.date === relevantDate),
    attendancePeriod: decemberPeriod,
    initialPunchForms: [{ id: 'canceled', date: relevantDate, time: '09:00', status: 'CANCEL', reason: '其他' },
      { id: 'outside', date: otherDate, time: '18:00', status: 'ACTIVE' }],
  });
  await entry.whenIdle();

  assert.deepEqual(entry.attendanceApiCalls.filter(({ op }) => op === 'punch-detail').map(({ processId }) => processId), ['canceled']);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.status').map(node => node.textContent), ['已撤销']);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.form-time').map(node => node.textContent), ['补卡时间 09:00']);
  assert.deepEqual(entry.injections, []);
  assert.deepEqual(entry.focusChanges, []);
});

for (const [kind, end, description] of [
  ['transfer', '09:30', '因交通拥堵'],
  ['annual', '10:00', '因为个人原因请假'],
]) {
  test(`batch submits ${kind} leave through the API one at a time before a single final refresh`, async t => {
    const batch = await workbench(t, { leaveApi: 'accepted', holdFirstSubmission: true, sourceWindowId: 2 });
    await batch.selectBatch(kind);
    const completion = batch.submitBatch();
    try {
      await waitUntil(() => batch.apiRequests.length > 0, 'first leave should reach the API');
      assert.deepEqual(batch.apiRequests.map(({ row }) => row.date), [newer]);
      assert.deepEqual(batch.steps, ['read', 'read', 'api ' + newer]);
    } finally {
      batch.releaseFirstSubmission();
      await completion;
    }

    assert.deepEqual(batch.apiRequests.map(({ row, kind: requestedKind, description: detail }) => ({
      ...row, kind: requestedKind, description: detail,
    })), [newer, older].map(date => ({ date, start: date + ' 09:00', end: date + ' ' + end, kind, description })));
    assert.notEqual(batch.apiRequests[0].progressToken, batch.apiRequests[1].progressToken);
    assert.deepEqual(batch.steps, ['read', 'read', 'api ' + newer, 'api ' + older, 'read']);
    assert.equal(batch.readOptions.at(-1)?.refreshForms, true);
    assert.deepEqual(batch.read.at(-1), ['api-submitted-1', 'api-submitted-2']);
    assert.deepEqual(batch.requests, []);
    assert.deepEqual(batch.focusChanges, []);
    assert.match(batch.byId('leave-queue-status').textContent, /已提交 2/);
  });
}

for (const outcome of ['ambiguous', 'disconnected']) {
  test(`batch pauses when the API result is ${outcome} without opening a form or replaying the write`, async t => {
    const batch = await workbench(t, { leaveApi: outcome });
    await batch.selectBatch();
    await batch.submitBatch();

    assert.deepEqual(batch.apiRequests.map(({ row }) => row.date), [newer]);
    assert.deepEqual(batch.requests, []);
    assert.deepEqual(batch.steps, ['read', 'read', 'api ' + newer, 'read']);
    assert.match(batch.byId('leave-queue-status').textContent, /待核实 1.*未处理 1/);
    await batch.runRecheck();
    assert.equal(batch.apiRequests.length, 1);
    assert.deepEqual(batch.requests, []);
  });
}

test('a definitive API rejection leaves the current and remaining requests unsubmitted', async t => {
  const batch = await workbench(t, { leaveApi: 'rejected' });
  await batch.selectBatch();
  await batch.submitBatch();

  assert.deepEqual(batch.apiRequests.map(({ row }) => row.date), [newer]);
  assert.deepEqual(batch.requests, []);
  assert.match(batch.byId('leave-queue-status').textContent, /未提交 1.*未处理 1/);
  assert.match(leaveNotes(batch), /未提交。.*模拟额度不足/);
  assert.doesNotMatch(leaveNotes(batch), /待核实/);
  assert.equal(batch.pendingRechecks, 0);
});

test('batch falls back to the official form only when the API is unavailable before writing', async t => {
  const batch = await workbench(t, { leaveApi: 'unavailable' });
  await batch.selectBatch();
  await batch.submitBatch();

  assert.deepEqual(batch.apiRequests.map(({ row }) => row.date), [newer, older]);
  assert.deepEqual(batch.requests.map(({ row }) => row.date), [newer, older]);
  assert.deepEqual(batch.injections.map(({ operation }) => operation), [
    'readWeTimePage', 'readWeTimePage', 'leaveApiRequest', 'stageApplication',
    'leaveApiRequest', 'stageApplication', 'readWeTimePage',
  ]);
  assert.equal(batch.readOptions.at(-1)?.refreshForms, true);
  assert.match(batch.byId('leave-queue-status').textContent, /已提交 2/);
});

test('a confirmed leave batch continues when Edge reports lost window focus while the workbench stays visible', async t => {
  const batch = await workbench(t, { holdLeavePreflight: true });
  await batch.selectBatch();
  const submission = batch.submitBatch();
  try {
    await waitUntil(() => batch.readOptions.length === 2, 'preflight should start');
    batch.setWorkbenchDisplay({ visibility: 'visible', unfocused: true });
  } finally {
    batch.releaseLeavePreflight();
    await submission;
  }
  assert.deepEqual(batch.requests.map(request => request.row.date), [newer, older]);
  assert.match(batch.byId('leave-queue-status').textContent, /处理完成.*已提交 2/);
  assert.deepEqual(batch.focusChanges, []);
});

test('a confirmed leave batch sends nothing when the workbench is actually hidden before submission', async t => {
  const batch = await workbench(t, { holdLeavePreflight: true });
  await batch.selectBatch();
  const submission = batch.submitBatch();
  try {
    await waitUntil(() => batch.readOptions.length === 2, 'preflight should start');
    batch.setWorkbenchDisplay({ visibility: 'hidden', unfocused: false });
  } finally {
    batch.releaseLeavePreflight();
    await submission;
  }
  assert.deepEqual(batch.requests, []);
  assert.match(batch.byId('leave-queue-status').textContent, /未提交 1.*未处理 1/);
  assert.match(leaveNotes(batch), /工作台.*不可见/);
  assert.equal(batch.pendingRechecks, 0);
  assert.deepEqual(batch.focusChanges, []);
});

function leaveStages(entry) {
  return entry.byId('leave-queue-entries')?.querySelectorAll('.leave-progress-entry').map(card =>
    card.querySelectorAll('.approval-steps')[0].children.map(step => [step.textContent, step.dataset.state]));
}

function leaveNotes(entry) {
  return entry.byId('leave-queue-entries').querySelectorAll('.leave-progress-note')
    .map(note => note.textContent).join('\n');
}

test('single leave starts at waiting, follows verified submit progress, and resets when opened again', async t => {
  const entry = await workbench(t, { holdLeavePreflight: true, holdFirstSubmission: true });
  await entry.whenIdle();
  const leaveButton = () => entry.byId('rows').querySelectorAll('.record-action').find(action =>
    action.textContent === '请假' && !action.disabled);
  await leaveButton().click();
  const submission = entry.byId('action-form').dispatch('submit');
  const labels = ['待处理', '核对信息', '提交单据', '提交完成'];
  const expected = (...states) => [labels.map((label, i) => [label, states[i]])];
  try {
    await setImmediate();
    assert.deepEqual(leaveStages(entry), expected('current', 'upcoming', 'upcoming', 'upcoming'));
    entry.releaseLeavePreflight();
    await waitUntil(() => entry.requests.length === 1, 'the verified preflight should enter the official form');
    assert.deepEqual(leaveStages(entry), expected('complete', 'current', 'upcoming', 'upcoming'));
    const event = { type: 'we-time-leave-progress', token: entry.requests[0].progressToken, phase: 'submit' };
    await entry.sendAttendanceProgress(event, { tab: { id: 99 } });
    assert.deepEqual(leaveStages(entry), expected('complete', 'current', 'upcoming', 'upcoming'));
    await entry.sendAttendanceProgress(event);
    assert.deepEqual(leaveStages(entry), expected('complete', 'complete', 'current', 'upcoming'));
  } finally {
    entry.releaseLeavePreflight();
    entry.releaseFirstSubmission();
    await submission;
  }
  assert.deepEqual(leaveStages(entry), expected('complete', 'complete', 'complete', 'complete'));
  assert.equal(entry.requests[0].requireReceipt, true);

  await leaveButton().click();
  assert.equal(entry.byId('leave-queue').hidden, true);
  await entry.byId('action-form').dispatch('submit');
  assert.equal(leaveStages(entry).length, 1);
  assert.notEqual(entry.requests[0].progressToken, entry.requests[1].progressToken);
});

test('batch leave completes the current entry before starting review of the next entry', async t => {
  const entry = await workbench(t, { holdFirstSubmission: true });
  await entry.selectBatch();
  const submission = entry.submitBatch();
  try {
    await waitUntil(() => entry.requests.length === 1, 'the first form should be prepared');
    const state = leaveStages(entry);
    assert.deepEqual(state.map(steps => steps.map(step => step[1])),
      [['complete', 'current', 'upcoming', 'upcoming'], ['current', 'upcoming', 'upcoming', 'upcoming']]);
  } finally {
    entry.releaseFirstSubmission();
    await submission;
  }
  assert.equal(entry.requests.length, 2);
  assert.notEqual(entry.requests[0].progressToken, entry.requests[1].progressToken);
  assert.ok(leaveStages(entry).every(steps => steps.every(step => step[1] === 'complete')));
});

test('batch sends one whole-shift leave per paired missed-punch date', async t => {
  const batch = await workbench(t, { exceptionRows: missedPunchRows, attendancePeriod: decemberPeriod });
  await batch.whenIdle();
  assert.equal(batch.byId('rows').querySelectorAll('.leave-select-row').filter(box => !box.disabled).length, 2);
  await batch.byId('leave-select-all').click();
  assert.equal(batch.byId('rows').querySelectorAll('.leave-select-row').filter(box => box.checked).length, 2);
  await batch.submitBatch();

  assert.deepEqual(batch.requests.map(({ row: { date, start, end } }) => ({ date, start, end })), missedPunchDates.map(date => ({
    date, start: `${date} 09:00`, end: `${date} 18:00`,
  })));
  assert.deepEqual(batch.formReads, []);
  assert.deepEqual(batch.read.at(-1), ['submitted-1', 'submitted-2']);
  assert.deepEqual(batch.focusChanges, []);
});

test('batch advances on both receipts and reconciles delayed official forms together', async t => {
  const batch = await workbench(t, { delayAfterSubmit: 1, postWriteFullReadFails: true });
  await batch.selectBatch();
  await batch.submitBatch();

  assert.deepEqual(batch.requests.map(({ row }) => row.date), [newer, older]);
  assert.deepEqual(batch.formReads, []);
  assert.deepEqual(batch.rowsAtSubmit, [[], []]);
  assert.match(batch.byId('leave-queue-status').textContent, /已受理 2/);
  assert.equal(batch.byId('leave-batch-start').disabled, true);
  assert.equal(batch.pendingRechecks, 1);

  await batch.runRecheck();

  assert.deepEqual(batch.formReads, [['submitted-1', 'submitted-2']]);
  assert.deepEqual(batch.byId('rows').querySelectorAll('.status').map(node => node.textContent), ['审核中', '审核中']);
  assert.match(batch.byId('leave-queue-status').textContent, /已提交 2/);
  assert.equal(batch.pendingRechecks, 0);
  assert.deepEqual(batch.focusChanges, []);
});

test('a completed batch reloads the final official exception list without a manual refresh', async t => {
  const batch = await workbench(t, { recomputeExceptionsAfterSubmit: true });
  await batch.selectBatch();
  await batch.submitBatch();

  assert.equal(batch.requests.length, 2);
  assert.equal(batch.readOptions.at(-1)?.refreshForms, true);
  assert.match(batch.byId('result-count').textContent, /0 条异常明细/);
  assert.equal(batch.byId('empty').hidden, false);
  assert.match(batch.byId('leave-queue-status').textContent, /已提交 2/);
});

test('a receipted batch renders refreshed exceptions and known leave even when later form pages stall', async t => {
  const olderLeave = { ...existingLeave, start: older + ' 09:00', end: older + ' 09:30' };
  const entry = await workbench(t, {
    initialForms: [...olderForms, olderLeave], recomputeExceptionsAfterSubmit: true, postWriteFormsPageLimit: 10,
  });
  await entry.whenIdle();
  await entry.byId('rows').querySelectorAll('.leave-select-row')[0].click();
  await entry.submitBatch();
  assert.equal(entry.requests.length, 1);
  assert.deepEqual(entry.byId('rows').querySelectorAll('.date').map(node => node.textContent), [older]);
  assert.equal(entry.byId('rows').querySelectorAll('.status')[0].textContent, '审核中');
  assert.match(entry.byId('leave-queue-status').textContent, /已提交 0.*已受理 1/);
  assert.equal(entry.pendingRechecks, 1);
  assert.deepEqual(entry.focusChanges, []);
});

test('batch uses a duration-specific default for each request when the shared description is blank', async t => {
  const batch = await workbench(t, { exceptionRows: [exceptions[0], { ...exceptions[1], actual: '10:01' }] });
  await batch.selectBatch();
  batch.byId('batch-leave-description').value = '   ';
  await batch.submitBatch();
  assert.deepEqual(batch.requests.map(({ description }) => description), ['因交通拥堵', '家里有事需要人为处理']);
});

test('batch prefers a single manual description for every selected request', async t => {
  const batch = await workbench(t);
  await batch.selectBatch();
  batch.byId('batch-leave-description').value = '  个人预约  ';
  await batch.submitBatch();
  assert.deepEqual(batch.requests.map(({ description }) => description), ['个人预约', '个人预约']);
});

test('batch skips a new overlap with the rounded leave interval and submits the other record', async t => {
  const batch = await workbench(t, { conflict: true });
  await batch.selectBatch();
  await batch.submitBatch();

  assert.deepEqual(batch.requests.map(({ row: { date, start, end }, kind }) => ({ date, start, end, kind })), [
    { date: older, start: older + ' 09:00', end: older + ' 09:30', kind: 'transfer' },
  ]);
  assert.deepEqual(batch.read.at(-1), ['existing-form', 'submitted-1']);
});

test('batch pauses before the next record if an attempted write has no positive receipt', async t => {
  const batch = await workbench(t, { unverified: true, loseSubmissionResponse: true });
  await batch.selectBatch();
  await batch.submitBatch();

  assert.equal(batch.requests.length, 1);
  assert.equal(batch.requests[0].row.date, newer);
  assert.equal(batch.steps.at(-1), 'read');
});

test('batch skips an overlap with a receipted request before that form is visible in WE-Time', async t => {
  const batch = await workbench(t, { delayAfterSubmit: 1, exceptionRows: [
    { ...exceptions[0], expected: '09:00', actual: '09:05' },
    { ...exceptions[1], date: newer, expected: '09:20', actual: '09:25' },
  ] });
  await batch.selectBatch();
  await batch.submitBatch();
  assert.equal(batch.requests.length, 1);
  assert.match(batch.byId('leave-queue-status').textContent, /已跳过 1/);
  assert.match(leaveNotes(batch), /与本批已受理的请假时段重叠/);
  assert.deepEqual(batch.formReads, []);
});

test('batch leaves both records untouched when another workbench holds the batch lock', async t => {
  const batch = await workbench(t, { lockAvailable: false });
  await batch.selectBatch();
  await batch.submitBatch();

  assert.deepEqual(batch.steps, ['read']);
  assert.deepEqual(batch.requests, []);
});

test('a closed background tab pauses the batch while the workbench stays in front', async t => {
  const batch = await workbench(t);
  await batch.selectBatch();
  batch.closeSource();
  await batch.submitBatch();

  assert.deepEqual(batch.steps, ['read']);
  assert.deepEqual(batch.requests, []);
  assert.deepEqual(batch.focusChanges, []);
  assert.deepEqual(batch.logins, []);
  assert.match(batch.byId('leave-queue-status').textContent, /已暂停/);
});

test('an expired session pauses after the first submission attempt without switching tabs or reopening login', async t => {
  const batch = await workbench(t, { sessionExpiresAfterSubmit: true });
  await batch.selectBatch();
  await batch.submitBatch();

  assert.equal(batch.requests.length, 1);
  assert.deepEqual(batch.steps, ['read', 'read', 'submit ' + newer, 'read']);
  assert.deepEqual(batch.focusChanges, []);
  assert.deepEqual(batch.logins, []);
  assert.match(batch.byId('leave-queue-status').textContent, /已暂停/);
  assert.match(batch.byId('leave-queue-detail').textContent, /登录失效/);
  assert.equal(batch.byId('connect').hidden, false);
  assert.equal(batch.byId('connect').dataset.layout, 'inline');
});

test('manual refresh dismisses the queue and reconciles the active form alongside an older cancelled form', async t => {
  const cancelled = { ...existingLeave, id: 'old-cancelled', status: 'CANCEL' };
  const batch = await workbench(t, { unverified: true, loseSubmissionResponse: true, initialForms: [cancelled], exceptionRows: [exceptions[0]] });
  await batch.whenIdle();
  await batch.byId('rows').querySelectorAll('.leave-select-row')[0].click();
  await batch.submitBatch();
  assert.match(batch.byId('leave-queue-status').textContent, /待核实 1.*未处理 0/);

  batch.addOfficialForm(existingLeave);
  await batch.byId('refresh').click();

  assert.deepEqual(batch.byId('rows').querySelectorAll('.status').map(node => node.textContent).sort(), ['审核中', '已撤销'].sort());
  assert.equal(batch.byId('leave-queue').hidden, true);
  assert.deepEqual(leaveStages(batch), []);
  assert.equal(batch.requests.length, 1);
  assert.equal(batch.pendingRechecks, 0);
});

test('manual refresh hides unresolved progress without unlocking or interrupting verification', async t => {
  const batch = await workbench(t, { unverified: true, loseSubmissionResponse: true });
  await batch.selectBatch();
  await batch.submitBatch();
  assert.equal(batch.byId('leave-queue').hidden, false);

  await batch.byId('refresh').click();
  assert.equal(batch.byId('leave-queue').hidden, true);
  assert.deepEqual(leaveStages(batch), []);
  assert.ok(batch.byId('rows').querySelectorAll('.leave-select-row').every(box => box.disabled));
  assert.equal(batch.pendingRechecks, 1);

  batch.addOfficialForm(existingLeave);
  await batch.runRecheck();
  assert.equal(batch.byId('leave-queue').hidden, true);
  assert.deepEqual(leaveStages(batch), []);
  assert.deepEqual(batch.byId('rows').querySelectorAll('.status').map(node => node.textContent), ['审核中']);
  assert.equal(batch.requests.length, 1);
  assert.equal(batch.pendingRechecks, 0);
});

test('a paused batch checks again in the background and updates both views without resubmitting', async t => {
  const batch = await workbench(t, { unverified: true, loseSubmissionResponse: true });
  await batch.selectBatch();
  await batch.submitBatch();
  assert.match(batch.byId('leave-queue-status').textContent, /待核实 1.*未处理 1/);

  batch.addOfficialForm({ ...existingLeave, id: 'rejected-history', status: 'REJECT' });
  await batch.runRecheck();
  assert.match(batch.byId('leave-queue-status').textContent, /待核实 1.*未处理 1/);

  batch.addOfficialForm({ ...existingLeave, status: 'COMPLETED' });
  await batch.runRecheck();

  assert.match(batch.byId('leave-queue-status').textContent, /已核实提交结果.*已提交 1.*未处理 1/);
  assert.doesNotMatch(batch.byId('leave-queue-status').textContent, /待核实/);
  assert.match(leaveNotes(batch), /已提交 · 已通过/);
  assert.ok(batch.byId('rows').querySelectorAll('.status').some(node => node.textContent === '已通过'));
  assert.equal(batch.requests.length, 1);
  assert.equal(batch.pendingRechecks, 0);
  assert.deepEqual(batch.focusChanges, []);
});

test('multiple official matches clear the unresolved message without confirming a specific submission', async t => {
  const batch = await workbench(t, { unverified: true, loseSubmissionResponse: true, exceptionRows: [exceptions[0]] });
  await batch.whenIdle();
  await batch.byId('rows').querySelectorAll('.leave-select-row')[0].click();
  await batch.submitBatch();

  batch.addOfficialForm(existingLeave);
  batch.addOfficialForm({ ...existingLeave, id: 'another-existing' });
  await batch.runRecheck();

  assert.match(batch.byId('leave-queue-status').textContent, /已查到对应请假单.*已提交 0.*已有单据 1/);
  assert.doesNotMatch(batch.byId('leave-queue-status').textContent, /待核实/);
  assert.match(leaveNotes(batch), /该时段已有 2 张有效请假单/);
  assert.equal(batch.requests.length, 1);
  assert.equal(batch.pendingRechecks, 0);
});

test('stop verifies an in-flight submission and leaves the next selected record untouched', async t => {
  const batch = await workbench(t, { holdFirstSubmission: true });
  await batch.selectBatch();
  const running = batch.submitBatch();
  try {
    await waitUntil(() => batch.requests.length === 1, 'first submission should be in flight');
    await batch.byId('leave-queue-stop').click();
  } finally {
    batch.releaseFirstSubmission();
    await running;
  }

  assert.deepEqual(batch.requests.map(({ row }) => row.date), [newer]);
  assert.deepEqual(batch.read.at(-1), ['submitted-1']);
  assert.match(batch.byId('leave-queue-status').textContent, /已停止后续提交.*已提交 1.*未处理 1/);
});

for (const savedTheme of ['bridge', 'lunar', 'minimal']) {
  test('automatic transfers preview all qualifying days independently of checkboxes and cancel safely in ' + savedTheme, async t => {
    const entry = await workbench(t, {
      savedTheme, browserNodeLists: true, leaveApi: 'accepted',
      exceptionRows: [
        exceptions[0], { ...exceptions[0], id: 'duplicate', type: '迟到(分钟)' },
        { ...exceptions[1], actual: '10:00' },
        { ...exceptions[0], id: 'second-slot', expected: '14:00', actual: '14:22' },
        { ...exceptions[0], id: 'over', date: '2026-11-24', actual: '10:01' },
        { ...exceptions[0], id: 'early', date: '2026-11-23', type: '早退', actual: '08:50' },
      ],
    });
    await entry.whenIdle();
    const { byId } = entry;
    const kind = byId('leave-batch-kind');
    kind.value = 'annual';
    await kind.dispatch('change');
    assert.equal(byId('leave-batch-start').disabled, true);
    assert.equal(byId('leave-auto-start').disabled, false);
    await byId('leave-auto-start').click();
    assert.equal(byId('calendar-batch-dialog').open, true);
    const summary = byId('calendar-batch-summary').textContent;
    assert.match(summary, /2 天异常，共请调休假 2 小时。是否提交？/);
    assert.match(summary, /3 笔/);
    assert.match(summary, /A02/);
    const dates = byId('transfer-review').querySelectorAll('strong').map(n => n.textContent).join(' ');
    assert.match(dates, /2026-11-26 09:00.*09:30/);
    assert.doesNotMatch(dates, /2026-11-2[34]/);
    assert.deepEqual(entry.steps, ['read']);
    await byId('calendar-batch-cancel').click();
    assert.equal(byId('calendar-batch-dialog').open, false);
    assert.equal(kind.value, 'annual');
    assert.deepEqual(entry.apiRequests, []);
    assert.deepEqual(entry.requests, []);
    assert.deepEqual(entry.steps, ['read']);
  });
}

test('one-click transfer previews and submits only lateness within the selected limit', async t => {
  const entry = await workbench(t, { leaveApi: 'accepted', exceptionRows: [
    { ...exceptions[0], actual: '09:31' },
    { ...exceptions[1], actual: '10:00' },
    { ...exceptions[0], id: 'exact-limit', date: '2026-11-24', actual: '11:00' },
    { ...exceptions[0], id: 'over-limit', date: '2026-11-23', actual: '11:01' },
    { ...exceptions[0], id: 'early', date: '2026-11-22', type: '早退', expected: '18:00', actual: '17:00' },
  ] });
  await entry.whenIdle();
  const { byId } = entry;
  const limit = byId('leave-auto-limit');
  const summary = byId('calendar-batch-summary');
  const openPreview = () => byId('leave-auto-start').click();
  const cancelPreview = () => byId('calendar-batch-cancel').click();
  assert.equal(limit.value, '60');
  assert.deepEqual(limit.querySelectorAll('option').map(option => Number(option.value)),
    [30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 360, 390, 420, 450, 480]);

  await openPreview();
  assert.equal(byId('calendar-batch-title').textContent, '一键调休');
  assert.match(summary.textContent, /2 天异常，共请调休假 2 小时/);
  assert.match(summary.textContent, /迟到不超过 1 小时/);
  await cancelPreview();

  limit.value = '30';
  await openPreview();
  assert.match(byId('notice').textContent, /上限 0\.5 小时/);
  assert.equal(byId('calendar-batch-dialog').open, false);

  limit.value = '120';
  await limit.dispatch('change');
  assert.equal(byId('notice').hidden, true);
  await openPreview();
  assert.match(summary.textContent, /3 天异常，共请调休假 4 小时/);
  assert.match(summary.textContent, /迟到不超过 2 小时/);
  assert.doesNotMatch(summary.textContent, /2026-11-2[23]/);
  assert.deepEqual(entry.apiRequests, []);
  assert.equal(byId('calendar-batch-confirm').disabled, true);
  const manual = byId('transfer-review').querySelectorAll('input')[2];
  assert.equal(manual.value, '');
  manual.value = '临时有事';
  await manual.dispatch('input');
  assert.equal(byId('calendar-batch-confirm').disabled, false);
  await byId('calendar-batch-confirm').click();
  assert.equal(entry.apiRequests[2].description, '临时有事');
  assert.deepEqual(entry.apiRequests.map(({ row, kind }) => [row.date, kind]), [
    [newer, 'transfer'], [older, 'transfer'], ['2026-11-24', 'transfer'],
  ]);
});

test('automatic transfers confirm once, submit A02 sequentially and refresh once for the whole batch', async t => {
  const entry = await workbench(t, {
    savedTheme: 'minimal', leaveApi: 'accepted', holdFirstSubmission: true,
    exceptionRows: [exceptions[0], { ...exceptions[1], type: '迟到旷工(分钟)', actual: '09:53' }],
  });
  await entry.whenIdle();
  const { byId } = entry;
  byId('leave-batch-kind').value = 'annual';
  byId('batch-leave-description').value = '  申请调休  ';
  await byId('leave-auto-start').click();
  assert.match(byId('calendar-batch-summary').textContent, /2 天异常，共请调休假 1\.5 小时/);
  assert.deepEqual(byId('transfer-review').querySelectorAll('input').map(n => n.value),
    ['交通拥堵', '个人原因请假1小时']);
  assert.equal(entry.apiRequests.length, 0);
  const submission = byId('calendar-batch-confirm').click();
  try {
    await waitUntil(() => entry.apiRequests.length === 1, 'first A02 request');
    assert.equal(byId('leave-auto-start').disabled, true);
    assert.equal(byId('calendar-batch-dialog').open, false);
    await byId('calendar-batch-confirm').click();
  } finally {
    entry.releaseFirstSubmission();
    await submission;
  }
  assert.deepEqual(entry.apiRequests.map(({ kind, row, description }) => [kind, row.end, description]), [
    ['transfer', newer + ' 09:30', '交通拥堵'], ['transfer', older + ' 10:00', '个人原因请假1小时'],
  ]);
  assert.deepEqual(entry.steps, ['read', 'read', 'api ' + newer, 'api ' + older, 'read']);
  assert.equal(entry.readOptions[1].refreshForms, true);
  assert.equal(entry.readOptions[1].includePunches, true);
  assert.equal(entry.readOptions.at(-1).refreshForms, true);
});

test('automatic transfers recheck leave and arrival punches without adding unreviewed requests', async t => {
  const entry = await workbench(t, { savedTheme: 'bridge', leaveApi: 'accepted',
    initialForms: [{ ...existingLeave, id: 'cancelled', status: 'CANCEL' }],
    initialPunchForms: [{ id: 'out', date: older, time: '18:00', status: 'ACTIVE' }],
  });
  await entry.whenIdle();
  const { byId } = entry;
  await byId('leave-auto-start').click();
  assert.match(byId('calendar-batch-summary').textContent, /2 天异常/);
  entry.addOfficialForm(existingLeave);
  entry.addOfficialPunchForm({ id: 'correction', date: older, time: '09:00', status: 'ACTIVE' });
  await byId('calendar-batch-confirm').click();
  assert.deepEqual(entry.apiRequests, []);
  assert.deepEqual(entry.requests, []);
  assert.match(byId('leave-queue-status').textContent, /已跳过 2/);
  await byId('leave-auto-start').click();
  assert.equal(byId('calendar-batch-dialog').open, false);
  assert.deepEqual(entry.steps, ['read', 'read']);
});

test('automatic transfers use the official read APIs and only submit the reviewed, still eligible subset', async t => {
  const entry = await workbench(t, { savedTheme: 'bridge', attendanceApi: true, leaveApi: 'accepted',
    exceptionRows: [...exceptions, { ...exceptions[0], date: '2026-11-24', actual: '10:01' }],
    initialPunchForms: [{ id: 'punch1', date: older, time: '09:00', status: 'CANCEL' }],
  });
  await entry.whenIdle();
  const { byId } = entry;
  await byId('leave-auto-start').click();
  assert.match(byId('calendar-batch-summary').textContent, /2 天异常，共请调休假 1 小时/);
  assert.equal(byId('transfer-review').querySelectorAll('input')[0].value, '交通拥堵');
  entry.addOfficialForm(existingLeave);
  await byId('calendar-batch-confirm').click();
  assert.deepEqual(entry.apiRequests.map(({ row, kind, description }) => [row.date, kind, description]),
    [[older, 'transfer', '交通拥堵']]);
  assert.equal(entry.attendanceApiCalls.filter(request => request.op === 'exception-details').length, 3);
  assert.match(byId('leave-queue-status').textContent, /已提交 1 · 已跳过 1/);
});

test('automatic transfers discard stale reviews and keep manual calendar selection and labels intact', async t => {
  const entry = await workbench(t, { savedTheme: 'minimal', leaveApi: 'accepted' });
  await entry.whenIdle();
  const { byId } = entry;
  await byId('calendar-leave-select-all').click();
  await byId('leave-auto-start').click();
  byId('batch-leave-description').value = '新的说明';
  window.localStorage.setItem('aeoms-transfer-reasons-v1', '[]');
  await byId('calendar-batch-confirm').click();
  assert.match(byId('notice').textContent, /已变化/);
  assert.deepEqual(entry.steps, ['read']);
  await byId('leave-auto-start').click();
  byId('calendar-batch-dialog').close();
  await byId('calendar-batch-dialog').dispatch('close');
  await byId('calendar-batch-confirm').click();
  assert.deepEqual(entry.steps, ['read']);
  assert.equal(byId('calendar-leave-select-all').checked, true);
  await byId('leave-batch-start').click();
  assert.equal(byId('calendar-batch-title').textContent, '核对批量请假');
  assert.equal(byId('calendar-batch-confirm').textContent, '确认批量提交');
  assert.doesNotMatch(byId('calendar-batch-summary').textContent, /迟到不超过/);
  await byId('calendar-batch-cancel').click();
  assert.deepEqual(entry.steps, ['read']);
});

test('automatic transfers check the corresponding arrival, not an unrelated shift on the same date', async t => {
  const entry = await workbench(t, { leaveApi: 'accepted',
    exceptionRows: [
      { ...exceptions[0], expected: '08:30', actual: '08:48' },
      { ...exceptions[1], expected: '14:00', actual: '14:15' },
    ],
    initialPunchForms: [
      { id: 'first', date: newer, time: '08:30', direction: 'arrival', status: 'COMPLETED' },
      { id: 'second', date: older, time: '09:00', direction: 'arrival', status: 'ACTIVE' },
    ],
  });
  await entry.whenIdle();
  await entry.byId('leave-auto-start').click();
  assert.match(entry.byId('calendar-batch-summary').textContent, /1 天异常，共请调休假 0\.5 小时/);
  await entry.byId('calendar-batch-confirm').click();
  assert.deepEqual(entry.apiRequests.map(({ row }) => row.start), [older + ' 14:00']);
});

test('automatic transfers protect recent corrections and skip dates with incomplete punch data at preflight', async t => {
  const entry = await workbench(t, { leaveApi: 'accepted',
    punchWriteHolds: { ['2 ' + newer + ' 09:00']: Date.now() + 60_000 },
  });
  await entry.whenIdle();
  await entry.byId('leave-auto-start').click();
  assert.match(entry.byId('calendar-batch-summary').textContent, /1 天异常，共请调休假 0\.5 小时/);
  entry.addOfficialPunchForm({ id: 'new-punch', date: older, time: '09:00', status: 'ACTIVE' });
  entry.hidePunchesOnPartialRead();
  await entry.byId('calendar-batch-confirm').click();
  assert.deepEqual(entry.apiRequests, []);
  assert.deepEqual(entry.requests, []);
  assert.match(entry.byId('leave-queue-status').textContent, /已跳过 1/);
  await entry.byId('leave-auto-start').click();
  assert.equal(entry.byId('calendar-batch-dialog').open, false);
  assert.match(entry.byId('notice').textContent, /补卡记录未读齐/);
});

test('automatic transfers never include early departures even if selected in the manual batch', async t => {
  const entry = await workbench(t, {
    savedTheme: 'bridge', leaveApi: 'accepted', attendanceApi: true,
    exceptionRows: [exceptions[0], { ...exceptions[1], type: '早退(次)', expected: '18:00', actual: '17:50' }],
  });
  await entry.selectBatch('annual');
  const { byId } = entry;
  await byId('leave-auto-start').click();
  assert.match(byId('calendar-batch-summary').textContent, /1 天异常，共请调休假 0\.5 小时/);
  assert.doesNotMatch(byId('calendar-batch-summary').textContent, /17:50|18:00|2026-11-25/);
  await byId('calendar-batch-confirm').click();
  assert.deepEqual(entry.apiRequests.map(({ kind, row }) => [kind, row.date]), [['transfer', newer]]);
  assert.equal(byId('leave-batch-kind').value, 'annual');
  assert.equal(byId('leave-batch-count').textContent, '已选 1 条异常');
});

test('one-click transfer describes the selected limit and requires a fresh preview if the limit changes', async t => {
  const entry = await workbench(t, {
    savedTheme: 'minimal', leaveApi: 'accepted',
    exceptionRows: [{ ...exceptions[0], actual: '17:00' }, { ...exceptions[1], actual: '17:01' }],
  });
  await entry.whenIdle();
  const { byId } = entry;
  const limit = byId('leave-auto-limit');
  const preview = byId('leave-auto-start');
  assert.equal(limit.attrs['aria-label'], '迟到时长上限');
  assert.equal(limit.disabled, false);
  limit.value = '480';
  await limit.dispatch('change');
  assert.match(preview.title, /迟到不超过 8 小时/);
  await preview.click();
  const summary = byId('calendar-batch-summary').textContent;
  assert.match(summary, /1 天异常，共请调休假 8 小时/);
  assert.match(summary, /WE-Time 试算/);
  assert.doesNotMatch(summary, /17:01/);
  const field = byId('transfer-review').querySelectorAll('input')[0];
  field.value = '调休';
  await field.dispatch('input');
  limit.value = '120';
  await limit.dispatch('change');
  await byId('calendar-batch-confirm').click();
  assert.equal(byId('calendar-batch-dialog').open, false);
  assert.match(byId('notice').textContent, /已变化/);
  assert.deepEqual(entry.steps, ['read']);
  assert.deepEqual(entry.apiRequests, []);
});

test('estimate dialog reads on demand, can close and refreshes without submitting', async t => {
  const work = await workbench(t, { attendanceApi: true });
  await work.whenIdle();
  const { byId, attendanceApiCalls } = work;
  const sheets = () => attendanceApiCalls.filter(cmd => cmd.op === 'punch-sheet').length;
  assert.equal(sheets(), 0);
  for (let i = 1; i <= 2; i++) {
    await byId('estimate-transfer').click();
    await work.whenIdle();
    assert.equal(byId('estimate-dialog').open, true);
    assert.equal(byId('estimate-values').hidden, false, byId('estimate-status').textContent);
    assert.equal(byId('estimate-available').textContent, '0 小时');
    assert.equal(sheets(), i * 3);
    await byId('estimate-close').click();
    assert.equal(byId('estimate-dialog').open, false);
  }
  assert.equal(work.apiRequests.length + work.requests.length, 0);
});

test('reason settings sort, trial, undo, save and match each actual delay with the smallest covering limit', async t => {
  const entry = await workbench(t, { leaveApi: 'accepted', exceptionRows: [
    { ...exceptions[0], actual: '09:49' }, { ...exceptions[1], actual: '09:30' },
  ] });
  await entry.whenIdle();
  const { byId } = entry;
  const open = () => byId('transfer-settings').click();
  const rows = () => byId('transfer-rule-list').children;
  const preview = () => byId('transfer-review').querySelectorAll('input');
  await open();
  assert.equal(byId('transfer-trial-hours').textContent, '1 小时');
  assert.equal(byId('transfer-trial-result').textContent, '个人原因请假1小时');
  await rows()[1].children[2].click();
  assert.equal(byId('transfer-trial-result').textContent, '家里有事需要处理');
  await byId('transfer-rule-undo').click();
  assert.equal(rows()[1].dataset.matched, 'true');
  await rows()[1].children[2].click();
  await byId('transfer-rule-save').click();
  await byId('leave-auto-start').click();
  assert.deepEqual(preview().map(f => f.value), ['家里有事需要处理', '交通拥堵']);
  await byId('calendar-batch-cancel').click();
  await open();
  await byId('transfer-rule-add').click();
  const [limit, input] = rows()[1].children;
  assert.equal(limit.value, '60');
  assert.equal(limit.children[0].disabled, true);
  assert.equal(byId('transfer-rule-save').disabled, true);
  input.value = '  新增理由  ';
  await input.dispatch('input');
  assert.equal(byId('transfer-trial-result').textContent, '新增理由');
  await byId('transfer-rule-save').click();
  await open();
  await rows()[1].children[2].click();
  await byId('transfer-rule-cancel').click();
  await byId('leave-auto-start').click();
  assert.deepEqual(preview().map(f => f.value), ['新增理由', '交通拥堵']);
  preview()[1].value = '  ';
  await preview()[1].dispatch('input');
  assert.equal(byId('calendar-batch-confirm').disabled, true);
  assert.deepEqual(entry.apiRequests, []);
  preview()[1].value = '仅本次修改';
  await preview()[1].dispatch('input');
  await byId('calendar-batch-confirm').click();
  assert.deepEqual(entry.apiRequests.map(r => r.description), ['新增理由', '仅本次修改']);
  await open();
  assert.equal(rows()[0].children[1].value, '交通拥堵');
});

test('all defaults can be removed and empty or unreadable rules require manual review', async t => {
  const entry = await workbench(t, { leaveApi: 'accepted' });
  await entry.whenIdle();
  const { byId } = entry;
  await byId('transfer-settings').click();
  for (let i = 0; i < 3; i++) await byId('transfer-rule-list').children[0].children[2].click();
  await byId('transfer-rule-save').click();
  assert.equal(window.localStorage.getItem('aeoms-transfer-reasons-v1'), '[]');
  for (const value of ['[]', '{', '[{"max":30,"text":"a"},{"max":30,"text":"b"}]']) {
    window.localStorage.setItem('aeoms-transfer-reasons-v1', value);
    await byId('leave-auto-start').click();
    assert.equal(byId('calendar-batch-confirm').disabled, true);
    assert.ok(byId('transfer-review').querySelectorAll('input').every(field => !field.value));
    await byId('calendar-batch-cancel').click();
  }
  assert.deepEqual(entry.apiRequests, []);
});

test('a live punch and withdrawn leave coexist without reopening either action in the calendar or list', async t => {
  const date = '2026-12-24';
  const entry = await workbench(t, {
    savedTheme: 'minimal', attendanceApi: true, attendancePeriod: decemberPeriod,
    exceptionRows: [
      { id: 'late', date, type: '迟到旷工(分钟)', expected: '09:00', actual: '11:17' },
      { id: 'early', date, type: '早退(次)', expected: '18:00', actual: '17:45' },
    ],
    initialForms: [{ ...existingLeave, status: 'CANCEL', start: date + ' 09:00', end: date + ' 11:30' }],
    initialPunchForms: [
      { id: 'withdrawn', date, time: '09:00', status: 'CANCEL' },
      { id: 'live', date, time: '09:00', status: 'ACTIVE', reason: '其他', description: '漏打卡补卡' },
      { id: 'gone', date, time: '18:00', status: 'REJECT' },
    ],
  });
  await entry.whenIdle();
  const { byId } = entry;
  const day = byId('calendar-rows').children.flatMap(week => week.children).find(cell => cell.dataset.date === date);
  const [arrival, departure] = day.querySelectorAll('.calendar-slot');
  assert.equal(arrival.querySelectorAll('.calendar-leave-retired').length, 1);
  const [badge] = arrival.querySelectorAll('.calendar-punch');
  assert.match(badge.textContent, /审核中补卡.*09:00/);
  await badge.click();
  assert.equal(byId('leave-history-rows').children.length, 2);
  assert.ok(byId('leave-history-rows').children.some(row => row.children[6].textContent === '流程已结束'));
  await waitUntil(() => byId('leave-history-rows').children.some(row => row.children[6].textContent === '甲、乙'));
  const lookups = entry.attendanceApiCalls.filter(call => call.op === 'current-approvers');
  assert.deepEqual(lookups.map(q => [q.processId, q.workItemId, q.formType]), [
    ['live', 'live', 'ExceptionHandlingprocess'],
  ]);
  assert.ok(byId('leave-history-rows').children.some(row => row.children[5].textContent === '漏打卡补卡'));
  await byId('leave-history-close').click();
  assert.equal(arrival.querySelectorAll('.calendar-apply-action').length, 0);
  assert.equal(arrival.querySelectorAll('.punch-correction-action').length, 0);
  assert.equal(arrival.querySelectorAll('.leave-select-row').length, 0);
  assert.equal(departure.querySelectorAll('.calendar-apply-action').length, 1);
  assert.equal(departure.querySelectorAll('.punch-correction-action').length, 1);
  const listRow = byId('rows').children.find(row => row.children[2].textContent.includes('11:17'));
  assert.ok(listRow.children[5].querySelectorAll('button').every(action => action.disabled));
  assert.equal(listRow.querySelectorAll('.leave-select-row')[0].disabled, true);
  await byId('calendar-leave-select-all').click();
  assert.equal(byId('leave-batch-count').textContent, '已选 1 条异常');
  assert.equal(departure.querySelectorAll('.leave-select-row')[0].checked, true);
  assert.deepEqual(entry.requests, []);
});

test('manual batch rechecks punches and skips only the newly covered row', async t => {
  const entry = await workbench(t, { attendanceApi: true, leaveApi: 'accepted', savedTheme: 'bridge' });
  await entry.selectBatch('transfer');
  entry.addOfficialPunchForm({ id: 'arrived', date: newer, time: '09:00', status: 'COMPLETING' });
  await entry.submitBatch();
  assert.deepEqual(entry.apiRequests.map(request => request.row.date), [older]);
  assert.match(entry.byId('leave-queue-status').textContent, /已跳过 1/);
  assert.equal(entry.byId('rows').querySelectorAll('.leave-select-row')[0].disabled, true);
});

test('a completed departure correction prevents a whole-shift leave without blocking the other punch', async t => {
  const date = missedPunchDates[0];
  const entry = await workbench(t, { savedTheme: 'minimal', attendancePeriod: decemberPeriod,
    exceptionRows: missedPunchRows.filter(row => row.date === date),
    initialPunchForms: [{ id: 'evening', date, time: '18:00', status: 'COMPLETED' }],
  });
  await entry.whenIdle();
  const { byId } = entry;
  assert.equal(byId('calendar-rows').querySelectorAll('.calendar-apply-action').length, 0);
  assert.equal(byId('calendar-leave-select-all').disabled, true);
  assert.equal(byId('rows').querySelectorAll('.leave-select-row').every(box => box.disabled), true);
  assert.deepEqual(byId('calendar-rows').querySelectorAll('.punch-correction-action').map(node => node.textContent), ['补卡 09:00']);
  assert.match(byId('calendar-rows').querySelectorAll('.calendar-punch')[0].textContent, /已通过补卡.*18:00/);
});

test('an existing punch found at manual slot confirmation stops leave before dispatch', async t => {
  const date = missedPunchDates[0];
  const entry = await workbench(t, { savedTheme: 'minimal', attendancePeriod: decemberPeriod,
    exceptionRows: [missedPunchRows[0]], leaveApi: 'accepted' });
  await entry.whenIdle();
  const { byId } = entry;
  await byId('calendar-rows').querySelectorAll('.calendar-apply-action')[0].click();
  byId('calendar-leave-start').value = '09:00';
  byId('calendar-leave-end').value = '10:00';
  await byId('calendar-leave-end').dispatch('input');
  entry.addOfficialPunchForm({ id: 'new', date, time: '09:00', status: 'ACTIVE' });
  await byId('action-form').dispatch('submit');
  assert.deepEqual(entry.apiRequests, []);
  assert.deepEqual(entry.requests, []);
  assert.equal(byId('calendar-rows').querySelectorAll('.calendar-apply-action').length, 0);
  assert.match(leaveNotes(entry), /已跳过.*补卡申请/);
});

test('an official refresh removes stale selections and cancellation restores the affected slot', async t => {
  const entry = await workbench(t, { savedTheme: 'minimal', exceptionRows: [exceptions[0]] });
  await entry.whenIdle();
  const { byId } = entry;
  await byId('calendar-leave-select-all').click();
  assert.equal(byId('leave-batch-count').textContent, '已选 1 条异常');
  entry.addOfficialPunchForm({ id: 'arrival', date: newer, time: '09:00', status: 'COMPLETED' });
  await byId('refresh').click();
  assert.equal(byId('leave-batch-count').textContent, '已选 0 条异常');
  assert.equal(byId('calendar-leave-select-all').disabled, true);
  assert.equal(byId('rows').querySelectorAll('.leave-select-row')[0].disabled, true);
  await byId('leave-auto-start').click();
  assert.equal(byId('calendar-batch-dialog').open, false);
  entry.retirePunch('arrival');
  await byId('refresh').click();
  assert.match(byId('calendar-rows').querySelectorAll('.calendar-punch')[0].textContent, /已撤销补卡/);
  assert.equal(byId('calendar-leave-select-all').disabled, false);
  assert.equal(byId('calendar-rows').querySelectorAll('.calendar-apply-action').length, 1);
  assert.equal(byId('calendar-rows').querySelectorAll('.punch-correction-action')[0].disabled, false);
  assert.equal(byId('rows').querySelectorAll('.leave-select-row')[0].checked, false);
});

test('single list leave fails closed if the punch recheck becomes incomplete after preview', async t => {
  const entry = await workbench(t, { savedTheme: 'bridge', exceptionRows: [exceptions[0]], leaveApi: 'accepted' });
  await entry.whenIdle();
  const { byId } = entry;
  await byId('rows').querySelectorAll('button').find(button => button.textContent === '请假').click();
  assert.equal(byId('action-dialog').open, true);
  entry.hidePunchesOnPartialRead();
  await byId('action-form').dispatch('submit');
  assert.match(byId('notice').textContent, /补卡记录未读齐/);
  assert.deepEqual(entry.apiRequests, []);
  assert.deepEqual(entry.requests, []);
  assert.equal(byId('rows').querySelectorAll('.leave-select-row')[0].disabled, true);
  assert.equal(byId('calendar-rows').querySelectorAll('.calendar-apply-action').length, 0);
});
