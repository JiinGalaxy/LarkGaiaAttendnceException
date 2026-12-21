import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import * as approvals from '../approval-page.mjs';
const { prepareApprovalBatch, readApprovalQueue } = approvals;

function fixture({ empty = false, counted = true, boxes = true, otherSelected = false, title = '调休申请',
  paginated = false, footer = false, initialRoute = '#/work', formCount, compactPaginated = false, leaveFields = [] } = {}) {
  let route = initialRoute;
  let time = 0;
  let selectedTab = 'approved';
  let note;
  let finalClicks = 0;
  const boxClicks = [];
  let pageCount = paginated || formCount ? 1 : 2;
  const node = (innerText = '', props = {}) => ({ innerText, getClientRects: () => [{}], ...props });
  const pending = { ...node(counted ? `Pending (${empty ? 0 : 2})` : 'Pending'),
    get classList() { return selectedTab === 'pending' ? ['selected'] : []; },
    click() { selectedTab = 'pending'; },
  };
  const approved = node('Approved (6)', { classList: ['selected'] });
  const names = ['王测试', '李测试'];
  const cards = names.map((person, index) => {
    const check = node('', {
      tagName: 'INPUT', checked: otherSelected && index === 1,
      getAttribute: () => null,
      click() { this.checked = true; boxClicks.push(index); },
    });
    return node('', {
      classList: ['state-ACTIVE'],
      querySelector(selector) {
        return selector === '.my-form-list-title' ? node(title) : node('Pending');
      },
      querySelectorAll(selector) {
        if (selector.includes('checkbox')) return boxes ? [check] : [];
        return [['Applicant', person], ['Start Time', '2026-11-30 09:00'], ['End Time', '2026-11-30 10:00'], ...leaveFields]
          .map(([label, value]) => node('', { children: [node(label), node(value)] }));
      },
    });
  });
  const loader = { ...node(), scrollHeight: 200, clientHeight: 100,
    get children() { return footer && pageCount === 2 ? [node('No more data')] : []; },
    set scrollTop(value) { if (value === 200) pageCount = 2; },
  };
  const compactStyles = new Map([['max-height', ['500px', '']]]);
  const compactLoader = { ...node(), scrollHeight: 300, children: [], scrollTop: 0,
    get clientHeight() { return compactStyles.get('overflow-y')?.[0] === 'auto' ? 240 : 300; },
    style: {
      getPropertyValue: name => compactStyles.get(name)?.[0] ?? '',
      getPropertyPriority: name => compactStyles.get(name)?.[1] ?? '',
      setProperty: (name, value, priority) => compactStyles.set(name, [value, priority]),
      removeProperty: name => compactStyles.delete(name),
    },
    dispatchEvent(event) {
      if (compactPaginated && event.type === 'scroll' && this.clientHeight < this.scrollHeight && this.scrollTop > 0) pageCount = 2;
    },
  };
  const page = node('', {
    querySelector(selector) {
      if (selector.includes('empty')) return empty ? node('No Request for your approval') : null;
      if (selector === '.gui-infinite-loader') return formCount ? compactLoader : paginated ? loader : null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector.includes('approve-state-tabs')) return [pending, approved];
      if (selectedTab === 'approved' && selector === '.my-form-list') return [];
      if (selectedTab === 'approved') throw new Error('Approved cards must not be read');
      if (selector === '.form-total-count') {
        if (!formCount || time < (formCount.delay ?? 0)) return [];
        const { total } = formCount;
        const loaded = compactPaginated ? pageCount : formCount.loaded;
        return [node(`Total ${total} forms, have been loaded\n ${loaded}\n forms`, {
          querySelectorAll: key => key === '.form-total-loaded' ? [node(String(loaded))] : [],
        })];
      }
      if (selector === '.my-form-list') return empty ? [] : cards.slice(0, pageCount);
      return [node('Agree', { click() { finalClicks++; } })];
    },
    prepend(element) { note = element.textContent; },
  });
  const ctx = vm.createContext({
    document: {
      querySelector: () => route === '#/approval' ? page : null,
      createElement: () => ({ style: {}, setAttribute() {} }),
      getElementById: () => null,
    },
    location: { origin: 'https://feishu30.gaiaworkforce.com', pathname: '/',
      get hash() { return route; }, set hash(value) { route = value; } },
    Date: class extends Date { static now() { return time; } },
    Event,
    setTimeout(callback, delay) { time += delay; queueMicrotask(callback); },
  });
  const isolated = func => vm.runInContext(`(${func.toString()})`, ctx);
  return { compactStyles, read: () => isolated(readApprovalQueue)(), prepare: params => isolated(prepareApprovalBatch)(params),
    submit: params => {
      assert.equal(typeof approvals.submitApprovalBatch, 'function');
      return isolated(approvals.submitApprovalBatch)({ ...params, submit: true });
    },
    get route() { return route; }, get note() { return note; }, get finalClicks() { return finalClicks; }, boxClicks };
}

test('recognizes a settled pending empty result and restores the previous route', async () => {
  const page = fixture({ empty: true });
  const result = await page.read();
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 0);
  assert.equal(result.complete, true);
  assert.equal(page.route, '#/work');
});

test('lists only pending approval cards and selects exactly the staged IDs', async () => {
  const page = fixture();
  const queue = await page.read();
  assert.equal(queue.complete, true);
  assert.equal(queue.items.length, 2);
  assert.equal(queue.items[0].applicant, '王测试');
  assert.match(queue.items[0].period, /2026-11-30 09:00/);
  const result = await page.prepare({ ids: [queue.items[0].id], decision: 'agree', opinion: '已核对' });
  assert.equal(result.ok, true);
  assert.equal(result.selectionReady, true);
  assert.equal(result.opinionReady, false);
  assert.deepEqual(page.boxClicks, [0]);
  assert.equal(page.finalClicks, 0);
  assert.match(page.note, /已核对/);
  assert.equal(page.route, '#/approval');
});

test('provides a manual review for uncounted or unverified selection controls', async () => {
  for (const options of [{ counted: false }, { boxes: false }, { otherSelected: true }]) {
    const page = fixture(options);
    const queue = await page.read();
    assert.equal(queue.complete, options.counted !== false);
    const result = await page.prepare({ ids: [queue.items[0].id], decision: 'reject', opinion: '' });
    assert.equal(result.ok, true);
    assert.equal(result.selectionReady, false);
    assert.equal(page.boxClicks.length, 0);
    assert.equal(page.finalClicks, 0);
    assert.match(page.note, /驳回/);
  }
});
test('leaves an open official leave draft in place before reading or staging', async () => {
  const page = fixture({ initialRoute: '#/request-leave?draft=1' });
  assert.equal((await page.read()).error, 'DRAFT_OPEN');
  const stage = await page.prepare({ ids: ['test'], decision: 'agree', opinion: '' });
  assert.equal(stage.error, 'DRAFT_OPEN');
  assert.equal(page.route, '#/request-leave?draft=1');
  assert.equal(page.boxClicks.length, 0);
});

test('reads further pages without a count and only claims completeness with an explicit footer', async () => {
  for (const footer of [true, false]) {
    const queue = await fixture({ counted: false, paginated: true, footer }).read();
    assert.equal(queue.ok, true);
    assert.equal(queue.items.length, 2);
    assert.equal(queue.complete, footer);
  }
});

test('reads the official total for a non-scrolling singleton even when the summary arrives after its card', async () => {
  const queue = await fixture({ counted: false, formCount: { total: 1, loaded: 1, delay: 300 } }).read();
  assert.equal(queue.ok, true);
  assert.equal(queue.items.length, 1);
  assert.equal(queue.total, 1);
  assert.equal(queue.complete, true);
});

test('loads the remaining pending cards when the first page fits without a scrollbar', async () => {
  const page = fixture({ counted: false, formCount: { total: 2 }, compactPaginated: true });
  const queue = await page.read();
  assert.equal(queue.complete, true);
  assert.equal(queue.total, 2);
  assert.deepEqual(Array.from(queue.items, item => item.applicant), ['王测试', '李测试']);
  assert.deepEqual([...page.compactStyles], [['max-height', ['500px', '']]]);
  assert.equal(page.finalClicks, 0);
});

test('keeps controls unverified when the official total or loaded count differs from visible cards', async () => {
  for (const formCount of [{ total: 2, loaded: 1 }, { total: 2, loaded: 2 }]) {
    const queue = await fixture({ counted: false, formCount }).read();
    assert.equal(queue.items.length, 1);
    assert.equal(queue.total, 2);
    assert.equal(queue.complete, false);
  }
});

test('an empty leave description is distinct from a missing field on the official page', async () => {
  const title = 'Leave request Form - 调休假Transfer Leave';
  const empty = await fixture({ title, leaveFields: [['Detailed Description:', '  ']] }).read();
  const missing = await fixture({ title }).read();
  assert.equal(empty.items[0].description, '');
  assert.equal(missing.items[0].description, undefined);
});

test('reads the submitted reason and preserves line breaks in the detailed description', async () => {
  for (const [reason, description] of [['Reason:', 'Detailed Description:'], ['请假原因：', '详细说明：']]) {
    const queue = await fixture({ leaveFields: [[reason, '其他'], [description, '第一行\n第二行']] }).read();
    assert.equal(queue.items[0].reason, '其他');
    assert.equal(queue.items[0].description, '第一行\n第二行');
  }
});

test('a submit command with no verified official controls leaves the selected request unsubmitted', async () => {
  const page = fixture();
  const { items } = await page.read();
  const result = await page.submit({ ids: [items[0].id], decision: 'agree', opinion: '已核对' });
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.results, ({ id, status }) => ({ id, status })), [
    { id: items[0].id, status: 'not-submitted' },
  ]);
  assert.equal(page.finalClicks, 0);
});

test('requires a nonempty opinion for a submission even when draft preparation accepts it', async () => {
  const page = fixture();
  const { items } = await page.read();
  const result = await page.submit({ ids: [items[0].id], decision: 'reject', opinion: '  ' });
  assert.equal(result.error, 'INVALID');
  assert.deepEqual(page.boxClicks, []);
  assert.equal(page.finalClicks, 0);
});

function officialBatchFixture({
  count = 2,
  confirmInHistory = true,
  existingSelection = false,
  opinionTitle = '',
  opinionDialogDelay = 0,
  selectedControlDelay = 0,
  hideSelectedSummary = false,
  toggleAllChecked,
  productionLayout = false,
  historyState = 'COMPLETED',
  includeInApprovedFilter = true,
  approvedHistoryCountOffset = 0,
  historyFilterDelay = 0,
  pendingRefreshOnReentry = false,
  initialRoute = '#/work',
  showSuccess = false,
  successMessage = 'Approval successful',
  preexistingSuccess = false,
  successVisibleMs = Infinity,
  unreadablePrehistory = false,
  exceptionForms = false,
  leaveEmptyBatchAfterCommit = false,
  opinionFieldsDelay = 0,
  opinionSizer = false,
  ignoreOpinionInput = false,
  initialOpinion = '',
  missingExceptionTime = false,
  hideDetailApplicant = false,
  detailBackStalls = false,
  chineseDetail = false,
  leaveHistoryDetails = false,
} = {}) {
  let route = initialRoute;
  let currentTab = 'pending';
  let batchOpen = false;
  let dialogOpen = false;
  let dialogReadyAt = 0;
  let selectedAt = 0;
  let now = 0;
  let historyFilter = 'all';
  let historyFilterReadyAt = 0;
  let lastSuccessAt = 0;
  let detailIndex = null;
  const detailVisits = [];
  const pending = Array.from({ length: count }, (_item, index) => index);
  const history = [];
  let stalePending = null;
  const visiblePending = () => stalePending ?? pending;
  const picked = new Set();
  const writes = [];
  const opinions = [];
  const progress = [];
  const approveClicks = [];
  const tabClicks = [];
  const visibleNode = props => Object.defineProperties(
    { getClientRects: () => [{}], getAttribute: () => null }, Object.getOwnPropertyDescriptors(props),
  );
  const tab = (key, name, records) => visibleNode({
    get innerText() {
      return productionLayout ? name : `${name} (${key === 'pending' ? visiblePending().length : records.length})`;
    },
    get classList() { return key === currentTab ? ['selected'] : []; },
    click() {
      if (key === 'pending' && currentTab !== key) stalePending = null;
      if (key === 'approved' && currentTab !== key) historyFilter = 'all';
      currentTab = key;
      tabClicks.push(key);
    },
  });
  const tabs = [tab('pending', 'Pending', pending), tab('approved', 'Approved', history)];
  const card = (index, state = 'ACTIVE') => visibleNode({
    classList: [state],
    querySelector(selector) {
      if (selector === '.my-form-list-title') {
        return { innerText: exceptionForms ? 'Exception application form - 迟到(次)' :
          count === 1 ? 'Leave Cancellation Request Form' : 'Leave request Form' };
      }
      if (selector === '.approve-status') {
        return { innerText: { COMPLETED: 'Approved', ACTIVE: 'Pending', COMPLETING: '审核中', REJECT: 'Rejected' }[state] };
      }
    },
    querySelectorAll(selector) {
      if (selector !== '.form-list-label') return [];
      const fields = exceptionForms ? [
        [chineseDetail ? '申请人姓名' : 'Applicant', `测试${index}`], [chineseDetail ? '发生时间' : 'Date', '2026-11-30'],
      ] :
        [['Applicant', `测试${index}`], ['Start Time', '2026-11-30 09:00'], ['End Time', '2026-11-30 10:00']];
      return fields.map(([name, value]) => visibleNode({ children: [{ innerText: name }, { innerText: value }] }));
    },
    click() {
      if (leaveHistoryDetails && currentTab === 'approved') {
        detailVisits.push(index);
        route = `#/form-detail?requestSource=2&formType=PROCESSLEAVEFORM&processId=proc-${index}&workItemId=item-${index}&isApprove=false`;
        return;
      }
      if (!exceptionForms) return;
      detailIndex = index;
      detailVisits.push(index);
      route = `#/form-detail?formType=ExceptionHandlingprocess&isApprove=true&processId=proc-${index}&workItemId=item-${index}`;
    },
  });
  const pendingCards = pending.map(index => card(index));
  const historyCards = pending.map(index => card(index, historyState));
  const signedCards = pending.map(index => card(index, historyState));
  const unrelatedCard = card(-1, 'COMPLETED');
  const filteredHistory = () => includeInApprovedFilter || history.length === 0 ? history : [-1];
  const displayedHistory = () => historyFilter === 'approved' && now >= historyFilterReadyAt ? filteredHistory() : history;
  const filterClicks = [];
  const nestedFilter = (key, name, records) => visibleNode({
    get innerText() {
      const total = records().length;
      return `${name}(${total && key === 'approved' ? total + approvedHistoryCountOffset : total})`;
    },
    get classList() { return key === historyFilter ? ['active'] : []; },
    click() {
      historyFilter = key;
      historyFilterReadyAt = now + historyFilterDelay;
      filterClicks.push(key);
    },
  });
  const nestedFilters = [nestedFilter('all', 'All', () => history), nestedFilter('approved', 'Approved', filteredHistory)];
  function commit(opinion) {
    writes.push([...picked]);
    lastSuccessAt = now;
    opinions.push(opinion);
    if (pendingRefreshOnReentry) stalePending = [...pending];
    for (const index of picked) {
      pending.splice(pending.indexOf(index), 1);
      if (confirmInHistory) history.push(index);
    }
    batchOpen = leaveEmptyBatchAfterCommit;
    dialogOpen = false;
    picked.clear();
  }
  let capturedOpinion;
  const opinionHint = 'Please update your comments for this action...';
  class TextArea {
    get value() { return this.savedValue; }
    set value(value) { this.savedValue = value; }
  }
  const editor = Object.assign(new TextArea(), visibleNode({ tagName: 'TEXTAREA', maxLength: -1,
    getAttribute: name => name === 'placeholder' ? opinionHint : null,
    dispatchEvent(event) {
      if (!ignoreOpinionInput && event.type === 'input' && event.bubbles) capturedOpinion = this.value;
    },
  }));
  const sizer = visibleNode({
    tagName: 'TEXTAREA',
    get value() { return capturedOpinion ?? ''; },
  });
  const dialog = visibleNode({ querySelectorAll(selector) {
    if (selector === '.dialog-title') return [visibleNode({ innerText: opinionTitle })];
    if (now < dialogReadyAt + opinionFieldsDelay) return [];
    if (selector === '.dialog-bd .dialog-content .gui-textarea textarea') return opinionSizer ? [editor, sizer] : [editor];
    if (selector === '.dialog-bd .dialog-content .gui-textarea textarea[placeholder]') return [editor];
    if (selector === '.dialog-bd .dialog-content .gui-textarea textarea:not([placeholder])') return opinionSizer ? [sizer] : [];
    if (selector === '.dialog-bd .dialog-content .gui-textarea .textarea-counter') {
      return [visibleNode({ innerText: `${capturedOpinion?.trim().length ?? 0}/200` })];
    }
    if (selector === '.dialog-ft button') return [visibleNode({ innerText: 'Approve', click() { commit(capturedOpinion); } })];
    return [];
  } });
  const controls = [
    visibleNode({ innerText: 'Cancel', click() { batchOpen = false; picked.clear(); } }),
    visibleNode({ innerText: 'Approve', click() {
      approveClicks.push([...picked]);
      capturedOpinion = initialOpinion;
      if (opinionTitle) {
        editor.value = initialOpinion;
        dialogOpen = true;
        dialogReadyAt = now + opinionDialogDelay;
      }
      else commit('official default');
    } }),
  ];
  const options = () => pending.map(index => {
    const form = card(index);
    const marker = visibleNode({
      get classList() { return [picked.has(index) ? 'iconfont-tick-circle' : 'iconfont-tick-circle-o']; },
      click() {
        selectedAt = now;
        picked.has(index) ? picked.delete(index) : picked.add(index);
      },
    });
    const children = { '.my-form-list': form, 'span.batch-processing-status': marker };
    return visibleNode({ querySelector: selector => children[selector] ?? null,
      querySelectorAll: selector => children[selector] ? [children[selector]] : [] });
  });
  const allSelected = () => pending.length > 0 && picked.size === pending.length;
  const toggleMarker = visibleNode({
    get classList() {
      const selected = picked.size > 0 && (toggleAllChecked ?? allSelected());
      return ['batch-processing-status', selected ? 'iconfont-tick-circle' : 'iconfont-tick-circle-o'];
    },
  });
  const toggleLabel = visibleNode({
    get innerText() { return allSelected() ? `All(${picked.size})` : `All\nSelected(${picked.size})`; },
  });
  const batch = visibleNode({ querySelectorAll(selector) {
    if (selector === '.batch-processing-options > .batch-processing-option') return options();
    if (selector === '.batch-processing-selected-text') {
      if (allSelected() || (hideSelectedSummary && picked.size > 0)) return [];
      return [visibleNode({ innerText: `Selected(${picked.size})` })];
    }
    if (selector === '.batch-processing-actions .custom-footer .toggle-all > span.batch-processing-status') return [toggleMarker];
    if (selector === '.batch-processing-actions .custom-footer .toggle-all > .batch-processing-toggle-container') return [toggleLabel];
    if (selector === '.batch-processing-actions .custom-footer > span.appearance-BatchProcessing-footer') {
      return picked.size && now - selectedAt < selectedControlDelay ? controls.slice(0, 1) : controls;
    }
    return [];
  } });
  const open = visibleNode({ innerText: 'Batch Processing', click() {
    batchOpen = true;
    if (existingSelection) picked.add(1);
  } });
  const page = visibleNode({
    querySelector(selector) {
      if (unreadablePrehistory && currentTab === 'approved' && !writes.length) return null;
      const records = currentTab === 'pending' ? visiblePending() : displayedHistory();
      return selector === '.empty-title' && records.length === 0
        ? visibleNode({ innerText: 'No Request for your approval' }) : null;
    },
    querySelectorAll(selector) {
      if (selector === '.gui-tabs.approve-state-tabs > .tabs-hd > li') return tabs;
      if (selector === '.gui-tabs.approve-state-tabs li') {
        return productionLayout && currentTab === 'approved'
          ? [...tabs, visibleNode({ innerText: `Approved(${history.length})`, classList: [] })] : tabs;
      }
      if (productionLayout && selector === '.form-total-count' && currentTab === 'pending') {
        const length = visiblePending().length;
        return [visibleNode({ innerText: `Total ${length} forms, have been loaded ${length} forms`,
          querySelectorAll: key => key === '.form-total-loaded' ? [visibleNode({ innerText: String(length) })] : [] })];
      }
      if (productionLayout && selector === '.h5s-form-status.approved > li' && currentTab === 'approved') {
        return nestedFilters;
      }
      if (selector === '.my-form-list') {
        if (currentTab === 'pending') return visiblePending().map(index => pendingCards[index]);
        const loaded = historyFilter === 'approved' && now >= historyFilterReadyAt ? signedCards : historyCards;
        return displayedHistory().map(index => loaded[index] ?? unrelatedCard);
      }
      if (selector === '.gui-batch-processing') return batchOpen ? [batch] : [];
      if (selector === '.batch-operation-button') return !batchOpen && currentTab === 'pending' ? [open] : [];
      return [];
    },
  });
  const successNotice = visibleNode({ innerText: successMessage });
  function detailField(label, value) {
    return visibleNode({ querySelector(selector) {
      if (selector === '.form-label') return { innerText: label };
      if (selector === '.form-field') return { innerText: value };
      return null;
    } });
  }
  const detailPanel = visibleNode({ querySelectorAll(selector) {
    return selector === '.gui-form-group' ? [
      ...(hideDetailApplicant ? [] : [detailField(chineseDetail ? '申请人姓名' : 'Name', `测试${detailIndex}`)]),
      detailField(chineseDetail ? '发生日期' : 'Date', '2026-11-30'),
      detailField('Scheduled Time', '09:02'),
      detailField('Scheduled Time', '09:00'),
      detailField(detailIndex === 0 ? (chineseDetail ? '应修改时间' : 'Actual Attendance Time') :
        (chineseDetail ? '调整刷卡时间' : 'Adjust swipe time'),
        missingExceptionTime ? '--' : detailIndex === 0 ? '09:00' : '18:00'),
    ] : [];
  } });
  const ctx = vm.createContext({
    document: { querySelector: () => route === '#/approval' ? page : null,
      querySelectorAll(selector) {
        if (selector === '.form-detail-page' && route.startsWith('#/form-detail?')) return [detailPanel];
        if (selector === '.gui-dialog' && dialogOpen && now >= dialogReadyAt) return [dialog];
        if (selector === '.gui-toptip[type="success"] .message' && showSuccess &&
          (preexistingSuccess || (writes.length && now - lastSuccessAt < successVisibleMs))) return [successNotice];
        return [];
      } },
    location: { origin: 'https://feishu30.gaiaworkforce.com', pathname: '/',
      get hash() { return route; }, set hash(value) { route = value; } },
    Date: class extends Date { static now() { return now; } },
    URLSearchParams,
    history: { back() { if (!detailBackStalls) route = '#/approval'; } },
    chrome: { runtime: { sendMessage(message) { progress.push(structuredClone(message)); } } },
    Event: class extends Object { constructor(type, properties) { super(); Object.assign(this, { type, ...properties }); } },
    HTMLTextAreaElement: TextArea,
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback); },
  });
  const isolated = fn => vm.runInContext(`(${fn.toString()})`, ctx);
  return { writes, opinions, approveClicks, tabClicks, filterClicks, detailVisits, progress,
    get route() { return route; },
    read: command => isolated(readApprovalQueue)(command),
    recheck: command => isolated(approvals.recheckApprovalResult)(command),
    publishHistory: index => { history.push(index); },
    restorePending: index => { pending.push(index); },
    openDialog: () => { dialogOpen = true; },
    submit: (ids, expiresAt, reviewed, progressToken, deferVerification) => isolated(approvals.submitApprovalBatch)({
      ids, decision: 'agree', opinion: '同意', submit: true, expiresAt, reviewed, progressToken, deferVerification,
    }),
  };
}

test('reads a single reported time from each exception detail without changing the pending card identity', async () => {
  for (const chineseDetail of [false, true]) {
    const page = officialBatchFixture({ exceptionForms: true, initialRoute: '#/approval', chineseDetail });
    const queue = await page.read();
    assert.equal(queue.complete, true);
    assert.deepEqual(Array.from(queue.items, item => [item.period, item.exceptionTime]), [
      ['2026-11-30', '09:00'], ['2026-11-30', '18:00'],
    ]);
    assert.match(queue.items[0].id, /2026-11-30"\]$/);
    assert.deepEqual(page.writes, []);
  }
});

test('the confirmation preflight keeps the same IDs without opening exception details', async () => {
  const page = officialBatchFixture({ exceptionForms: true });
  const queue = await page.read({ includeExceptionTimes: false });
  assert.equal(queue.complete, true);
  assert.deepEqual(page.detailVisits, []);
  assert.equal(queue.items[0].period, '2026-11-30');
  assert.equal(queue.items[0].exceptionTime, undefined);
});

test('a mixed fallback keeps the complete queue and opens only detail records missing API data', async () => {
  const page = officialBatchFixture({ exceptionForms: true });
  const initial = await page.read({ includeExceptionTimes: false });
  const [known, missing] = initial.items;
  const queue = await page.read({ skipExceptionTimeIds: [known.id] });
  assert.equal(queue.complete, true);
  assert.equal(queue.total, 2);
  assert.deepEqual(Array.from(queue.items, ({ id, exceptionTime }) => [id, exceptionTime]), [
    [known.id, undefined], [missing.id, '18:00'],
  ]);
  assert.deepEqual(page.detailVisits, [1]);
  assert.deepEqual(page.writes, []);
});

test('a filtered forced refresh only supplements explicitly requested exception details', async () => {
  const page = officialBatchFixture({ exceptionForms: true });
  const initial = await page.read({ includeExceptionTimes: false });
  const [wanted, remaining] = initial.items;
  const queue = await page.read({ refresh: true, exceptionTimeIds: [wanted.id] });
  assert.equal(queue.complete, true);
  assert.equal(queue.total, 2);
  assert.deepEqual(Array.from(queue.items, ({ id, exceptionTime }) => [id, exceptionTime]), [
    [wanted.id, '09:00'], [remaining.id, undefined],
  ]);
  assert.deepEqual(page.detailVisits, [0]);
  assert.deepEqual(page.writes, []);
});

test('exception detail selectors reject conflicting filters and cannot carry a submission', async () => {
  const page = officialBatchFixture({ exceptionForms: true });
  const [item] = (await page.read({ includeExceptionTimes: false })).items;
  assert.equal((await page.read({ exceptionTimeIds: [item.id], skipExceptionTimeIds: [] })).error, 'INVALID');
  assert.equal((await page.read({ exceptionTimeIds: [item.id], submit: true, ids: [item.id],
    decision: 'agree', opinion: '同意' })).error, 'INVALID');
  assert.deepEqual(page.detailVisits, []);
  assert.deepEqual(page.writes, []);
});

test('keeps the date when an official exception detail has no reported time', async () => {
  const page = officialBatchFixture({ exceptionForms: true, missingExceptionTime: true });
  const { items, complete } = await page.read();
  assert.equal(complete, true);
  assert.equal(items[0].period, '2026-11-30');
  assert.equal(items[0].exceptionTime, undefined);
  assert.deepEqual(page.detailVisits, [0, 1]);
  assert.deepEqual(page.writes, []);
});

test('retains the pending queue when closing an optional time detail stalls', async () => {
  const page = officialBatchFixture({ exceptionForms: true, hideDetailApplicant: true, detailBackStalls: true });
  const queue = await page.read();
  assert.equal(queue.complete, true);
  assert.equal(queue.items.length, 2);
  assert.equal(queue.items[0].exceptionTime, '09:00');
  assert.deepEqual(page.detailVisits, [0]);
  assert.equal(page.route, '#/work');
});

test('clears an empty official batch after one approval before verifying and submitting the next', async () => {
  const page = officialBatchFixture({ count: 3, exceptionForms: true, leaveEmptyBatchAfterCommit: true });
  const { items } = await page.read();
  const result = await page.submit(items.map(item => item.id));
  assert.deepEqual(page.writes, [[0], [1], [2]]);
  assert.deepEqual(Array.from(result.results, item => item.status), ['approved', 'approved', 'approved']);
});

test('waits for the matching opinion editor and button to mount after the dialog title', async () => {
  const page = officialBatchFixture({ opinionTitle: 'Audit Opinion', opinionFieldsDelay: 800 });
  const { items } = await page.read();
  const result = await page.submit(items.map(item => item.id));
  assert.deepEqual(page.writes, [[0], [1]]);
  assert.deepEqual(page.opinions, ['同意', '同意']);
  assert.deepEqual(Array.from(result.results, item => item.status), ['approved', 'approved']);
});

test('a forced read refreshes an already-open official pending list without submitting', async () => {
  const page = officialBatchFixture({ productionLayout: true, initialRoute: '#/approval' });
  const queue = await page.read({ refresh: true });
  assert.equal(queue.complete, true);
  assert.equal(queue.items.length, 2);
  assert.deepEqual(page.tabClicks, ['approved', 'pending']);
  assert.deepEqual(page.approveClicks, []);
});

test('an expired forced refresh leaves the official queue and approval controls alone', async () => {
  const page = officialBatchFixture({ productionLayout: true, initialRoute: '#/approval' });
  const result = await page.read({ refresh: true, expiresAt: 0 });
  assert.equal(result.error, 'APPROVAL_TIMEOUT');
  assert.deepEqual(page.tabClicks, []);
  assert.deepEqual(page.approveClicks, []);
});

test('a forced read refreshes the cached official pending list even when starting from work', async () => {
  const page = officialBatchFixture({ productionLayout: true });
  const queue = await page.read({ refresh: true });
  assert.equal(queue.complete, true);
  assert.deepEqual(page.tabClicks, ['approved', 'pending']);
  assert.deepEqual(page.approveClicks, []);
});

test('a read-only recheck confirms a delayed exact history match after the target leaves fresh Pending', async () => {
  const page = officialBatchFixture({ productionLayout: true, confirmInHistory: false, showSuccess: true });
  const [{ id }] = (await page.read()).items;
  const [outcome] = (await page.submit([id])).results;
  assert.equal(outcome.status, 'unconfirmed');
  assert.equal(outcome.historyWasAbsent, true);
  assert.equal(outcome.sawSuccess, true);

  const command = { verifyId: id, historyWasAbsent: false, sawSuccess: outcome.sawSuccess, expiresAt: 100_000 };
  assert.equal((await page.recheck(command)).approved, false);
  page.publishHistory(0);
  const confirmed = await page.recheck(command);
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.approved, true);
  assert.equal(confirmed.complete, true);
  assert.equal(confirmed.items.length, 1);
  assert.deepEqual(page.writes, [[0]]);
  assert.deepEqual(page.approveClicks, [[0]]);
});

test('uses the fresh official Done notice with exact history when pre-submit history cannot be read', async () => {
  for (const [settings, expected] of [
    [{}, 'approved'],
    [{ preexistingSuccess: true }, 'unconfirmed'],
    [{ confirmInHistory: false }, 'unconfirmed'],
  ]) {
    const page = officialBatchFixture({ productionLayout: true, showSuccess: true, successMessage: 'Done',
      unreadablePrehistory: true, ...settings });
    const [{ id }] = (await page.read()).items;
    const [outcome] = (await page.submit([id])).results;
    assert.equal(outcome.status, expected);
    if (expected === 'unconfirmed') {
      assert.equal(outcome.historyWasAbsent, false);
      assert.equal(outcome.sawSuccess, settings.preexistingSuccess !== true);
    }
    assert.deepEqual(page.writes, [[0]]);
  }
});

test('a read-only recheck confirms the bound leave task from a partial official Approved list', async () => {
  const page = officialBatchFixture({ productionLayout: true, historyState: 'ACTIVE', leaveHistoryDetails: true,
    approvedHistoryCountOffset: 42 });
  const [{ id }] = (await page.read()).items;
  const [outcome] = (await page.submit([id])).results;
  assert.equal(outcome.status, 'unconfirmed');
  const command = { verifyId: id, historyWasAbsent: false, expiresAt: 100_000,
    target: { processId: 'proc-0', workItemId: 'item-0' } };

  const result = await page.recheck(command);

  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(result.approved, true);
  assert.equal(result.items.length, 1);
  assert.deepEqual(page.detailVisits, [0]);
  assert.deepEqual(page.writes, [[0]]);
});

test('a read-only recheck requires the exact history work item and fresh Pending absence', async () => {
  const page = officialBatchFixture({ productionLayout: true, historyState: 'ACTIVE', leaveHistoryDetails: true,
    approvedHistoryCountOffset: 42 });
  const [{ id }] = (await page.read()).items;
  await page.submit([id]);
  const command = { verifyId: id, historyWasAbsent: true, expiresAt: 100_000,
    target: { processId: 'proc-0', workItemId: 'different-item' } };

  const wrongTask = await page.recheck(command);
  assert.equal(wrongTask.ok, true);
  assert.equal(wrongTask.approved, false);

  page.restorePending(0);
  const stillPending = await page.recheck({ ...command, target: { ...command.target, workItemId: 'item-0' } });
  assert.equal(stillPending.ok, true);
  assert.equal(stillPending.approved, false);
  assert.deepEqual(page.detailVisits, [0, 0]);
  assert.deepEqual(page.writes, [[0]]);
});

test('reports official-page opinion and submit phases plus acceptance when the approval has an official receipt', async () => {
  const page = officialBatchFixture({ count: 1, opinionTitle: 'Audit opinion', showSuccess: true,
    successMessage: 'Done', confirmInHistory: false });
  const [{ id }] = (await page.read()).items;
  const token = 'b972ed2d-7363-4358-83ba-13807f08a37c';

  const [outcome] = (await page.submit([id], undefined, undefined, token)).results;

  assert.equal(outcome.status, 'unconfirmed');
  assert.deepEqual(page.progress, ['review', 'submit', 'accepted'].map(phase => ({
    type: 'we-time-approval-progress', token, phase,
  })));
  assert.deepEqual(page.writes, [[0]]);
});

test('does not report acceptance when the official dialog closes without a receipt or matching history', async () => {
  const page = officialBatchFixture({ count: 1, confirmInHistory: false });
  const [{ id }] = (await page.read()).items;
  const token = 'b972ed2d-7363-4358-83ba-13807f08a37c';

  const [outcome] = (await page.submit([id], undefined, undefined, token)).results;

  assert.equal(outcome.status, 'unconfirmed');
  assert.deepEqual(page.progress.map(message => message.phase), ['review', 'submit']);
  assert.deepEqual(page.writes, [[0]]);
});

test('deferred verification submits each selected record separately after a fresh official receipt', async () => {
  const page = officialBatchFixture({ opinionTitle: 'Audit opinion', showSuccess: true, successMessage: 'Done',
    successVisibleMs: 3500, confirmInHistory: false });
  const { items } = await page.read();

  const result = await page.submit(items.map(item => item.id), 100_000, undefined, undefined, true);

  assert.deepEqual(Array.from(result.results, ({ status, submissionAttempted, sawSuccess }) => ({ status, submissionAttempted, sawSuccess })), [
    { status: 'accepted', submissionAttempted: true, sawSuccess: true },
    { status: 'accepted', submissionAttempted: true, sawSuccess: true },
  ]);
  assert.deepEqual(page.writes, [[0], [1]]);
  assert.deepEqual(page.tabClicks, []);
});

test('deferred verification pauses after an ambiguous close without reading per-record history', async () => {
  const page = officialBatchFixture();
  const { items } = await page.read();

  const result = await page.submit(items.map(item => item.id), 100_000, undefined, undefined, true);

  assert.deepEqual(Array.from(result.results, outcome => outcome.status), ['unconfirmed', 'not-submitted']);
  assert.equal(result.results[0].sawSuccess, false);
  assert.equal(result.results[0].historyWasAbsent, false);
  assert.deepEqual(page.writes, [[0]]);
  assert.deepEqual(page.tabClicks, []);
});

test('deferred verification preserves a pre-existing approval receipt instead of writing under it', async () => {
  const page = officialBatchFixture({ showSuccess: true, preexistingSuccess: true });
  const [{ id }] = (await page.read()).items;
  const [outcome] = (await page.submit([id], 100_000, undefined, undefined, true)).results;

  assert.equal(outcome.status, 'not-submitted');
  assert.deepEqual(page.writes, []);
  assert.deepEqual(page.approveClicks, []);
});

test('requires a boolean option when deferring approval verification', async () => {
  const page = officialBatchFixture();
  const [{ id }] = (await page.read()).items;
  const result = await page.submit([id], 100_000, undefined, undefined, 'true');

  assert.equal(result.error, 'INVALID');
  assert.deepEqual(page.writes, []);
});

test('an absent Pending item alone and an item still in Pending are never confirmed by recheck', async () => {
  const page = officialBatchFixture({ productionLayout: true, confirmInHistory: false });
  const [{ id }] = (await page.read()).items;
  const [outcome] = (await page.submit([id])).results;
  assert.equal(outcome.historyWasAbsent, true);
  page.publishHistory(0);
  const noEvidence = await page.recheck({ verifyId: id, historyWasAbsent: false, expiresAt: 100_000 });
  assert.equal(noEvidence.approved, false);
  assert.equal(noEvidence.complete, true);
  assert.equal(noEvidence.items.length, 1);
  page.restorePending(0);
  const stillPending = await page.recheck({ verifyId: id, historyWasAbsent: true, expiresAt: 100_000 });
  assert.equal(stillPending.approved, false);
  assert.equal(stillPending.items.length, 2);
  assert.deepEqual(page.writes, [[0]]);
});

test('a read-only recheck leaves an active approval dialog and its selection alone', async () => {
  const page = officialBatchFixture({ productionLayout: true, initialRoute: '#/approval' });
  const [{ id }] = (await page.read()).items;
  page.openDialog();
  const result = await page.recheck({ verifyId: id, historyWasAbsent: true, expiresAt: 100_000 });
  assert.equal(result.error, 'APPROVAL_DIALOG_OPEN');
  assert.deepEqual(page.tabClicks, []);
  assert.deepEqual(page.approveClicks, []);
});

test('a recheck rejects stale deadlines and cannot also carry a submit command', async () => {
  const page = officialBatchFixture({ productionLayout: true, initialRoute: '#/approval' });
  const [{ id }] = (await page.read()).items;
  const command = { verifyId: id, historyWasAbsent: true, expiresAt: 100_000 };
  assert.equal((await page.recheck({ ...command, expiresAt: 0 })).error, 'APPROVAL_TIMEOUT');
  assert.equal((await page.recheck({ ...command, submit: true })).error, 'INVALID');
  assert.deepEqual(page.tabClicks, []);
  assert.deepEqual(page.approveClicks, []);
  assert.deepEqual(page.writes, []);
});

test('submits a single pending cancellation when the official all-selected state replaces the summary', async () => {
  const page = officialBatchFixture({ count: 1 });
  const { items } = await page.read();
  assert.equal(items[0].title, 'Leave Cancellation Request Form');
  const result = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, [[0]], JSON.stringify(result));
  assert.equal(result.results[0].status, 'approved');
});

test('does not issue a fallback approval if the official card differs from the reviewed request', async () => {
  const page = officialBatchFixture({ count: 1 });
  const { items: [reviewed] } = await page.read();
  const result = await page.submit([reviewed.id], undefined, { ...reviewed, reason: '审核清单上的旧原因' });
  assert.equal(result.results[0].status, 'not-submitted');
  assert.deepEqual(page.writes, []);
  assert.deepEqual(page.approveClicks, []);
});

test('does not submit a sole pending cancellation when the all-selected marker contradicts its row', async () => {
  const page = officialBatchFixture({ count: 1, toggleAllChecked: false });
  const { items } = await page.read();
  const result = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, []);
  assert.equal(result.results[0].status, 'not-submitted');
});

test('does not submit when a selection summary is missing for several official options', async () => {
  const page = officialBatchFixture({ hideSelectedSummary: true, toggleAllChecked: true });
  const { items } = await page.read();
  const result = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, []);
  assert.equal(result.results[0].status, 'not-submitted');
});

test('submits the selected records in separate official requests and confirms each against history', async () => {
  const page = officialBatchFixture();
  const { items } = await page.read();
  const results = await page.submit(items.map(item => item.id));
  assert.deepEqual(page.writes, [[0], [1]], JSON.stringify(results));
  assert.deepEqual(Array.from(results.results, item => item.status), ['approved', 'approved']);
});

test('confirms each approval when the official history has a nested Approved filter', async () => {
  const page = officialBatchFixture({ productionLayout: true });
  const { items } = await page.read();
  const result = await page.submit(items.map(item => item.id));
  assert.deepEqual(page.writes, [[0], [1]], JSON.stringify(result));
  assert.deepEqual(Array.from(result.results, item => item.status), ['approved', 'approved']);
});

test('confirms the approver action when the nested Approved filter still labels the overall process Pending', async () => {
  const page = officialBatchFixture({ productionLayout: true, historyState: 'ACTIVE', historyFilterDelay: 500 });
  const { items } = await page.read();
  const result = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, [[0]], JSON.stringify(result));
  assert.equal(result.results[0].status, 'approved');
  assert.deepEqual(page.filterClicks, ['approved', 'approved']);
});

test('continues to the next item when the official Approved filter shows a completing workflow', async () => {
  const page = officialBatchFixture({ productionLayout: true, historyState: 'COMPLETING' });
  const { items } = await page.read();
  const result = await page.submit(items.map(({ id }) => id));
  assert.deepEqual(page.writes, [[0], [1]], JSON.stringify(result));
  assert.deepEqual(Array.from(result.results, ({ status }) => status), ['approved', 'approved']);
});

test('keeps an ACTIVE history card unconfirmed when the nested Approved filter is unavailable', async () => {
  const page = officialBatchFixture({ historyState: 'ACTIVE' });
  const { items } = await page.read();
  const result = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, [[0]], JSON.stringify(result));
  assert.equal(result.results[0].status, 'unconfirmed');
});

test('does not confirm the previous All card while the nested Approved filter loads a different record', async () => {
  const page = officialBatchFixture({ productionLayout: true, historyState: 'ACTIVE', includeInApprovedFilter: false,
    historyFilterDelay: 500 });
  const { items } = await page.read();
  const result = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, [[0]], JSON.stringify(result));
  assert.equal(result.results[0].status, 'unconfirmed');
  assert.deepEqual(page.filterClicks, ['approved', 'approved']);
});

test('does not confirm a rejected card even when it appears in the nested Approved filter', async () => {
  const page = officialBatchFixture({ productionLayout: true, historyState: 'REJECT' });
  const { items } = await page.read();
  const result = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, [[0]], JSON.stringify(result));
  assert.equal(result.results[0].status, 'unconfirmed');
});

test('keeps an ACTIVE history match unconfirmed if the nested Approved backlog is incomplete', async () => {
  const page = officialBatchFixture({ productionLayout: true, historyState: 'ACTIVE', approvedHistoryCountOffset: 1 });
  const { items } = await page.read();
  const result = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, [[0]], JSON.stringify(result));
  assert.equal(result.results[0].status, 'unconfirmed');
});

test('refreshes the pending tab after checking history so an old card does not block confirmation', async () => {
  const page = officialBatchFixture({ productionLayout: true, pendingRefreshOnReentry: true });
  const { items } = await page.read();
  const result = await page.submit(items.map(item => item.id));
  assert.deepEqual(Array.from(result.results, item => item.status), ['approved', 'approved']);
  assert.deepEqual(page.writes, [[0], [1]], JSON.stringify(result));
});

test('processes a selection of more than 100 approvals without merging any requests', async () => {
  const page = officialBatchFixture({ count: 101 });
  const { items } = await page.read();
  const results = await page.submit(items.map(item => item.id));
  assert.equal(results.ok, true);
  assert.deepEqual(page.writes, Array.from(items, (_item, index) => [index]));
  assert.deepEqual(Array.from(results.results, item => item.status), Array(101).fill('approved'));
});

test('reports missing official history as unconfirmed and pauses without submitting later records', async () => {
  const page = officialBatchFixture({ confirmInHistory: false });
  const { items } = await page.read();
  const results = await page.submit(items.map(item => item.id));
  assert.deepEqual(page.writes, [[0]], JSON.stringify(results));
  assert.deepEqual(Array.from(results.results, item => item.status), ['unconfirmed', 'not-submitted']);
});

test('does not approve a record when the official page already selected a different one', async () => {
  const page = officialBatchFixture({ existingSelection: true });
  const { items } = await page.read();
  const results = await page.submit([items[0].id]);
  assert.deepEqual(page.writes, []);
  assert.equal(results.results[0].status, 'not-submitted');
});

test('enters the opinion into each verified official dialog before submitting', async () => {
  const page = officialBatchFixture({ opinionTitle: 'Audit Opinion' });
  const { items } = await page.read();
  const results = await page.submit(items.map(item => item.id));
  assert.deepEqual(page.writes, [[0], [1]], JSON.stringify(results));
  assert.deepEqual(page.opinions, ['同意', '同意']);
  assert.deepEqual(Array.from(results.results, item => item.status), ['approved', 'approved']);
});

test('fills the official opinion editor and submits each record when the textarea sizer is also rendered', async () => {
  for (const initialOpinion of ['', '批准']) {
    const page = officialBatchFixture({ count: 3, exceptionForms: true, opinionTitle: 'Audit opinion', opinionSizer: true, initialOpinion });
    const { items } = await page.read();
    const result = await page.submit(items.map(item => item.id));
    assert.deepEqual(page.writes, [[0], [1], [2]]);
    assert.deepEqual(page.opinions, ['同意', '同意', '同意']);
    assert.deepEqual(Array.from(result.results, item => item.status), ['approved', 'approved', 'approved']);
  }
});

test('waits for the opinion counter to reflect input before clicking official Approve', async () => {
  for (const initialOpinion of ['', '批准']) {
    const page = officialBatchFixture({ opinionTitle: 'Audit opinion', opinionSizer: true, ignoreOpinionInput: true, initialOpinion });
    const { items } = await page.read();
    const result = await page.submit(items.map(item => item.id));
    assert.deepEqual(page.approveClicks, [[0]]);
    assert.deepEqual(page.writes, []);
    assert.deepEqual(Array.from(result.results, item => item.status), ['unconfirmed', 'not-submitted']);
  }
});

test('does not start an approval when its workbench deadline has already passed', async () => {
  const page = officialBatchFixture();
  const { items } = await page.read();
  const result = await page.submit([items[0].id], 0);
  assert.equal(result.error, 'APPROVAL_TIMEOUT');
  assert.deepEqual(page.approveClicks, []);
  assert.deepEqual(page.writes, []);
});

test('does not click Approve if the official control becomes ready after the deadline', async () => {
  const page = officialBatchFixture({ selectedControlDelay: 600 });
  const { items } = await page.read();
  const result = await page.submit(items.map(item => item.id), 1500);
  assert.deepEqual(page.approveClicks, []);
  assert.deepEqual(page.writes, []);
  assert.deepEqual(Array.from(result.results, item => item.status), ['not-submitted', 'not-submitted']);
});

test('does not click modal Approve or continue the batch when the official dialog arrives after the deadline', async () => {
  const page = officialBatchFixture({ opinionTitle: 'Audit Opinion', opinionDialogDelay: 600 });
  const { items } = await page.read();
  const result = await page.submit(items.map(item => item.id), 1500);
  assert.deepEqual(page.approveClicks, [[0]]);
  assert.deepEqual(page.writes, []);
  assert.deepEqual(Array.from(result.results, item => item.status), ['unconfirmed', 'not-submitted']);
  assert.equal(result.submissionAttempted, true);
});

test('does not confirm an unrelated official dialog or proceed to the next request', async () => {
  const page = officialBatchFixture({ opinionTitle: 'Confirm changes' });
  const { items } = await page.read();
  const results = await page.submit(items.map(item => item.id));
  assert.deepEqual(page.writes, []);
  assert.deepEqual(Array.from(results.results, item => item.status), ['unconfirmed', 'not-submitted']);
});

