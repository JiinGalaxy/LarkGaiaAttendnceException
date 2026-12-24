import { tenant, tenantStorage, tenantUrl } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createApprovalPanel } from '../approval-panel.mjs';

class Element {
  constructor() {
    this.dataset = {};
    this.children = [];
    this.handlers = new Map();
  }

  setAttribute() {}
  setCustomValidity() {}
  append(...children) { this.children.push(...children); }
  insertBefore(child, before) { this.children.splice(this.children.indexOf(before), 0, child); }
  replaceChildren(...children) { this.children = children; }
  querySelectorAll(selector) {
    if (selector === 'button.approval-record-action') {
      return this.children.flatMap(row => row.children.at(-1).children[0]?.children ?? []);
    }
    return this.children.map(row => row.children[0].children[0]);
  }
  addEventListener(name, handler) { this.handlers.set(name, handler); }
  showModal() { this.open = true; }
  close() {
    this.open = false;
    this.handlers.get('close')?.();
  }

  async emit(name) { await this.handlers.get(name)?.({ preventDefault() {} }); }
}

const records = [
  {
    id: 'request-1', title: '测试请假单', applicant: '测试申请人',
    reason: '个人事务', description: '第一行\n第二行含有 <文本>',
  },
  { id: 'request-2', title: '测试销假单', applicant: '测试申请人' },
];
const preflightRead = [{ includeExceptionTimes: false }];

function fixture(t, { initial = records, preflight = initial, complete = true, lockAvailable = true, statuses = [],
  after = [], afterComplete = true, confirmationLost = false, stallAt, nativeResponse, runNative, recheckResponses = [],
  submitMessages = [], canContinue, onWrite, onVerify, onPreflight, pageEvents, approvalRead, frozenSource = false,
} = {}) {
  const ui = new Map();
  const element = id => {
    if (!ui.has(id)) ui.set(id, new Element());
    return ui.get(id);
  };
  const source = { id: 2, windowId: 1, active: false, url: tenantUrl('#/work') };
  source.frozen = frozenSource;
  source.status = 'complete';
  const tabUpdates = new Set();
  const reloads = [];
  const focusChanges = [];
  const updateSourceStatus = status => {
    source.status = status;
    for (const listener of tabUpdates) listener(source.id, { status }, { ...source });
  };
  let pendingReads = 0;
  let writes = 0;
  let rechecks = 0;
  let busy = false;
  const calls = [];
  const apiCalls = [];
  const progressListeners = new Set();
  let markBlocked;
  const blocked = new Promise(resolve => { markBlocked = resolve; });
  const stall = () => {
    markBlocked();
    return new Promise(() => {});
  };
  const globals = {
    document: { createElement: () => new Element(), getElementById: element },
    navigator: { locks: { async request(_name, options, callback) {
      assert.equal(options.ifAvailable, true);
      return callback(lockAvailable ? {} : null);
    } } },
    chrome: {
      storage: tenantStorage,
      runtime: pageEvents ? { id: 'extension-fixture', onMessage: {
        addListener(callback) { progressListeners.add(callback); },
        removeListener(callback) { progressListeners.delete(callback); },
      } } : undefined,
      tabs: {
        get: async () => ({ ...source }),
        getCurrent: async () => ({ id: 1, windowId: 1, active: true }),
        async update(id, properties) {
          focusChanges.push({ id, properties });
          throw new Error('Unexpected tab change');
        },
        async reload(id) {
          assert.equal(id, source.id);
          reloads.push(id);
          source.frozen = false;
          updateSourceStatus('loading');
        },
        onUpdated: {
          addListener: callback => tabUpdates.add(callback),
          removeListener: callback => tabUpdates.delete(callback),
        },
        onRemoved: { addListener() {}, removeListener() {} },
      },
      windows: { get: async () => ({ focused: true }) },
      scripting: {
        async executeScript({ target, args, world, func }) {
          assert.equal(target.tabId, source.id);
          if (world === 'MAIN' && func.name === 'approvalReadRequest') {
            apiCalls.push(args[0]);
            return [{ result: approvalRead ? await approvalRead(args[0]) : { error: 'UNAVAILABLE' } }];
          }
          calls.push(args);
          if (world === 'MAIN') {
            const [argument] = JSON.parse(JSON.stringify(args, (_key, value) => value === null ? undefined : value));
            const result = runNative ? await runNative(func, argument) :
              await nativeResponse(typeof argument === 'string' ? JSON.parse(argument) : argument);
            return [{ result }];
          }
          if (args[0]?.verifyId) {
            onVerify?.(args[0].verifyId);
            const response = recheckResponses[Math.min(rechecks++, recheckResponses.length - 1)];
            return [{ result: response ?? { ok: true, approved: false, items: after, complete: afterComplete } }];
          }
          if (args.length && !args[0].refresh && args[0].includeExceptionTimes !== false && !args[0].skipExceptionTimeIds) {
            if (args[0].submit !== true) return [{ result: { ok: true, selectionReady: false } }];
            writes++;
            onWrite?.(args[0].ids[0]);
            if (pageEvents && args[0].progressToken) {
              pageEvents((phase, changes = {}) => {
                const { token = args[0].progressToken, ...sender } = changes;
                for (const listener of progressListeners) {
                  listener({ type: 'we-time-approval-progress', token, phase },
                    { id: 'extension-fixture', tab: { id: source.id }, frameId: 0, ...sender });
                }
              });
            }
            if (stallAt === 'write') return stall();
            if (confirmationLost === true || (confirmationLost === 'first' && writes === 1)) {
              throw new Error('Lost official response');
            }
            return [{ result: { ok: true, results: args[0].ids.map((id, index) =>
              ({ id, status: statuses[writes - 1 + index], message: submitMessages[writes - 1 + index],
                ...(statuses[writes - 1 + index] === 'unconfirmed' && recheckResponses.length
                ? { historyWasAbsent: true, submissionAttempted: true } : {}) })) } }];
          }
          pendingReads++;
          if (pendingReads === 1) return [{ result: { items: initial, complete: true } }];
          if (pendingReads === 2) {
            onPreflight?.();
            return [{ result: { items: preflight, complete } }];
          }
          if (stallAt === 'refresh') return stall();
          return [{ result: { items: after, complete: afterComplete } }];
        },
      },
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const panel = createApprovalPanel({
    findCurrentSource: async () => source,
    isBusy: () => busy,
    setBusy(value) { busy = value; panel.syncControls(); },
    onConnected() {},
    onConnectNeeded() {},
    canContinue,
  });
  t.after(() => panel.reset());
  return {
    element, calls, apiCalls, blocked, progressListeners,
    focusChanges, reloads, finishSourceReload: () => updateSourceStatus('complete'),
    get writes() { return writes; },
    async review(decision = 'agree') {
      await panel.refresh();
      element('approval-select-all').checked = true;
      await element('approval-select-all').emit('change');
      await element('approval-' + decision).emit('click');
    },
    async submit() { await element('approval-form').emit('submit'); },
    async returnToWorkbench() { await panel.recheckOnReturn(); },
  };
}

const approvalStatus = workbench => ['approval-notice', 'approval-queue-status', 'approval-queue-detail']
  .map(id => workbench.element(id).textContent).filter(Boolean).join('。');

test('manual pending refresh reloads a frozen source before reading without submitting any approvals', async t => {
  const workbench = fixture(t, { frozenSource: true });
  const refresh = workbench.element('refresh-approvals');
  const refreshing = refresh.emit('click');

  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(workbench.reloads, [2]);
    assert.equal(refresh.disabled, true);
    assert.deepEqual(workbench.apiCalls, []);
    assert.deepEqual(workbench.calls, []);
  } finally {
    workbench.finishSourceReload();
    await refreshing;
  }

  assert.equal(refresh.disabled, false);
  assert.deepEqual(workbench.reloads, [2]);
  assert.deepEqual(workbench.focusChanges, []);
  assert.equal(workbench.apiCalls[0]?.op, 'approval-types');
  assert.deepEqual(workbench.calls, [[{ refresh: true }]]);
  assert.equal(workbench.element('approval-rows').children.length, 2);
  assert.equal(workbench.writes, 0);
});

test('shows a plain empty state only for a confirmed empty pending list', async t => {
  const workbench = fixture(t, { initial: [], complete: false });
  const notice = workbench.element('approval-notice');
  const refresh = workbench.element('refresh-approvals');

  await refresh.emit('click');
  assert.equal(notice.textContent, '当前没有需要我审批的内容');
  assert.equal(notice.dataset.tone, 'empty');
  assert.equal(notice.hidden, false);
  assert.equal(workbench.element('approval-records').hidden, true);

  await refresh.emit('click');
  assert.match(notice.textContent, /未读齐/);
  assert.equal(notice.dataset.tone, 'warning');
});

test('shows all three API pages in one pending table and selects all records at once', async t => {
  const formType = 'PROCESSLEAVEFORM';
  const tasks = Array.from({ length: 25 }, (_, index) => ({
    formType, localizedTitle: 'Leave request Form', LeaveName: '调休假 Transfer Leave',
    EmpName: '测试申请人 ' + (index + 1), ProcessId: 'process-' + index, WorkItemId: 'work-' + index,
    StartDate: '2026-12-11', EndDate: '2026-12-11', StartTime: '09:00', EndTime: '10:00',
    ApplyDTM: '2026-12-10 10:00', ApproveState: 'ACTIVE',
  }));
  const workbench = fixture(t, { approvalRead({ op, page }) {
    if (op === 'approval-types') return { ok: true, data: [formType] };
    assert.equal(op, 'approval-pending');
    return { ok: true, data: { count: tasks.length, detail: tasks.slice((page - 1) * 10, page * 10) } };
  } });

  await workbench.review();
  const rows = workbench.element('approval-rows').children;
  assert.deepEqual(rows.map(row => row.children[2].textContent), tasks.map(task => task.EmpName));
  assert.ok(rows.every(row => row.children[0].children[0].checked));
  assert.equal(workbench.element('approval-count').textContent, '已选 25 张 / 共 25 张');
  assert.deepEqual(workbench.apiCalls.filter(call => call.op === 'approval-pending').map(call => call.page), [1, 2, 3]);
  assert.deepEqual(workbench.calls, []);
  assert.equal(workbench.writes, 0);
});

test('retains verified API data in a mixed pending list and supplements only unresolved records from the page', async t => {
  const punchType = 'ExceptionHandlingprocess';
  const type = 'PROCESSOVERTIMEFORM';
  const title = 'Exception application form - 迟到(次)';
  const applicant = '测试补卡人';
  const period = '2026-12-08';
  const id = JSON.stringify([title, applicant, '', period]);
  const page = [{ id, title, applicant, period, reason: '页面摘要' }, records[0]];
  const punch = { formType: punchType, localizedTitle: 'Exception application form', EmpName: applicant,
    ExceptionName: '迟到(次)', ExceptionDate: period, ProcessId: 'punch-process', WorkItemId: 'punch-work',
    ApproveState: 'ACTIVE', Reason: '接口原始原因' };
  const workbench = fixture(t, { initial: page, approvalRead({ op }) {
    if (op === 'approval-types') return { ok: true, data: [punchType, type] };
    if (op === 'approval-detail') return { ok: true, data: { formDetail: { ProcessId: punch.ProcessId,
      data: [{ ExceptionDate: period, ModifiedPunchTime: '09:12' }] } } };
    return { ok: true, data: { count: 2, detail: [punch, { formType: type,
      ProcessId: 'different-process', WorkItemId: 'different-work' }] } };
  } });

  await workbench.review();
  assert.deepEqual(workbench.calls, [[{ skipExceptionTimeIds: [id] }]]);
  const [nativeCard, pageCard] = workbench.element('approval-rows').children;
  assert.equal(nativeCard.children[3].textContent, `${period} 09:12`);
  assert.equal(nativeCard.children[4].textContent, punch.Reason);
  assert.equal(pageCard.children[1].children[0].textContent, records[0].title);
  assert.match(workbench.element('approval-count').textContent, /共 2 张/);
});

test('preserves exact interface confirmation without starting the next item from an incomplete mixed queue', async t => {
  const cancel = { formType: 'PROCESSCANCELFORM', localizedTitle: 'Leave Cancellation Request Form', EmpName: '测试销假人',
    ProcessId: 'cancel-process', WorkItemId: 'cancel-work', ApproveState: 'ACTIVE', Remark: '已核对',
    BeginDate: '2026-12-09', BeginTime: '09:00', EndDate: '2026-12-09', EndTime: '10:00' };
  const punch = { formType: 'ExceptionHandlingprocess', localizedTitle: 'Exception application form',
    EmpName: '测试补卡人', ExceptionName: '迟到(次)', ExceptionDate: '2026-12-09',
    ProcessId: 'punch-process', WorkItemId: 'punch-work', ApproveState: 'ACTIVE' };
  const unknown = { formType: 'PROCESSOVERTIMEFORM', ProcessId: 'other-process', WorkItemId: 'other-work' };
  const signCalls = [];
  const workbench = fixture(t, { afterComplete: false, approvalRead({ op }) {
    if (op === 'approval-types') return { ok: true, data: [cancel.formType, punch.formType, 'Others'] };
    if (op === 'approval-detail') return { ok: true, data: { formDetail: { ProcessId: punch.ProcessId,
      data: [{ ExceptionDate: punch.ExceptionDate, ModifiedPunchTime: '09:12' }] } } };
    const detail = op === 'approval-history' ? [{ ...cancel, ApproveState: 'COMPLETED' }]
      : signCalls.length ? [punch, unknown] : [cancel, punch];
    return { ok: true, data: { count: detail.length, detail } };
  }, nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: { workflows: [], approveOpinionMode: '1' } };
    signCalls.push(request.params.SignFormInfosByOldWorkFlow[0].WorkItemId);
    throw new Error('lost receipt');
  } });
  // The fallback sees only a partial page. It can never confirm a full pending list.
  await workbench.review();
  await workbench.submit();
  assert.deepEqual(signCalls, [cancel.WorkItemId]);
  assert.equal(workbench.writes, 0);
  assert.match(approvalStatus(workbench), /已同意 1 张/);
  assert.match(approvalStatus(workbench), /未提交 1 张/);
});

for (const changed of [false, true]) {
  test(changed ? 'does not approve on the page if the scoped API identifies changed cancellation data' :
    'uses a scoped read to bind a page-only cancellation before trying approval on the page', async t => {
    const title = 'Leave Cancellation Request Form';
    const applicant = '测试销假人';
    const period = '2026-12-07 09:00 至 2026-12-07 10:00';
    const formType = 'PROCESSCANCELFORM';
    const initial = [{ id: JSON.stringify([title, applicant, '', period]), title, applicant, period, description: '已核对' }];
    const row = { formType, localizedTitle: title, EmpName: applicant, ProcessId: 'cancel-process', WorkItemId: 313,
      BeginDate: '2026-12-07', BeginTime: '09:00', EndDate: '2026-12-07', EndTime: '10:00',
      ApproveState: 'ACTIVE', Remark: changed ? '核对后发生变化' : '已核对', newWorkflow: false };
    const signed = [];
    const workbench = fixture(t, { initial, after: changed ? initial : [], approvalRead({ op, formTypes }) {
      if (op === 'approval-types') return { ok: true, data: [formType, 'Others'] };
      return formTypes?.length === 1 && formTypes[0] === formType ? { ok: true, data: { count: 1, detail: [row] } }
        : { error: 'UNAVAILABLE' };
    }, nativeResponse(request) {
      if (request.operation === 'settings') return { ok: true, data: { workflows: [], approveOpinionMode: '1' } };
      assert.equal(request.route, '/v1/Approve/SignOffEmployeeFormRequest');
      signed.push(request.params.SignFormInfosByOldWorkFlow[0].WorkItemId);
      return { ok: true };
    } });
    await workbench.review();
    assert.deepEqual(signed, []);
    await workbench.submit();
    assert.deepEqual(signed, changed ? [] : [313]);
    assert.equal(workbench.writes, 0);
    assert.equal(workbench.element('approval-rows').children.length, changed ? 1 : 0);
    assert.match(approvalStatus(workbench), changed ? /未提交 1 张/ : /已同意 1 张/);
  });
}
const approvalCards = workbench => workbench.element('approval-results').children;
const resultText = card => card.children.map(child => child.textContent).filter(Boolean).join(' · ');

test('reads the pending queue and exact exception time by API before using the official page', async t => {
  const row = { formType: 'ExceptionHandlingprocess', localizedTitle: 'Exception application form',
    EmpName: '测试申请人', ExceptionName: '迟到(次)', ExceptionDate: '2026-12-07',
    ProcessId: 'process', WorkItemId: 'work', ApproveState: 'ACTIVE' };
  const workbench = fixture(t, { approvalRead: ({ op }) => ({ ok: true, data: op === 'approval-types' ? [row.formType] :
    op === 'approval-pending' ? { count: 1, detail: [row] } :
      { formDetail: { ProcessId: 'process', data: [{ ExceptionDate: '2026-12-07', ModifiedPunchTime: '09:12' }] } } }) });

  await workbench.element('refresh-approvals').emit('click');

  assert.deepEqual(workbench.apiCalls.map(call => call.op), ['approval-types', 'approval-pending', 'approval-detail']);
  assert.deepEqual(workbench.calls, []);
  assert.equal(workbench.element('approval-rows').children[0].children[3].textContent, '2026-12-07 09:12');
  assert.equal(workbench.writes, 0);
});

test('marks transfer leave next to a confirmed holiday and leaves unrelated approval rows unmarked', async t => {
  const leave = (label, date, fields) => ({ formType: 'PROCESSLEAVEFORM', localizedTitle: 'Leave request Form',
    EmpName: label, StartDate: date, EndDate: date, StartTime: '09:00', EndTime: '10:00',
    ProcessId: `${label}-process`, WorkItemId: `${label}-work`, ApproveState: 'ACTIVE', ...fields });
  const detail = [
    leave('按假别识别', '2026-09-30', { LeaveCode: 'A02', LeaveName: '测试假别名称' }),
    leave('按标题识别', '2026-12-31', { LeaveName: '调休假Transfer Leave' }),
    leave('假期后相邻', '2026-10-08', { LeaveCode: 'A02', LeaveName: '测试假别名称' }),
    leave('普通年假', '2026-09-30', { LeaveCode: 'A01', LeaveName: '法定年假Annual Leave' }),
    leave('不相邻调休', '2026-09-29', { LeaveCode: 'A02', LeaveName: '调休假Transfer Leave' }),
    { formType: 'PROCESSCANCELFORM', localizedTitle: 'Leave Cancellation Request Form', EmpName: '销假',
      BeginDate: '2026-09-30', BeginTime: '09:00', EndDate: '2026-09-30', EndTime: '10:00',
      ProcessId: 'cancel-process', WorkItemId: 'cancel-work', ApproveState: 'ACTIVE', Remark: '测试说明', LeaveCode: 'A02' },
  ];
  const workbench = fixture(t, { approvalRead({ op }) {
    if (op === 'approval-types') return { ok: true, data: ['PROCESSLEAVEFORM', 'PROCESSCANCELFORM'] };
    assert.equal(op, 'approval-pending');
    return { ok: true, data: { count: detail.length, detail } };
  } });

  await workbench.element('refresh-approvals').emit('click');

  const matches = (node, name) => node.className?.split(/\s+/).includes(name);
  const reminder = node => matches(node, 'approval-holiday-reminder') ? node :
    node.children.map(reminder).find(Boolean);
  const [code, title, afterHoliday, annual, nonAdjacent, cancelled] = workbench.element('approval-rows').children;
  assert.ok(matches(code, 'approval-holiday-row'));
  assert.match(reminder(code).textContent, /国庆/);
  assert.match(reminder(code).textContent, /2026-10-01|10月1日|10 月 1 日/);
  assert.ok(matches(title, 'approval-holiday-row'));
  assert.match(reminder(title).textContent, /元旦/);
  assert.match(reminder(title).textContent, /2027-01-01|1月1日|1 月 1 日/);
  assert.ok(matches(afterHoliday, 'approval-holiday-row'));
  assert.match(reminder(afterHoliday).textContent, /国庆/);
  assert.match(reminder(afterHoliday).textContent, /2026-10-07|10月7日|10 月 7 日/);
  for (const row of [annual, nonAdjacent, cancelled]) {
    assert.ok(!matches(row, 'approval-holiday-row'));
    assert.equal(reminder(row), undefined);
  }
});

for (const drift of ['changed work item', 'changed workflow', 'missing API identity']) {
  test(`requires another review for a selected cancellation with ${drift} but unchanged card text`, async t => {
    const title = 'Leave Cancellation Request Form';
    const applicant = '测试申请人';
    const period = '2026-12-07 09:00 至 2026-12-07 10:00';
    const description = '已核对';
    const initial = [{ id: JSON.stringify([title, applicant, '', period]), title, applicant, period, description }];
    const row = { formType: 'PROCESSCANCELFORM', localizedTitle: title, EmpName: applicant,
      BeginDate: '2026-12-07', BeginTime: '09:00', EndDate: '2026-12-07', EndTime: '10:00',
      ProcessId: 'process', WorkItemId: 'original-work', ApproveState: 'ACTIVE', Remark: description, newWorkflow: false };
    let queries = 0;
    let writeTransportCalls = 0;
    const workbench = fixture(t, { initial, approvalRead({ op }) {
      if (op === 'approval-types') return { ok: true, data: [row.formType] };
      if (queries++ === 0) return { ok: true, data: { count: 1, detail: [row] } };
      if (drift === 'missing API identity') return { error: 'UNAVAILABLE' };
      const changed = drift === 'changed workflow' ? { newWorkflow: true } : { WorkItemId: 'different-work' };
      return { ok: true, data: { count: 1, detail: [{ ...row, ...changed }] } };
    }, nativeResponse() { writeTransportCalls++; return { error: 'UNAVAILABLE' }; } });

    await workbench.review();
    await workbench.submit();

    assert.equal(writeTransportCalls, 0);
    assert.equal(workbench.writes, 0);
    assert.match(approvalStatus(workbench), /所选单据已变化/);
  });
}

for (const channel of ['interface', 'page']) {
  test(`rechecks a lost cancellation ${channel} response by exact API history and pending absence without resending`, async t => {
    const row = { formType: 'PROCESSCANCELFORM', localizedTitle: 'Leave Cancellation Request Form', EmpName: '测试申请人',
      BeginDate: '2026-12-07', BeginTime: '09:00', EndDate: '2026-12-07', EndTime: '10:00',
      ProcessId: 'process', WorkItemId: 'work', ApproveState: 'ACTIVE', Remark: '已核对', newWorkflow: false };
    let submitted = false;
    let nativeSigns = 0;
    const workbench = fixture(t, { confirmationLost: true, onWrite() { submitted = true; }, approvalRead({ op }) {
      if (op === 'approval-types') return { ok: true, data: [row.formType] };
      const detail = submitted && op === 'approval-pending' ? [] : [row];
      return { ok: true, data: { count: detail.length, detail } };
    }, nativeResponse(request) {
      if (request.operation === 'settings') return { ok: true, data: { workflows: [], approveOpinionMode: '1' } };
      assert.equal(request.route, '/v1/Approve/SignOffEmployeeFormRequest');
      nativeSigns++;
      if (channel === 'page') return { error: 'INVALID_REQUEST', submissionAttempted: false };
      submitted = true;
      return { error: 'REQUEST_FAILED', submissionAttempted: true };
    } });

    await workbench.review();
    await workbench.submit();

    assert.equal(nativeSigns, 1);
    assert.equal(workbench.writes, channel === 'page' ? 1 : 0);
    assert.equal(workbench.apiCalls.filter(call => call.op === 'approval-history').length, 1);
    assert.match(approvalStatus(workbench), /已同意/);
  });
}

test('shows the submitted leave reason and multiline description in the pending row', async t => {
  const workbench = fixture(t);
  await workbench.element('refresh-approvals').emit('click');
  assert.deepEqual(workbench.calls, [[{ refresh: true }]]);
  const [leaveRow, cancellationRow] = workbench.element('approval-rows').children;
  assert.deepEqual(leaveRow.children.slice(4, 6).map(cell => cell.textContent), [
    '个人事务', '第一行\n第二行含有 <文本>',
  ]);
  assert.deepEqual(cancellationRow.children.slice(4, 6).map(cell => cell.textContent), ['—', '—']);
  for (const row of [leaveRow, cancellationRow]) {
    assert.deepEqual(row.children[1].children.map(node => node.textContent), [row.children[1].children[0].textContent]);
  }
  assert.equal(workbench.element('approval-queue').hidden, true);
});

test('shows the approved exception clock and leave range in the queue, review and results', async t => {
  const dated = [
    { ...records[0], period: '2026-12-07 09:00 至 2026-12-07 10:00' },
    { id: 'late', title: 'Exception application form - 迟到(次)', applicant: '测试申请人',
      period: '2026-12-07', exceptionTime: '09:12' },
    { id: 'no-clock', title: '异常申诉单 - 上班未刷卡', applicant: '测试申请人',
      period: '2026-12-07', exceptionTime: '25:00' },
  ];
  const expected = ['2026-12-07 09:00 至 2026-12-07 10:00', '2026-12-07 09:12', '2026-12-07 · 时间未列出'];
  const workbench = fixture(t, { initial: dated, statuses: ['approved', 'approved', 'approved'] });
  await workbench.review();
  assert.deepEqual(workbench.element('approval-rows').children.map(row => row.children[3].textContent), expected);
  for (const [index, line] of workbench.element('approval-preview').children.entries()) {
    assert.ok(line.textContent.endsWith(expected[index]));
  }
  await workbench.submit();
  for (const [index, line] of workbench.element('approval-results').children.entries()) {
    assert.ok(resultText(line).includes(expected[index]));
  }
});

test('retains the verified exception clock when another approval refreshes the same pending card', async t => {
  const exception = { id: 'late', title: 'Exception Complaint Form - 迟到', applicant: '测试申请人', period: '2026-12-07' };
  const workbench = fixture(t, { initial: [records[0], { ...exception, exceptionTime: '18:00' }],
    statuses: ['approved'], after: [exception] });
  await workbench.element('refresh-approvals').emit('click');
  const [selected] = workbench.element('approval-rows').querySelectorAll();
  selected.checked = true;
  await selected.emit('change');
  await workbench.element('approval-agree').emit('click');
  await workbench.submit();
  const [remaining] = workbench.element('approval-rows').children;
  assert.equal(remaining.children[3].textContent, '2026-12-07 18:00');
});

test('keeps original approval context when an open official dialog blocks recheck', async t => {
  const problem = '未收到官方审批完成信号，请刷新核对。';
  const blocked = 'WE-Time 仍有未关闭的审批操作。处理后返回工作台。';
  const workbench = fixture(t, { statuses: ['unconfirmed'], submitMessages: [problem],
    recheckResponses: [{ error: 'APPROVAL_DIALOG_OPEN', message: blocked }] });
  await workbench.review();
  await workbench.submit();
  const [first, next] = workbench.element('approval-results').children;
  assert.match(resultText(first), /读取待办失败/);
  assert.ok(resultText(first).includes(problem));
  assert.ok(resultText(first).includes(blocked));
  assert.match(resultText(next), /未提交/);
  assert.equal(workbench.writes, 1);
  await workbench.returnToWorkbench();
  const [rechecked] = workbench.element('approval-results').children;
  assert.equal(resultText(rechecked).split(problem).length, 2);
  assert.equal(resultText(rechecked).split(blocked).length, 2);
  assert.equal(workbench.writes, 1);
});

test('a changed request description requires a fresh review before submitting', async t => {
  const preflight = [{ ...records[0], description: '更新后的说明' }, records[1]];
  const workbench = fixture(t, { preflight });
  await workbench.review();
  await workbench.submit();
  assert.equal(workbench.writes, 0);
  assert.match(workbench.element('approval-notice').textContent, /已变化/);
});

test('only the explicit workbench confirmation submits the selected approval decisions', async t => {
  const workbench = fixture(t, { statuses: ['approved', 'approved'] });
  await workbench.review();
  assert.equal(workbench.writes, 0);
  await workbench.submit();
  const [initial, preflight, first, second, refreshed] = workbench.calls;
  assert.deepEqual([initial, preflight, refreshed], [[], preflightRead, [{ refresh: true }]]);
  for (const [request, id] of [[first, 'request-1'], [second, 'request-2']]) {
    const [{ expiresAt, ...command }] = request;
    assert.ok(Number.isSafeInteger(expiresAt) && expiresAt > Date.now());
    assert.deepEqual(command, { ids: [id], reviewed: records.find(record => record.id === id),
      decision: 'agree', opinion: '同意', submit: true, deferVerification: true });
  }
  assert.match(approvalStatus(workbench), /已同意 2 张/);
  assert.equal(workbench.element('approval-results').children.length, 2);
});

test('single approval confirms and submits only the clicked row when another row is selected', async t => {
  const workbench = fixture(t, { statuses: ['approved'], after: [records[1]] });
  const rows = workbench.element('approval-rows');
  await workbench.element('refresh-approvals').emit('click');
  const [, checked] = rows.querySelectorAll('input[type="checkbox"]');
  checked.checked = true;
  await checked.emit('change');
  const [agree, reject] = rows.children[0].children.at(-1).children[0]?.children ?? [];
  assert.deepEqual([agree?.textContent, reject?.textContent], ['同意', '驳回']);
  assert.equal(agree.type, 'button');
  assert.equal(reject.type, 'button');
  assert.equal(agree.disabled, false);
  assert.equal(reject.disabled, false);

  await agree.emit('click');
  assert.equal(workbench.element('approval-action-title').textContent, '核对同意');
  assert.equal(workbench.element('approval-confirm').textContent, '确认同意');
  assert.deepEqual(workbench.element('approval-preview').children.map(row => row.textContent),
    ['测试请假单 · 测试申请人']);
  assert.equal(checked.checked, true);
  assert.equal(workbench.writes, 0);

  await workbench.submit();
  assert.equal(workbench.writes, 1);
  const [command] = workbench.calls.flat().filter(call => call.submit);
  assert.deepEqual(command.ids, [records[0].id]);
  assert.equal(command.decision, 'agree');
  assert.equal(command.opinion, '同意');
  assert.deepEqual(rows.querySelectorAll('input[type="checkbox"]').map(checkbox => checkbox.value), [records[1].id]);
});

test('removes each accepted card immediately and performs one pending refresh after the final write', async t => {
  const pendingAtWrite = [];
  const workbench = fixture(t, { statuses: ['accepted', 'accepted'], onWrite() {
    pendingAtWrite.push(workbench.element('approval-rows').children.map(row => row.children[0].children[0].value));
  } });
  await workbench.review();
  await workbench.submit();
  assert.deepEqual(pendingAtWrite, [[records[0].id, records[1].id], [records[1].id]]);
  assert.deepEqual(workbench.calls.map(([command]) => command?.ids?.[0] ?? command), [
    undefined, preflightRead[0], records[0].id, records[1].id, { refresh: true },
  ]);
  assert.equal(workbench.element('approval-rows').children.length, 0);
  assert.match(approvalStatus(workbench), /已同意 2 张/);
});

test('approves one punch and one cancellation through the interface, removes each receipt and refreshes once', async t => {
  const punch = { formType: 'ExceptionHandlingprocess', localizedTitle: 'Exception application form',
    newWorkflow: true, subFormCount: 2, CreateEmpName: '测试补卡人', FormNumber: 'fixture-punch',
    ProcessId: 'punch-process', WorkItemId: 'punch-group', PriIdInfos: 'punch-one,punch-two,punch-one', ApproveState: 'ACTIVE' };
  const cancellation = { formType: 'PROCESSCANCELFORM', localizedTitle: 'Leave Cancellation Request Form',
    EmpName: '测试销假人', BeginDate: '2026-12-07', BeginTime: '09:00', EndDate: '2026-12-07', EndTime: '10:00',
    ProcessId: 'cancel-process', WorkItemId: 317, ApproveState: 'ACTIVE', Remark: '测试销假说明', newWorkflow: false };
  const pending = [punch, cancellation];
  const events = [];
  const signed = [];
  const remaining = () => workbench.element('approval-rows').children.map(row => row.children[2].textContent);
  const opinion = '官方默认意见';
  const workbench = fixture(t, { statuses: ['approved', 'approved'], approvalRead({ op }) {
    if (op === 'approval-types') return { ok: true, data: [punch.formType, cancellation.formType] };
    assert.equal(op, 'approval-pending');
    events.push(`pending-${signed.length}`);
    const detail = pending.slice(signed.length);
    return { ok: true, data: { count: detail.length, detail } };
  }, nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: {
      workflows: [{ FormType: punch.formType, IsUseNewWorkflow: true }], approveOpinionMode: '0',
    } };
    if (request.route.endsWith('GetFormParameters')) return { ok: true, data: { ApproveComment: opinion } };
    assert.equal(request.route, '/v1/Approve/SignOffEmployeeFormRequest');
    signed.push({ remaining: remaining(), params: request.params });
    events.push(`signed-${signed.length}`);
    return { ok: true };
  } });

  await workbench.review();
  assert.equal(signed.length, 0);
  await workbench.submit();

  const signRow = WorkItemId => ({ WorkItemId, Comment: opinion, SignType: 'A', OTType: false,
    OTParams: null, ProcessHisApproversId: null });
  assert.deepEqual(signed, [
    { remaining: ['测试补卡人', '测试销假人'], params: {
      SignFormInfosByNewWorkFlow: ['punch-one', 'punch-two'].map(signRow), SignFormInfosByOldWorkFlow: null,
    } },
    { remaining: ['测试销假人'], params: {
      SignFormInfosByNewWorkFlow: null, SignFormInfosByOldWorkFlow: [signRow(cancellation.WorkItemId)],
    } },
  ]);
  assert.deepEqual(events, ['pending-0', 'pending-0', 'signed-1', 'signed-2', 'pending-2']);
  assert.equal(workbench.writes, 0);
  assert.deepEqual(remaining(), []);
  assert.match(approvalStatus(workbench), /已同意 2 张/);
});

test('stops a typed batch when the remaining reviewed punch time changes during receipt recovery', async t => {
  const cancellation = { formType: 'PROCESSCANCELFORM', localizedTitle: 'Leave Cancellation Request Form',
    EmpName: '测试销假人', BeginDate: '2026-12-07', BeginTime: '09:00', EndDate: '2026-12-07', EndTime: '10:00',
    ProcessId: 'cancel-process', WorkItemId: 'cancel-work', ApproveState: 'ACTIVE', Remark: '测试销假说明' };
  const punch = { formType: 'ExceptionHandlingprocess', localizedTitle: 'Exception application form',
    EmpName: '测试补卡人', ExceptionName: '迟到(次)', ExceptionDate: '2026-12-07',
    ProcessId: 'punch-process', WorkItemId: 'punch-work', ApproveState: 'ACTIVE' };
  const signs = [];
  const clocks = [];
  let historyConfirmed = false;
  const listed = detail => ({ ok: true, data: { count: detail.length, detail } });
  const workbench = fixture(t, { approvalRead({ op }) {
    if (op === 'approval-types') return { ok: true, data: [cancellation.formType, punch.formType] };
    if (op === 'approval-pending') return listed(signs.length ? [punch] : [cancellation, punch]);
    if (op === 'approval-history') {
      historyConfirmed = true;
      return listed([cancellation]);
    }
    assert.equal(op, 'approval-detail');
    const time = historyConfirmed ? '09:30' : '09:12';
    clocks.push(time);
    return { ok: true, data: { formDetail: { ProcessId: punch.ProcessId,
      data: [{ ExceptionDate: punch.ExceptionDate, ModifiedPunchTime: time }] } } };
  }, nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: { workflows: [], approveOpinionMode: '1' } };
    assert.equal(request.route, '/v1/Approve/SignOffEmployeeFormRequest');
    signs.push(request.params.SignFormInfosByOldWorkFlow[0].WorkItemId);
    return signs.length === 1 ? { error: 'REQUEST_FAILED', submissionAttempted: true } : { ok: true };
  } });

  await workbench.review();
  await workbench.submit();

  assert.deepEqual(signs, ['cancel-work']);
  assert.equal(workbench.writes, 0);
  assert.ok(clocks.includes('09:12') && clocks.includes('09:30'));
  assert.match(approvalStatus(workbench), /已同意 1 张.*未提交 1 张/);
});

test('marks stale pending records after the batch without rechecking or resubmitting them one by one', async t => {
  const after = [records[0]];
  const workbench = fixture(t, { statuses: ['accepted', 'accepted'], after });
  await workbench.review();
  await workbench.submit();
  assert.equal(workbench.writes, 2);
  assert.match(approvalStatus(workbench), /仍在待办 1 张.*已同意 1 张/);
  const [stale] = workbench.element('approval-rows').querySelectorAll();
  assert.equal(stale.value, records[0].id);
  assert.equal(stale.disabled, true);
  const rowActions = workbench.element('approval-rows').querySelectorAll('button.approval-record-action');
  assert.equal(rowActions.length, 2);
  assert.ok(rowActions.every(button => button.disabled));
  after.length = 0;
  await workbench.element('refresh-approvals').emit('click');
  assert.deepEqual(workbench.calls.slice(4), [[{ refresh: true }], [{ refresh: true }]]);
  assert.equal(workbench.writes, 2);
  assert.equal(workbench.element('approval-results').hidden, true);
  assert.deepEqual(workbench.element('approval-results').children, []);
  assert.equal(workbench.element('approval-notice').textContent, '当前没有需要我审批的内容');
  assert.equal(workbench.element('approval-notice').dataset.tone, 'empty');
});

test('manual refresh hides approval progress but keeps a stale receipted card locked and shows a newly confirmed approval', async t => {
  const third = { id: 'request-3', title: '测试补卡单', applicant: '测试申请人' };
  const after = [records[0], third];
  const observed = [];
  const rows = () => workbench.element('approval-rows').children;
  const progress = row => row.children[1].children.at(-1).dataset.approvalStage;
  const workbench = fixture(t, { initial: [...records, third], statuses: ['accepted', 'accepted', 'approved'], after, onWrite(id) {
    if (id === third.id) {
      observed.push({ rowStages: rows().map(progress), queueStages: approvalCards(workbench).map(card => card.dataset.approvalStage) });
      after.pop();
    }
  } });
  const refresh = workbench.element('refresh-approvals');
  const results = workbench.element('approval-results');
  const queue = workbench.element('approval-rows');
  const agree = workbench.element('approval-agree');
  await refresh.emit('click');
  assert.equal(workbench.element('approval-queue').hidden, true);
  const [first, second] = queue.querySelectorAll();
  for (const checkbox of [first, second]) {
    checkbox.checked = true;
    await checkbox.emit('change');
  }
  await agree.emit('click');
  await workbench.submit();
  assert.equal(results.hidden, false);

  await refresh.emit('click');
  assert.equal(results.hidden, true);
  assert.deepEqual(results.children, []);
  assert.deepEqual(rows().map(progress), [undefined, undefined]);
  const [stale, ready] = queue.querySelectorAll();
  assert.equal(stale.value, records[0].id);
  assert.equal(stale.disabled, true);
  assert.equal(ready.value, third.id);
  assert.equal(ready.disabled, false);
  assert.match(workbench.element('approval-notice').textContent, /待核实|尚未同步/);
  assert.equal(workbench.writes, 2);

  ready.checked = true;
  await ready.emit('change');
  await agree.emit('click');
  await workbench.submit();
  assert.deepEqual(observed, [{ rowStages: [undefined, undefined], queueStages: ['review'] }]);
  assert.equal(results.children.length, 1);
  assert.deepEqual(results.children[0].children[1].children.map(step => step.textContent),
    ['等待处理', '核对单据', '提交结果', '流程结束']);
  assert.deepEqual(workbench.calls.flat().filter(command => command.submit).map(command => command.ids[0]),
    [records[0].id, records[1].id, third.id]);
});

test('keeps receipted approvals off the pending list if the final refresh is incomplete', async t => {
  const third = { id: 'request-3', title: '测试补卡单', applicant: '测试申请人' };
  const workbench = fixture(t, { initial: [...records, third], statuses: ['accepted', 'accepted'],
    after: [records[0]], afterComplete: false });
  await workbench.element('refresh-approvals').emit('click');
  const choices = workbench.element('approval-rows').querySelectorAll();
  for (const checkbox of choices.slice(0, 2)) {
    checkbox.checked = true;
    await checkbox.emit('change');
  }
  await workbench.element('approval-agree').emit('click');
  await workbench.submit();
  const [remaining] = workbench.element('approval-rows').querySelectorAll();
  assert.equal(remaining.value, third.id);
  assert.equal(remaining.disabled, true);
  assert.equal(workbench.writes, 2);
  assert.match(approvalStatus(workbench), /已提交 2 张.*未能刷新官方待办/);
  assert.equal(workbench.element('refresh-approvals').disabled, false);
});

test('retains a scoped official receipt to recover a lost page response without resending', async t => {
  const workbench = fixture(t, {
    confirmationLost: 'first', statuses: ['unconfirmed', 'accepted'],
    pageEvents(send) { send('accepted'); },
    recheckResponses: [{ ok: true, approved: true, items: [records[1]], complete: true }],
  });
  await workbench.review();
  await workbench.submit();
  const commands = workbench.calls.flat();
  assert.deepEqual(commands.filter(command => command.submit).map(command => command.ids[0]), records.map(record => record.id));
  const verification = commands.find(command => command.verifyId === records[0].id);
  assert.equal(verification?.sawSuccess, true);
  assert.match(approvalStatus(workbench), /已同意 2 张/);
});

test('moves the four steps on a scoped WE-Time page submission and accepts only its own receipt', async t => {
  const observed = [];
  const stage = () => approvalCards(workbench)[0]?.dataset.approvalStage;
  const workbench = fixture(t, { initial: [records[0]], statuses: ['approved'], onPreflight() {
    assert.equal(workbench.element('approval-queue').hidden, false);
    assert.equal(stage(), 'waiting');
    assert.equal(workbench.element('approval-rows').children[0].children[1].children.at(-1).dataset.approvalStage, undefined);
  }, pageEvents(send) {
    observed.push(stage());
    send('accepted', { tab: { id: 99 } });
    send('accepted', { token: 'previous-attempt' });
    observed.push(stage());
    send('submit');
    observed.push(stage());
    send('review');
    observed.push(stage());
    send('accepted');
    observed.push(stage());
  } });
  await workbench.review();
  assert.equal(workbench.element('approval-queue').hidden, true);
  await workbench.submit();
  assert.deepEqual(observed, ['review', 'review', 'submit', 'submit', 'approved']);
  assert.equal(workbench.progressListeners.size, 0);
  assert.equal(workbench.writes, 1);
});

test('pending records missing from the full preflight are not submitted', async t => {
  const workbench = fixture(t, { preflight: [records[0]] });
  await workbench.review();
  await workbench.submit();
  assert.deepEqual(workbench.calls, [[], preflightRead]);
  assert.match(workbench.element('approval-notice').textContent, /已变化/);
});

test('an incomplete official preflight prevents approval submission', async t => {
  const workbench = fixture(t, { complete: false });
  await workbench.review();
  await workbench.submit();
  assert.deepEqual(workbench.calls, [[], preflightRead]);
  assert.equal(workbench.element('approval-agree').disabled, true);
});

test('approval outcomes only count official confirmations as successful', async t => {
  const workbench = fixture(t, { statuses: ['approved', 'unconfirmed'], after: [records[1]] });
  await workbench.review();
  await workbench.submit();
  const notice = approvalStatus(workbench);
  assert.match(notice, /已同意 1 张/);
  assert.match(notice, /仍在待办 1 张/);
  assert.equal(workbench.element('approval-agree').disabled, true);
  assert.equal(workbench.element('approval-rows').children.length, 1);
  assert.equal(workbench.element('approval-rows').children[0].children[0].children[0].value, records[1].id);
});

test('a later pending result keeps a contradictory approval receipt unconfirmed', async t => {
  const workbench = fixture(t, { statuses: ['approved', 'not-submitted'], after: records });
  await workbench.review();
  await workbench.submit();
  const notice = approvalStatus(workbench);
  assert.match(notice, /仍在待办 1 张/);
  assert.doesNotMatch(notice, /已同意/);
  assert.equal(workbench.element('approval-agree').disabled, true);
  const [blocked, selectable] = workbench.element('approval-rows').querySelectorAll();
  await workbench.element('approval-select-all').emit('change');
  assert.equal(blocked.disabled, true);
  assert.equal(selectable.disabled, false);
});

test('a contended approval lock prevents another source read or submission', async t => {
  const workbench = fixture(t, { lockAvailable: false });
  await workbench.review();
  await workbench.submit();
  assert.deepEqual(workbench.calls, [[]]);
  assert.match(workbench.element('approval-notice').textContent, /另一个工作台/);
});

test('rechecks official history after a stale receipt and clears the exact approved pending row automatically', async t => {
  const stages = [];
  let firstResultBeforeNext;
  const readStages = () => approvalCards(workbench).map(card => card.dataset.approvalStage);
  const workbench = fixture(t, { statuses: ['unconfirmed', 'approved'],
    onWrite(id) {
      stages.push(['write', id, readStages()]);
      if (id === records[1].id) {
        const [firstResult] = workbench.element('approval-results').children;
        firstResultBeforeNext = firstResult?.dataset.approvalStage;
      }
    },
    onVerify(id) { stages.push(['verify', id, readStages()]); },
    recheckResponses: [
    { ok: true, approved: false, items: records, complete: true },
    { ok: true, approved: true, items: [records[1]], complete: true },
  ] });
  await workbench.review();
  await workbench.submit();
  assert.equal(workbench.writes, 2);
  const approvals = workbench.calls.flat().filter(command => command.submit || command.verifyId);
  assert.deepEqual(approvals.map(command => [command.submit === true, command.verifyId ?? command.ids[0]]),
    [[true, records[0].id], [false, records[0].id], [false, records[0].id], [true, records[1].id]]);
  assert.deepEqual(stages, [
    ['write', records[0].id, ['review', 'waiting']],
    ['verify', records[0].id, ['submit', 'waiting']],
    ['verify', records[0].id, ['submit', 'waiting']],
    ['write', records[1].id, ['approved', 'review']],
  ]);
  assert.equal(firstResultBeforeNext, 'approved');
  const firstProgress = approvalCards(workbench)[0].children[1];
  assert.deepEqual(firstProgress.children.map(step => step.textContent),
    ['等待处理', '核对单据', '提交结果', '流程结束']);
  assert.equal(workbench.element('approval-rows').children.length, 0);
  assert.match(approvalStatus(workbench), /已同意 2 张/);
  assert.doesNotMatch(approvalStatus(workbench), /待核实|刷新待办/);
});

test('returning to the workbench rechecks a previously delayed item without resubmitting', async t => {
  const pending = { ok: true, approved: false, items: [records[0]], complete: true };
  const workbench = fixture(t, { initial: [records[0]], statuses: ['unconfirmed'], recheckResponses: [
    pending, pending, pending, { ok: true, approved: true, items: [], complete: true },
  ] });
  await workbench.review();
  await workbench.submit();
  assert.match(approvalStatus(workbench), /仍在待办 1 张/);
  await workbench.returnToWorkbench();
  assert.equal(workbench.writes, 1);
  assert.equal(workbench.element('approval-rows').children.length, 0);
  assert.match(approvalStatus(workbench), /已同意 1 张/);
});

test('resumes the confirmed batch automatically when delayed history confirms the same removed record', async t => {
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
    setTimer(callback, delay <= 8000 || delay === 20_000 ? 5 : delay, ...args));
  const third = { id: 'request-3', title: '测试补卡单', applicant: '测试申请人' };
  const queue = [records[1], third];
  const removed = { ok: true, approved: false, items: queue, complete: true };
  const workbench = fixture(t, { initial: [...records, third], statuses: ['unconfirmed', 'approved', 'approved'],
    recheckResponses: [removed, removed, removed, removed, { ...removed, approved: true }] });
  await workbench.review();
  await workbench.submit();
  assert.equal(workbench.writes, 1);
  assert.match(approvalStatus(workbench), /暂停.*自动回查.*核实后继续/);
  assert.deepEqual(approvalCards(workbench).map(result => result.dataset.approvalStage),
    ['paused', 'waiting', 'waiting']);
  for (let attempt = 0; attempt < 25 && workbench.writes < 3; attempt++) {
    await new Promise(resolve => setTimer(resolve, 10));
  }

  const approvals = workbench.calls.flat().filter(command => command.submit || command.verifyId);
  assert.deepEqual(approvals.map(command => [command.submit === true, command.verifyId ?? command.ids[0]]), [
    [true, records[0].id],
    ...Array.from({ length: 5 }, () => [false, records[0].id]),
    [true, records[1].id], [true, third.id],
  ]);
  assert.match(approvalStatus(workbench), /已同意 3 张/);
  assert.equal(workbench.element('approval-rows').children.length, 0);
});

test('manual refresh keeps a changed remaining record from being submitted under the old confirmation', async t => {
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
    setTimer(callback, delay < 5_000 ? 0 : delay, ...args));
  const removed = { ok: true, approved: false, items: [records[1]], complete: true };
  const changed = { ...records[1], description: '内容已更新' };
  const workbench = fixture(t, { statuses: ['unconfirmed', 'approved'], after: [changed],
    recheckResponses: [removed, removed, removed, { ...removed, approved: true, items: [changed] }] });
  await workbench.review();
  await workbench.submit();
  await workbench.element('refresh-approvals').emit('click');
  assert.equal(workbench.writes, 1);
  assert.equal(workbench.element('approval-results').hidden, true);
  assert.match(workbench.element('approval-notice').textContent, /单据已变化.*重新核对/);
  assert.equal(workbench.element('refresh-approvals').disabled, false);
});

test('manual refresh can resume the confirmed batch without restoring dismissed step views or results', async t => {
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
    setTimer(callback, delay < 5_000 ? 0 : delay, ...args));
  const removed = { ok: true, approved: false, items: [records[1]], complete: true };
  const visibleAtResume = [];
  const workbench = fixture(t, { statuses: ['unconfirmed', 'approved'],
    recheckResponses: [removed, removed, removed, { ...removed, approved: true }],
    onWrite(id) {
      if (id !== records[1].id) return;
      visibleAtResume.push({
        resultsHidden: workbench.element('approval-results').hidden,
        stage: workbench.element('approval-rows').children[0].children[1].children.at(-1).dataset.approvalStage,
      });
    } });
  await workbench.review();
  await workbench.submit();
  assert.equal(workbench.writes, 1);
  assert.equal(workbench.element('approval-results').hidden, false);

  await workbench.element('refresh-approvals').emit('click');
  assert.deepEqual(visibleAtResume, [{ resultsHidden: true, stage: undefined }]);
  assert.equal(workbench.element('approval-results').hidden, true);
  assert.deepEqual(workbench.element('approval-results').children, []);
  assert.deepEqual(workbench.calls.flat().filter(command => command.submit).map(command => command.ids[0]),
    records.map(record => record.id));
  assert.equal(workbench.element('approval-notice').textContent, '当前没有需要我审批的内容');
  assert.equal(workbench.element('approval-notice').dataset.tone, 'empty');
});

test('continues a paused batch on return to the workbench when it was inactive during backoff', async t => {
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
    setTimer(callback, delay <= 8000 ? 5 : delay, ...args));
  let active = true;
  const removed = { ok: true, approved: false, items: [records[1]], complete: true };
  const workbench = fixture(t, { statuses: ['unconfirmed', 'approved'], canContinue: () => active,
    recheckResponses: [removed, removed, removed, { ...removed, approved: true }] });
  await workbench.review();
  await workbench.submit();
  active = false;
  await new Promise(resolve => setTimer(resolve, 15));
  assert.equal(workbench.writes, 1);
  assert.equal(workbench.calls.flat().filter(command => command.verifyId).length, 3);

  active = true;
  await workbench.returnToWorkbench();
  assert.deepEqual(workbench.calls.flat().filter(command => command.submit).map(command => command.ids[0]),
    records.map(record => record.id));
  assert.match(approvalStatus(workbench), /已同意 2 张/);
});

test('refreshes after losing the response without treating queue absence as approval', async t => {
  const workbench = fixture(t, { confirmationLost: true });
  await workbench.review();
  await workbench.submit();
  assert.equal(workbench.writes, 1);
  const notice = approvalStatus(workbench);
  assert.ok(workbench.calls.some(([command]) => command?.refresh));
  assert.match(notice, /已移出待办 1 张/);
  assert.match(notice, /未提交 1 张/);
  assert.doesNotMatch(notice, /已同意/);
});

test('a stalled submission frees refresh, marks only the dispatched record uncertain, and never dispatches the next one', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const workbench = fixture(t, { stallAt: 'write' });
  await workbench.review();
  const submission = workbench.submit();
  await workbench.blocked;
  t.mock.timers.tick(61_000);
  const settled = await Promise.race([submission.then(() => true), new Promise(resolve => setImmediate(() => resolve(false)))]);
  assert.equal(settled, true);
  const notice = approvalStatus(workbench);
  assert.match(notice, /已移出待办 1 张/);
  assert.match(notice, /未提交 1 张/);
  assert.equal(workbench.writes, 1);
  assert.equal(workbench.element('refresh-approvals').disabled, false);
  assert.equal(workbench.element('approval-agree').disabled, true);
});

test('shows official confirmations immediately and frees refresh even if the final queue read stalls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const workbench = fixture(t, { statuses: ['approved', 'approved'], stallAt: 'refresh' });
  await workbench.review();
  const submission = workbench.submit();
  await workbench.blocked;
  assert.match(approvalStatus(workbench), /已同意 2 张/);
  assert.equal(workbench.element('approval-rows').children.length, 0);
  t.mock.timers.tick(36_000);
  await submission;
  assert.equal(workbench.element('refresh-approvals').disabled, false);
  assert.match(approvalStatus(workbench), /已同意 2 张/);
});

test('refreshes the official pending list even if an attempted approval result is uncertain', async t => {
  const workbench = fixture(t, { initial: [records[0]], statuses: ['unconfirmed'] });
  await workbench.review();
  await workbench.submit();
  const [recheck] = workbench.calls.at(-1);
  assert.equal(recheck.refresh, true);
  assert.ok(Number.isSafeInteger(recheck.expiresAt));
  assert.equal(workbench.element('approval-rows').children.length, 0);
  assert.match(approvalStatus(workbench), /已移出待办 1 张/);
  assert.equal(workbench.writes, 1);
});

test('an incomplete official refresh does not restore a confirmed card or hide the remaining pending card', async t => {
  const workbench = fixture(t, {
    statuses: ['approved', 'unconfirmed'], after: [records[0]], afterComplete: false,
  });
  await workbench.review();
  await workbench.submit();

  const [remaining] = workbench.element('approval-rows').children;
  assert.equal(remaining.children[0].children[0].value, records[1].id);
  assert.match(approvalStatus(workbench), /已同意 1 张.*读取待办失败 1 张/);
  assert.equal(workbench.element('approval-agree').disabled, true);
});

const rejectionLeave = { formType: 'PROCESSLEAVEFORM', localizedTitle: 'Leave request Form',
  EmpName: '测试请假人', LeaveName: '调休假Transfer Leave', StartDate: '2026-12-07', StartTime: '09:00',
  EndDate: '2026-12-07', EndTime: '10:00', ProcessId: 'leave-process', WorkItemId: 316, ApproveState: 'ACTIVE' };
const rejectionPunch = { formType: 'ExceptionHandlingprocess', localizedTitle: 'Exception application form',
  newWorkflow: true, subFormCount: 2, CreateEmpName: '测试补卡人', FormNumber: 'fixture-punch',
  ProcessId: 'punch-process', WorkItemId: 'punch-group', PriIdInfos: 'punch-one,punch-two', ApproveState: 'ACTIVE' };
const rejectionCancellation = { formType: 'PROCESSCANCELFORM', localizedTitle: 'Leave Cancellation Request Form',
  EmpName: '测试销假人', BeginDate: '2026-12-07', BeginTime: '09:00', EndDate: '2026-12-07', EndTime: '10:00',
  ProcessId: 'cancel-process', WorkItemId: 'cancel-work', ApproveState: 'ACTIVE', Remark: '测试销假说明' };
const rejectionRows = [rejectionLeave, rejectionPunch, rejectionCancellation];
const signedRow = (WorkItemId, Comment = '不同意') => ({ WorkItemId, Comment, SignType: 'R', OTType: false,
  OTParams: null, ProcessHisApproversId: null });

test('batch rejection defaults to 不同意 and submits reviewed records through the interface one at a time', async t => {
  const signed = [];
  const events = [];
  const remaining = () => workbench.element('approval-rows').children.map(row => row.children[2].textContent);
  const workbench = fixture(t, { approvalRead({ op }) {
    if (op === 'approval-types') return { ok: true, data: rejectionRows.map(row => row.formType) };
    assert.equal(op, 'approval-pending');
    const detail = rejectionRows.slice(signed.length);
    events.push(`pending-${signed.length}`);
    return { ok: true, data: { count: detail.length, detail } };
  }, nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: {
      workflows: [{ FormType: rejectionPunch.formType, IsUseNewWorkflow: true }], approveOpinionMode: '0',
    } };
    assert.equal(request.route, '/v1/Approve/SignOffEmployeeFormRequest');
    signed.push({ remaining: remaining(), params: request.params });
    events.push(`signed-${signed.length}`);
    return { ok: true };
  } });

  await workbench.review('reject');
  assert.equal(workbench.element('approval-opinion').value, '不同意');
  assert.equal(workbench.element('approval-opinion').readOnly, false);
  assert.deepEqual(signed, []);
  await workbench.submit();

  assert.deepEqual(signed, [
    { remaining: ['测试请假人', '测试补卡人', '测试销假人'], params: {
      SignFormInfosByNewWorkFlow: null, SignFormInfosByOldWorkFlow: [signedRow(316)],
    } },
    { remaining: ['测试补卡人', '测试销假人'], params: {
      SignFormInfosByNewWorkFlow: ['punch-one', 'punch-two'].map(id => signedRow(id)), SignFormInfosByOldWorkFlow: null,
    } },
    { remaining: ['测试销假人'], params: {
      SignFormInfosByNewWorkFlow: null, SignFormInfosByOldWorkFlow: [signedRow('cancel-work')],
    } },
  ]);
  assert.deepEqual(events, ['pending-0', 'pending-0', 'signed-1', 'signed-2', 'signed-3', 'pending-3']);
  assert.deepEqual(remaining(), []);
  assert.match(approvalStatus(workbench), /已驳回 3 张/);
  assert.equal(workbench.writes, 0);
});

test('single rejection previews only the clicked row and sends the edited opinion after confirmation', async t => {
  const signed = [];
  const opinion = '请补充说明后再提交';
  const workbench = fixture(t, { approvalRead({ op }) {
    if (op === 'approval-types') return { ok: true, data: [rejectionLeave.formType, rejectionCancellation.formType] };
    assert.equal(op, 'approval-pending');
    const detail = signed.length ? [rejectionLeave] : [rejectionLeave, rejectionCancellation];
    return { ok: true, data: { count: detail.length, detail } };
  }, nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: { workflows: [], approveOpinionMode: '0' } };
    assert.equal(request.route, '/v1/Approve/SignOffEmployeeFormRequest');
    signed.push(...request.params.SignFormInfosByOldWorkFlow);
    return { ok: true };
  } });
  await workbench.element('refresh-approvals').emit('click');
  const rows = workbench.element('approval-rows');
  const cancellation = rows.children.find(row => row.children[2].textContent === '测试销假人');
  const [, reject] = cancellation.children.at(-1).children[0]?.children ?? [];
  assert.equal(reject?.textContent, '驳回');

  await reject.emit('click');
  assert.equal(workbench.element('approval-action-title').textContent, '核对驳回');
  assert.equal(workbench.element('approval-confirm').textContent, '确认驳回');
  const [preview] = workbench.element('approval-preview').children;
  assert.equal(workbench.element('approval-preview').children.length, 1);
  assert.match(preview.textContent, /测试销假人/);
  const input = workbench.element('approval-opinion');
  assert.equal(input.value, '不同意');
  assert.equal(input.readOnly, false);
  input.value = opinion;
  assert.deepEqual(signed, []);

  await workbench.submit();
  assert.deepEqual(signed, [signedRow('cancel-work', opinion)]);
  assert.deepEqual(rows.children.map(row => row.children[2].textContent), ['测试请假人']);
  assert.match(approvalStatus(workbench), /已驳回 1 张/);
});

test('uses the edited rejection opinion and confirms a lost receipt through rejection history without resending', async t => {
  const opinion = '请补充说明后再提交';
  const signed = [];
  const workbench = fixture(t, { approvalRead({ op }) {
    if (op === 'approval-types') return { ok: true, data: [rejectionCancellation.formType] };
    const detail = op === 'approval-rejection-history' ? [{ ...rejectionCancellation, ApproveState: 'REJECT' }] :
      (op === 'approval-pending' && !signed.length ? [rejectionCancellation] : []);
    return { ok: true, data: { count: detail.length, detail } };
  }, nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: { workflows: [], approveOpinionMode: '0' } };
    assert.equal(request.route, '/v1/Approve/SignOffEmployeeFormRequest');
    signed.push(request.params.SignFormInfosByOldWorkFlow[0]);
    return { error: 'REQUEST_FAILED', submissionAttempted: true };
  } });

  await workbench.review('reject');
  workbench.element('approval-opinion').value = opinion;
  await workbench.submit();

  assert.deepEqual(signed, [signedRow('cancel-work', opinion)]);
  assert.equal(workbench.apiCalls.filter(call => call.op === 'approval-rejection-history').length, 1);
  assert.equal(workbench.apiCalls.filter(call => call.op === 'approval-history').length, 0);
  assert.equal(workbench.writes, 0);
  assert.equal(workbench.element('approval-rows').children.length, 0);
  assert.match(approvalStatus(workbench), /已驳回 1 张/);
});

test('leaves a cancellation pending when rejection cannot bind an official work item', async t => {
  const title = 'Leave Cancellation Request Form';
  const applicant = '测试销假人';
  const period = '2026-12-07 09:00 至 2026-12-07 10:00';
  const initial = [{ id: JSON.stringify([title, applicant, '', period]), title, applicant, period }];
  let nativeCalls = 0;
  const workbench = fixture(t, { initial, after: initial, nativeResponse() {
    nativeCalls++;
    return { error: 'INVALID_REQUEST', submissionAttempted: false };
  } });

  await workbench.review('reject');
  await workbench.submit();

  assert.equal(nativeCalls, 0);
  assert.equal(workbench.writes, 0);
  assert.ok(workbench.calls.every(([command]) => !command?.ids));
  assert.equal(workbench.element('approval-rows').children.length, 1);
  assert.match(approvalStatus(workbench), /未提交/);
});

test('uses the native approval interface for ordinary leaves and stops after an unverified write', async t => {
  const title = 'Leave request Form - 调休假Transfer Leave';
  const period = '2026-12-01 09:00 至 2026-12-01 10:00';
  const ordinary = ['模拟一', '模拟二'].map(applicant => ({
    title, applicant, period, id: JSON.stringify([title, applicant, '', period]),
  }));
  const nativeRows = ordinary.map(({ applicant }, index) => ({
    formType: 'PROCESSLEAVEFORM', EmpName: applicant, LeaveName: '调休假Transfer Leave',
    WorkItemId: 'task-' + index, ProcessId: 'process-' + index, ApproveState: 'ACTIVE',
    StartDate: '2026-12-01', StartTime: '09:00', EndDate: '2026-12-01', EndTime: '10:00',
  }));
  const signCalls = [];
  const workbench = fixture(t, { initial: ordinary, after: ordinary, nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: {
      workflows: [], isNewWorkflow: false, leaveTitle: 'Leave request Form', approveOpinionMode: '1',
    } };
    if (request.route.endsWith('GetUsingAuthorizedForms')) return { ok: true, data: [{ Type: 'PROCESSLEAVEFORM' }] };
    if (request.route.endsWith('GetDirectorToBeSingnedFormsHeadInfo')) {
      if (!signCalls.length) assert.match(approvalStatus(workbench), /核对官方待办/);
      return { ok: true, data: { count: 2, detail: nativeRows } };
    }
    if (request.route.endsWith('GetDirectorSignedHistoryFormsHeadInfo')) {
      assert.equal(signCalls.length, 1);
      assert.match(approvalStatus(workbench), /回查审批结果|自动核对审批结果/);
      return { ok: true, data: { count: 0, detail: [] } };
    }
    if (request.route.endsWith('SignOffEmployeeFormRequest')) {
      assert.match(approvalStatus(workbench), /提交同意/);
      signCalls.push(request);
      return { ok: false, error: 'REQUEST_FAILED', submissionAttempted: true };
    }
    assert.fail('Unexpected native request');
  } });
  await workbench.review();
  await workbench.submit();
  assert.equal(workbench.writes, 0);
  assert.equal(signCalls.length, 1);
  assert.equal(signCalls[0].params.SignFormInfosByOldWorkFlow[0].WorkItemId, 'task-0');
  assert.match(approvalStatus(workbench), /仍在待办 1 张.*未提交 1 张/);
});

test('continues after the official history page verifies the exact native work item the search did not return', async t => {
  const title = 'Leave request Form - 法定年假Annual Leave';
  const period = '2026-12-07 09:00 至 2026-12-07 12:00';
  const applicant = '模拟申请人';
  const record = { id: JSON.stringify([title, applicant, '', period]), title, applicant, period };
  const nativeRecord = {
    formType: 'PROCESSLEAVEFORM', EmpName: applicant, LeaveName: '法定年假Annual Leave',
    WorkItemId: 'annual-task', ProcessId: 'annual-process', ApproveState: 'ACTIVE',
    StartDate: '2026-12-07', StartTime: '09:00', EndDate: '2026-12-07', EndTime: '12:00',
  };
  let nativeWrites = 0;
  const workbench = fixture(t, { initial: [record, records[1]], statuses: ['approved'],
    recheckResponses: [{ ok: true, approved: true, items: [records[1]], complete: true }], nativeResponse(request) {
      if (request.operation === 'settings') return { ok: true, data: {
        workflows: [], isNewWorkflow: false, leaveTitle: 'Leave request Form', approveOpinionMode: '1',
      } };
      if (request.route.endsWith('GetUsingAuthorizedForms')) return { ok: true, data: [{ Type: 'PROCESSLEAVEFORM' }] };
      if (request.route.endsWith('GetDirectorToBeSingnedFormsHeadInfo')) return { ok: true, data: nativeWrites
        ? { count: 0, detail: [] } : { count: 1, detail: [nativeRecord] } };
      if (request.route.endsWith('GetDirectorSignedHistoryFormsHeadInfo')) return { ok: true, data: { count: 0, detail: [] } };
      if (request.route.endsWith('SignOffEmployeeFormRequest')) {
        nativeWrites++;
        return { ok: false, error: 'REQUEST_FAILED', submissionAttempted: true };
      }
      assert.fail('Unexpected native request');
    } });
  await workbench.review();
  await workbench.submit();
  assert.equal(nativeWrites, 1);
  const verification = workbench.calls.flat().find(command => command.verifyId === record.id);
  assert.deepEqual(verification?.target, { processId: 'annual-process', workItemId: 'annual-task' });
  assert.equal(workbench.writes, 1);
  assert.match(approvalStatus(workbench), /已同意 2 张/);
});

test('signs ordinary leave through Chromium argument conversion and refreshes Pending at batch end', async t => {
  const formType = 'PROCESSLEAVEFORM';
  const title = 'Leave request Form - 调休假Transfer Leave';
  const period = '2026-12-01 09:00 至 2026-12-01 10:00';
  const applicant = '模拟测试';
  const record = { title, applicant, period, id: JSON.stringify([title, applicant, '', period]) };
  const row = {
    formType, EmpName: applicant, LeaveName: '调休假Transfer Leave',
    WorkItemId: 'task-1', ProcessId: 'process-1', ApproveState: 'ACTIVE',
    StartDate: '2026-12-01', StartTime: '09:00', EndDate: '2026-12-01', EndTime: '10:00',
  };
  const pendingRoute = '/v5.2/Approve/GetDirectorToBeSingnedFormsHeadInfo';
  const signRoute = '/v1/Approve/SignOffEmployeeFormRequest';
  const posts = [];
  const signed = [];
  const ajax = {
    preprocess: () => '/api/mobileCloud/api/',
    get: () => [{ Type: formType }],
    post(route, params) {
      posts.push(route);
      if (route === signRoute) signed.push(structuredClone(params));
      if (route === pendingRoute) return signed.length ? { count: 0 } : { count: 1, detail: [row] };
    },
  };
  const requireModule = { c: Object.fromEntries(Object.entries({
    './node_modules/@gaiaworks/walle/src/js/ajax.js': ajax,
    './node_modules/@gaiaworks/walle/src/js/i18n.js': { t: () => 'Leave request Form' },
    './src/global.js': { companyCode: tenant.companyCode, cloudConfig: { verEight: {} }, formConfigParams: { ConFormApproveOp: '1' } },
  }).map(([key, value]) => [key, { exports: { default: value } }])) };
  const queue = [];
  queue.push = ([, entries]) => Object.values(entries)[0](null, null, requireModule);
  const context = vm.createContext({
    window: { webpackJsonp: queue }, crypto: { randomUUID: () => 'approval-fixture' },
    location: { origin: 'https://feishu30.gaiaworkforce.com', pathname: '/', hash: '#/work' },
  });
  const workbench = fixture(t, { initial: [record], statuses: ['unconfirmed'],
    runNative: (func, argument) => vm.runInContext(`(${func.toString()})`, context)(argument, tenant.companyCode),
  });

  await workbench.review();
  await workbench.submit();

  assert.deepEqual(posts, [pendingRoute, signRoute]);
  assert.deepEqual(workbench.calls.at(-1), [{ refresh: true }]);
  assert.deepEqual(signed, [{ SignFormInfosByNewWorkFlow: null, SignFormInfosByOldWorkFlow: [{
    WorkItemId: 'task-1', SignType: 'A', Comment: '同意', OTType: false, OTParams: null, ProcessHisApproversId: null,
  }] }]);
  assert.equal(workbench.writes, 0);
  assert.equal(workbench.element('approval-rows').children.length, 0);
  assert.match(approvalStatus(workbench), /已同意 1 张/);
});

test('submits the reviewed leave through the official page if local validation prevented the sign request', async t => {
  const title = 'Leave request Form - 调休假Transfer Leave';
  const period = '2026-12-01 09:00 至 2026-12-01 10:00';
  const applicant = '模拟测试';
  const record = { title, applicant, period, reason: '其他', id: JSON.stringify([title, applicant, '', period]) };
  const row = { formType: 'PROCESSLEAVEFORM', EmpName: applicant, Reason: '其他', LeaveName: '调休假Transfer Leave',
    WorkItemId: 'task=opaque', ProcessId: 'process', ApproveState: 'ACTIVE',
    StartDate: '2026-12-01', StartTime: '09:00', EndDate: '2026-12-01', EndTime: '10:00' };
  let attempted = 0;
  const workbench = fixture(t, { initial: [record], statuses: ['approved'], nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: {
      workflows: [], isNewWorkflow: false, leaveTitle: 'Leave request Form', approveOpinionMode: '1',
    } };
    if (request.route.endsWith('GetUsingAuthorizedForms')) return { ok: true, data: [{ Type: 'PROCESSLEAVEFORM' }] };
    if (request.route.endsWith('GetDirectorToBeSingnedFormsHeadInfo')) return { ok: true, data: { count: 1, detail: [row] } };
    if (request.route.endsWith('SignOffEmployeeFormRequest')) {
      attempted++;
      return { ok: false, error: 'INVALID_REQUEST', submissionAttempted: false };
    }
    assert.fail('Unexpected native request');
  } });
  await workbench.review();
  await workbench.submit();

  assert.equal(attempted, 1);
  assert.equal(workbench.writes, 1);
  const [{ expiresAt, ...official }] = workbench.calls.find(([command]) => command?.submit === true);
  assert.ok(expiresAt > Date.now());
  assert.deepEqual(official, { ids: [record.id], reviewed: record, decision: 'agree', opinion: '同意',
    submit: true, deferVerification: true });
  assert.equal(workbench.element('approval-rows').children.length, 0);
  assert.match(approvalStatus(workbench), /已同意 1 张/);
});

test('a native approval timeout during preflight reports not submitted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const title = 'Leave request Form - 调休假Transfer Leave';
  const period = '2026-12-01 09:00 至 2026-12-01 10:00';
  const applicant = '模拟测试';
  const record = { title, applicant, period, id: JSON.stringify([title, applicant, '', period]) };
  let start;
  const reachedRead = new Promise(resolve => { start = resolve; });
  const workbench = fixture(t, { initial: [record], nativeResponse(request) {
    assert.equal(request.operation, 'settings');
    start();
    return new Promise(() => {});
  } });
  await workbench.review();
  const submission = workbench.submit();
  await reachedRead;
  t.mock.timers.tick(61_000);
  await submission;
  assert.match(approvalStatus(workbench), /未提交 1 张/);
  assert.doesNotMatch(approvalStatus(workbench), /待核实 1 张/);
  assert.equal(workbench.element('refresh-approvals').disabled, false);
});

test('processed tab merges signed pages without actions, excludes last month and reads the punch clock', async t => {
  const formType = 'ExceptionHandlingprocess';
  const punch = { formType, ProcessId: 'P1', WorkItemId: 'W1', EmpName: '测试申请人',
    ExceptionName: '迟到', localizedTitle: '异常申请单', ExceptionDate: '2025-12-30', ApplyDTM: '2025-12-31',
    ApproveState: 'ACTIVE', ReasonDetail: '漏打卡补卡' };
  const workbench = fixture(t, { approvalRead({ op, page }) {
    if (op === 'approval-types') return { ok: true, data: [formType] };
    if (op === 'monthly-detail') return { ok: true, data: { formDetail: { data: [{ ...punch, ModifiedPunchTime: '09:00' }] } } };
    if (op === 'monthly-approved') return { ok: true, data: { count: 2, detail: [page === 1 ? punch :
      { ...punch, WorkItemId: 'W2', ApproveDTM: '2000-01-01 08:00' }] } };
    if (op === 'monthly-rejected') return { ok: true, data: { count: 1, detail: [
      { ...punch, WorkItemId: 'W3', ApproveState: 'REJECT', ModifiedPunchTime: '18:00' }] } };
    return { ok: true, data: { count: 0, detail: [] } };
  } });
  await workbench.element('processed-tab').emit('click');
  assert.equal(workbench.apiCalls.filter(call => call.page === 2).length, 1);
  assert.equal(workbench.element('processed-count').textContent, '本月已处理 2 张');
  const rows = workbench.element('processed-rows').children;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].children.map(cell => cell.textContent),
    ['测试申请人', '异常申请单 - 迟到', '2025-12-30 09:00', '漏打卡补卡', '通过']);
  assert.equal(rows[1].children[4].textContent, '驳回');
  assert.equal(rows[1].children[2].textContent, '2025-12-30 18:00');
  assert.equal(workbench.element('pending-panel').hidden, true);
  await workbench.element('pending-tab').emit('click');
  assert.equal(workbench.element('processed-panel').hidden, true);
  assert.equal(workbench.element('processed-rows').children.length, 0);
  assert.equal(workbench.writes, 0);
});

test('processed leave with a missing list description keeps both decisions and fills available details', async t => {
  const header = { ...rejectionLeave, IsShowReasonDetail: 'Y', ApplyDTM: 1 };
  const w = fixture(t, { approvalRead({ op, workItemId }) {
    if (op === 'approval-types') return { ok: true, data: [header.formType] };
    if (op === 'monthly-detail') {
      const formDetail = workItemId === 'blank' ? { ReasonDetail: '' } :
        workItemId === 'missing' ? {} : { List: [{ Detail: [{ ReasonDetail: '补充说明' }] }] };
      return { ok: true, data: { formDetail } };
    }
    const ids = op === 'monthly-approved' ? ['blank', 'missing'] : ['filled'];
    return { ok: true, data: { count: ids.length, detail: ids.map(WorkItemId => ({ ...header, WorkItemId })) } };
  } });
  await w.element('processed-tab').emit('click');
  assert.equal(approvalStatus(w), '');
  assert.equal(w.element('processed-count').textContent, '本月已处理 3 张');
  assert.deepEqual(w.element('processed-rows').children.map(row => row.children.slice(3).map(cell => cell.textContent)),
    [['—', '通过'], ['—', '通过'], ['补充说明', '驳回']]);
  assert.equal(w.writes, 0);
});

function historyFixture(t, intercept) {
  let approver = 'self';
  const workbench = fixture(t, { async approvalRead(command) {
    const { op, page } = command;
    if (op === 'approval-types') return { ok: true, data: ['Others'] };
    if (op === 'monthly-context') return { ok: true, approver };
    if (op !== 'monthly-approved') return { ok: true, approver, data: { count: 0, detail: [] } };
    const result = { ok: true, approver, data: { count: 3, detail: [{ formType: 'SHIFT', ProcessId: 'P',
      WorkItemId: 'W' + page, ApplyDTM: 1, EmpName: approver + page }] } };
    return (await intercept?.(page)) ?? result;
  } });
  return {
    ...workbench, rows: workbench.element('processed-rows'), count: workbench.element('processed-count'),
    pages: () => workbench.apiCalls.filter(c => c.op === 'monthly-approved').map(c => c.page),
    switchAccount() { approver = 'other'; },
  };
}

test('processed history renders immediately, automatically follows the cursor and keeps rows on return', async t => {
  const gate = Promise.withResolvers();
  const w = historyFixture(t, page => page === 2 ? gate.promise : undefined);
  const loading = w.element('processed-tab').emit('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(w.pages(), [1, 2]);
  assert.equal(w.rows.children.length, 1);
  assert.match(w.count.textContent, /已加载 1 张.*后台/);
  assert.equal(w.element('refresh-approvals').disabled, false);
  await w.returnToWorkbench();
  assert.deepEqual(w.pages(), [1, 2]);
  gate.resolve();
  await loading;
  assert.deepEqual(w.pages(), [1, 2, 3]);
  assert.equal(w.rows.children.length, 3);
  assert.equal(w.count.textContent, '本月已处理 3 张');
  await w.returnToWorkbench();
  assert.deepEqual(w.pages(), [1, 2, 3]);
  w.switchAccount();
  await w.returnToWorkbench();
  assert.deepEqual(w.rows.children.map(row => row.children[0].textContent), ['other1', 'other2', 'other3']);
  assert.deepEqual(w.pages(), [1, 2, 3, 1, 2, 3]);
});

test('processed history retries a temporary failure, stops on persistent failure and keeps confirmed pages', async t => {
  let offline = true;
  const w = historyFixture(t, page => page === 2 && offline ? { error: 'UNAVAILABLE' } : undefined);
  await w.element('processed-tab').emit('click');
  assert.deepEqual(w.pages(), [1, 2, 2]);
  assert.equal(w.rows.children.length, 1);
  assert.match(approvalStatus(w), /刷新已处理/);
  assert.doesNotMatch(w.count.textContent, /正在|已处理/);
  offline = false;
  await w.element('refresh-approvals').emit('click');
  assert.deepEqual(w.pages(), [1, 2, 2, 1, 2, 3]);
  assert.equal(w.rows.children.length, 3);
});

test('processed history ignores late responses after refresh or switching back to pending', async t => {
  let gate = Promise.withResolvers();
  const w = historyFixture(t, page => page === 2 ? gate?.promise : undefined);
  const first = w.element('processed-tab').emit('click');
  await new Promise(resolve => setImmediate(resolve));
  const stale = gate;
  gate = null;
  await w.element('refresh-approvals').emit('click');
  stale.resolve({ error: 'LOGIN_REQUIRED' });
  await first;
  assert.deepEqual(w.pages(), [1, 2, 1, 2, 3]);
  assert.equal(w.rows.children.length, 3);
  gate = Promise.withResolvers();
  const loading = w.element('refresh-approvals').emit('click');
  await new Promise(resolve => setImmediate(resolve));
  await w.element('pending-tab').emit('click');
  gate.resolve();
  await loading;
  assert.deepEqual(w.pages(), [1, 2, 1, 2, 3, 1, 2]);
  assert.equal(w.rows.children.length, 0);
  assert.equal(w.count.textContent, '');
  assert.equal(w.element('pending-panel').hidden, false);
});

test('processed history rejects different approvers in the two initial streams', async t => {
  const w = historyFixture(t, page => { if (page === 1) w.switchAccount(); });
  await w.element('processed-tab').emit('click');
  assert.deepEqual(w.pages(), [1]);
  assert.equal(w.rows.children.length, 0);
  assert.match(approvalStatus(w), /账号已变化/);
});

test('processed history clears earlier pages if the approver changes while paging', async t => {
  const w = historyFixture(t, page => { if (page === 2) w.switchAccount(); });
  await w.element('processed-tab').emit('click');
  assert.deepEqual(w.pages(), [1, 2, 3]);
  assert.equal(w.rows.children.length, 0);
  assert.match(approvalStatus(w), /账号已变化/);
});

test('processed history recovers a temporary page failure and merges decisions without replacing earlier rows', async t => {
  let previous;
  const now = new Date();
  const w = fixture(t, { approvalRead({ op, page }) {
    if (op === 'approval-types') return { ok: true, data: ['Others'] };
    const rejected = op === 'monthly-rejected';
    const day = rejected ? 1 : 4 - page;
    if (page === 2 && !previous) {
      previous = [...w.element('processed-rows').children];
      return { error: 'UNAVAILABLE' };
    }
    return { ok: true, approver: 'self', data: { count: rejected ? 1 : 2, detail: [{
      formType: 'SHIFT', ProcessId: 'P', WorkItemId: 'W' + day, EmpName: 'day' + day, ApplyDTM: 1,
      ApproveDTM: new Date(now.getFullYear(), now.getMonth(), day).getTime(),
    }] } };
  } });
  await w.element('processed-tab').emit('click');
  const rows = w.element('processed-rows').children;
  assert.deepEqual(rows.map(row => row.children[0].textContent), ['day3', 'day2', 'day1']);
  assert.equal(rows[0], previous[0]);
  assert.equal(rows[2], previous[1]);
  assert.equal(w.element('processed-count').textContent, '本月已处理 3 张');
  assert.equal(w.writes, 0);
});

function flaggedQueue(t) {
  const leave = (id, date, description) => ({ ...rejectionLeave, WorkItemId: id, ProcessId: 'leave-' + id,
    EmpName: '申请人' + id, StartDate: date, EndDate: date, IsShowReasonDetail: 'Y', ReasonDetail: description });
  const rows = [leave(1, '2026-12-31', '出行'), leave(2, '2026-12-07', '   '), leave(3, '2026-12-31', null),
    leave(4, '2026-12-07', '有说明'), leave(5, '2026-12-07', undefined), rejectionCancellation];
  const signed = [];
  const workbench = fixture(t, { approvalRead({ op, workItemId }) {
    if (op === 'approval-types') return { ok: true, data: [rejectionLeave.formType, rejectionCancellation.formType] };
    if (op === 'approval-detail') return { ok: true, data: { formDetail: {
      ReasonDetail: rows[Number(workItemId) - 1].ReasonDetail,
    } } };
    assert.equal(op, 'approval-pending');
    const detail = rows.filter(r => !signed.some(s => s.WorkItemId === r.WorkItemId));
    return { ok: true, data: { count: detail.length, detail } };
  }, nativeResponse(request) {
    if (request.operation === 'settings') return { ok: true, data: { workflows: [], approveOpinionMode: '0' } };
    signed.push(...request.params.SignFormInfosByOldWorkFlow);
    return { ok: true };
  } });
  return { workbench, rows, signed };
}

test('one-click rejection lists marked leave only once, preserves opt-outs and accepts an edited opinion', async t => {
  const { workbench, signed } = flaggedQueue(t);
  const ui = workbench.element;
  await ui('refresh-approvals').emit('click');
  const rows = ui('approval-rows').children;
  assert.equal(rows.length, 6);
  assert.equal(rows[0].className, 'approval-holiday-row');
  assert.equal(rows[1].className, 'approval-blank-row');
  assert.equal(rows[2].className, 'approval-holiday-row');
  assert.equal(rows[2].children[5].textContent, '说明为空');
  assert.equal(ui('approval-flagged').textContent, '一键驳回（3）');
  await ui('approval-flagged').emit('click');
  assert.match(ui('approval-preview-count').textContent, /其中 1 张同时/);
  assert.equal(ui('approval-opinion').value, '不同意');
  await ui('approval-dismiss').emit('click');
  assert.deepEqual(signed, []);
  await ui('approval-flagged').emit('click');
  const checks = ui('approval-preview').children.map(line => line.children[0].children[0]);
  assert.equal(checks.length, 3);
  assert.ok(checks.every(c => c.checked));
  for (const c of checks) { c.checked = false; await c.emit('change'); }
  assert.equal(ui('approval-confirm').disabled, true);
  await workbench.submit();
  assert.deepEqual(signed, []);
  for (const c of [checks[1], checks[2]]) { c.checked = true; await c.emit('change'); }
  ui('approval-opinion').value = '请补充说明';
  await workbench.submit();
  assert.deepEqual(signed, [signedRow(2, '请补充说明'), signedRow(3, '请补充说明')]);
  assert.equal(ui('approval-flagged').textContent, '一键驳回（1）');
});

test('one-click rejection stops before writing if an empty reason has since been filled in', async t => {
  const { workbench, rows, signed } = flaggedQueue(t);
  const ui = workbench.element;
  await ui('refresh-approvals').emit('click');
  await ui('approval-flagged').emit('click');
  rows[1].ReasonDetail = '新说明';
  await workbench.submit();
  assert.deepEqual(signed, []);
  assert.match(ui('approval-notice').textContent, /单据已变化/);
});
