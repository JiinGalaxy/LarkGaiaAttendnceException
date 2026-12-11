import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { stageApplication } from '../apply-page.mjs';

const dashboardRoute = '#/dashboard';

function draftPage({
  initial = 'J01',
  origin = 'https://feishu30.gaiaworkforce.com',
  dragOnly = false,
  minutes = ['00', '05', '40', '45'],
  submission = 'silent',
  descriptionPlaceholder = 'Please enter the detailed description',
  normalizeBeforeSubmit = false,
  popupAfterPrefill = false,
  submitButtonCount = 1,
  submitButtonDisabled = false,
  throttleTimers = false,
  nativeToastBefore,
  nativeToastAfter,
  nativeExitDelay,
  nativeExitRoute = '#/my-forms',
  nativeToastDuration,
  retainSubmitLock = false,
  dashboardPane = 'work',
  workTabAvailable = true,
  workLeaveLink = true,
  replaceFormBeforeReady = false,
  replaceFormBeforeSubmit = false,
  existingDraft = false,
} = {}) {
  let route = existingDraft ? '#/request-leave' : dashboardRoute;
  let pane = dashboardPane;
  let selected = initial;
  let mode = 'All day';
  let popup;
  let now = 0;
  let reason = '事假';
  let reasonDispatches = 0;
  let submissionClicks = 0;
  let officialEntrances = 0;
  let workTabClicks = 0;
  let submitLocked = false;
  const submissionActivity = [];
  const submittedPeriods = [];
  const requestedHashes = [];
  let feedback;
  let nativeToastMessage = nativeToastBefore;
  let nativeExitAt;
  let nativeToastExpiresAt;
  let settleWheel;
  let descriptionValue = '';
  let trackedDescription = '';
  let submittedDescription;
  let formDescription = '';
  let replacementPage;
  class HTMLTextAreaElement {
    get value() { return descriptionValue; }
    set value(value) { descriptionValue = value.replace(/\r\n?/g, '\n'); }
  }
  const editor = Object.assign(new HTMLTextAreaElement(), {
    placeholder: descriptionPlaceholder,
    getClientRects: () => [{}],
    dispatchEvent(event) {
      if (event.type === 'input' && this.value !== trackedDescription) {
        reasonDispatches += 1;
        formDescription = trackedDescription = this.value;
        if (popupAfterPrefill) popup = node('选择器');
      }
    },
  });
  // React tracks assignments through the instance setter before handling input events.
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  Object.defineProperty(editor, 'value', {
    get: nativeValue.get,
    set(value) {
      nativeValue.set.call(this, value);
      trackedDescription = this.value;
    },
  });
  const starts = { start: '2026-02-10 09:00', end: '2026-02-10 18:00' };
  const actions = [];
  const leaveText = { J01: 'J01 法定年假Annual Leave', A02: 'A02 调休假Transfer Leave' };
  const labels = ['Year', 'Month', 'Day', 'When', 'Points'];
  const picks = [
    ['2026'], ['02'], ['10', '11'], ['09', '16', '18'], minutes,
  ];
  function node(value, { all = () => [], activate = () => {} } = {}) {
    return {
      get innerText() { return typeof value === 'function' ? value() : value; },
      getClientRects: () => [{}],
      querySelectorAll: all,
      querySelector: selector => all(selector)[0],
      click: activate,
    };
  }
  const nativeToast = node(() => nativeToastMessage);
  function wheel(options, original, activate) {
    const pairs = Object.entries(options);
    let selectedIndex = pairs.findIndex(([key]) => key === original);
    const rect = { x: 0, y: 0, width: 160, height: 34 };
    let startY;
    let endY;
    const items = pairs.map(([key, value], index) => {
      const item = node(value, { activate() {
        if (dragOnly) return;
        selectedIndex = index;
        activate(key);
      } });
      Object.defineProperty(item, 'classList', { get: () => ({
        contains: name => name === 'selected' && selectedIndex === index,
      }) });
      item.getBoundingClientRect = () => rect;
      item.dispatchEvent = event => {
        if (event.type === 'mousedown') startY = event.clientY;
        if (event.type === 'mousemove') endY = event.clientY;
        if (event.type === 'mouseup') {
          const settle = () => {
            selectedIndex = Math.max(0, Math.min(pairs.length - 1, selectedIndex + Math.round((startY - endY) / 34)));
            activate(pairs[selectedIndex][0]);
          };
          if (throttleTimers) settleWheel = settle;
          else settle();
        }
      };
      return item;
    });
    const surface = {
      scrollTop: 0,
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 160, height: 238 }),
      querySelectorAll: selector => selector === '.group-item' ? items : [],
    };
    for (const item of items) item.closest = selector => selector === '.group' ? surface : null;
    return items;
  }
  function openChoices(options, original, commit) {
    let next = original;
    const things = wheel(options, original, key => { next = key; });
    popup = node('', { all(selector) {
      if (selector === '.group-item') return things;
      if (selector === '.gui-picker__action') return [
        node('Cancel', { activate: () => { popup = null; } }),
        node('Done', { activate: () => { commit(next); popup = null; } }),
      ];
      return [];
    } });
  }
  function openDate(key) {
    actions.push(key);
    const values = starts[key].split(/[- :]/);
    const groups = labels.map((label, index) => {
      const items = wheel(Object.fromEntries(picks[index].map(value => [value, value])),
        values[index], value => { values[index] = value; });
      return node('', { all(selector) {
        if (selector === '.group-label') return [node(label)];
        if (selector === '.group-item') return items;
        return [];
      } });
    });
    popup = node('', { all(selector) {
      if (selector === '.gui-picker-group') return groups;
      if (selector === '.gui-picker__action') return [
        node('Cancel', { activate: () => { popup = null; } }),
        node('Done', { activate: () => {
          starts[key] = values.slice(0, 3).join('-') + ' ' + values.slice(3).join(':');
          popup = null;
        } }),
      ];
      return [];
    } });
  }
  const cell = (label, value, selector, activate) => node('', { all(find) {
    if (find === '.gui-cell-label') return [node(label)];
    if (find === '.gui-cell-value') return [node(value)];
    if (find === selector) return [node(value, { activate })];
    return [];
  } });
  const page = node('', { all(selector) {
    if (selector === 'textarea') return [editor];
    if (selector === 'button.gui-btn.type-primary.size-medium.appearance-button[type="button"]') {
      return Array.from({ length: submitButtonCount }, () => ({ ...node('Submit', { activate() {
        submissionActivity.push('click');
        submissionClicks += 1;
        submittedPeriods.push({ ...starts });
        submittedDescription = formDescription;
        if (submission === 'navigation') route = '#/my-forms';
        if (submission === 'success') feedback = node('提交成功');
        if (submission === 'validation') feedback = node('请假余额不足');
        if (nativeToastAfter) {
          nativeToastMessage = nativeToastAfter;
          submitLocked = retainSubmitLock;
          if (nativeToastDuration) nativeToastExpiresAt = now + nativeToastDuration;
        }
        if (nativeExitDelay) nativeExitAt = now + nativeExitDelay;
        if (submission === 'throws') throw new Error('click result unknown');
      } }), disabled: submitButtonDisabled || submitLocked }));
    }
    if (selector.includes('role="alert"')) return feedback ? [feedback] : [];
    if (selector !== '.gui-cell') return [];
    return [
      cell('Leave Type', () => leaveText[selected], '.gui-select',
        () => openChoices(leaveText, selected, key => { selected = key; })),
      ...(selected === 'J01' ? [cell('Leave mode', () => mode, '.gui-select',
        () => openChoices({ 'All day': 'All day', Flexible: 'Flexible' }, mode, key => { mode = key; }))] : []),
      cell('Start Date', () => starts.start, '.gui-datepicker', () => openDate('start')),
      cell('End Date', () => starts.end, '.gui-datepicker', () => openDate('end')),
      cell('Reason', () => reason, '.gui-select',
        () => openChoices({ 事假: '事假', 其他: '其他' }, reason, value => { reason = value; })),
      cell('Detailed Description', '', 'textarea', () => {}),
    ];
  } });
  const initialPage = replaceFormBeforeReady ? node('') : page;
  function dashboardTab(name) {
    const key = name.toLowerCase();
    const activate = () => {
      if (key === 'work') workTabClicks++;
      pane = key;
    };
    const icon = node('', { activate });
    const tab = node(name, { activate, all: selector => selector === '.h5-icon-' + key ? [icon] : [] });
    Object.defineProperty(tab, 'classList', { get() {
      const classes = pane === key ? ['selected'] : [];
      return Object.assign(classes, { contains: value => classes.includes(value) });
    } });
    return tab;
  }
  const tabs = [dashboardTab('Home'), ...(workTabAvailable ? [dashboardTab('Work')] : [])];
  const leaveLink = Object.assign(node('Apply Leave', { activate() {
    officialEntrances++;
    route = '#/request-leave';
    submitLocked = false;
    selected = initial;
    mode = 'All day';
    reason = '事假';
    starts.start = '2026-02-10 09:00';
    starts.end = '2026-02-10 18:00';
    descriptionValue = trackedDescription = formDescription = '';
    feedback = null;
  } }), {
    tagName: 'A', href: origin + '/#/request-leave', target: '',
    getAttribute: name => name === 'href' ? '#/request-leave' : null,
  });
  const context = {
    chrome: { runtime: {
      sendMessage(message) { submissionActivity.push(structuredClone(message)); },
    } },
    document: {
      querySelectorAll(selector) {
        if (selector === '.tabs-hd li') return route === dashboardRoute ? tabs : [];
        if (selector === 'a[href]') return route === dashboardRoute && pane === 'work' && workLeaveLink ? [leaveLink] : [];
        if (selector === '.gui-picker-wrapper .gui-picker') return popup ? [popup] : [];
        if (selector === '.gui-toptip[type="success"] .message') return nativeToastMessage ? [nativeToast] : [];
        return selector.includes('role="alert"') && feedback ? [feedback] : [];
      },
      querySelector(selector) {
        return route === '#/request-leave' && selector === '.module-request-leave' ? replacementPage ?? initialPage : null;
      },
    },
    location: {
      origin, pathname: '/',
      get hash() { return route; },
      set hash(value) {
        requestedHashes.push(value);
        route = value === '#/work' ? dashboardRoute : value;
      },
      get href() { return origin + '/' + route; },
      get search() { throw new Error('Page query must not be inspected'); },
    },
    Date: class extends Date { static now() { return now; } },
    URL,
    HTMLTextAreaElement,
    Event: class { constructor(type) { this.type = type; } },
    MouseEvent: class { constructor(type, props) { this.type = type; Object.assign(this, props); } },
    setTimeout(callback, delay) {
      now += throttleTimers ? Math.max(delay, 1000) : delay;
      if (nativeExitAt !== undefined && now >= nativeExitAt) {
        route = nativeExitRoute;
        nativeExitAt = undefined;
      }
      if (nativeToastExpiresAt !== undefined && now >= nativeToastExpiresAt) {
        nativeToastMessage = undefined;
        nativeToastExpiresAt = undefined;
      }
      if (replaceFormBeforeReady && !replacementPage) replacementPage = page;
      if (normalizeBeforeSubmit && delay === 300) starts.end = '2026-02-11 17:00';
      if (replaceFormBeforeSubmit && delay === 300) replacementPage = Object.create(page);
      settleWheel?.();
      settleWheel = undefined;
      queueMicrotask(callback);
    },
  };
  return {
    starts, actions, submissionActivity, submittedPeriods, requestedHashes,
    get selected() { return selected; },
    get mode() { return mode; },
    get reason() { return reason; },
    get detail() { return editor.value; },
    get submittedDescription() { return submittedDescription; },
    get inputEvents() { return reasonDispatches; },
    get submissionClicks() { return submissionClicks; },
    get officialEntrances() { return officialEntrances; },
    get workTabClicks() { return workTabClicks; },
    get route() { return route; },
    run(command) {
      context.command = command;
      return vm.runInNewContext('(' + stageApplication + ')(command)', context);
    },
  };
}

const row = { date: '2026-02-11', start: '2026-02-11 16:40', end: '2026-02-11 18:00' };
const progressToken = '12345678-1234-4123-8123-123456789abc';

test('submits the nonblank description in official form state and keeps the Other reason category', async () => {
  const page = draftPage({ submission: 'navigation' });
  const result = await page.run({
    operation: 'apply', kind: 'transfer', row, description: '  临时处理\r\n家庭事项　', submit: true,
  });
  assert.equal(result.submitted, true);
  assert.equal(page.reason, '其他');
  assert.equal(page.detail, '临时处理\n家庭事项');
  assert.equal(page.submittedDescription, '临时处理\n家庭事项');
});

test('keeps the existing description when a supplied description is blank', async () => {
  const page = draftPage();
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, description: ' \n　' });
  assert.equal(result.exact, true);
  assert.equal(page.detail, '因为个人原因请假');
});

test('fills the textarea with the official Chinese detailed description placeholder', async () => {
  const page = draftPage({ descriptionPlaceholder: '请输入详细描述' });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, description: '因交通拥堵' });
  assert.equal(result.exact, true);
  assert.equal(page.detail, '因交通拥堵');
});

test('rejects descriptions over the official length limit before opening a draft', async () => {
  const page = draftPage({ submission: 'navigation' });
  const result = await page.run({
    operation: 'apply', kind: 'transfer', row, description: '字'.repeat(201), submit: true,
  });
  assert.equal(result.error, 'INVALID');
  assert.equal(page.route, dashboardRoute);
  assert.equal(page.submissionClicks, 0);
});

test('uses official transfer leave and fills the exact times without submitting', async () => {
  const page = draftPage();
  const result = await page.run({ operation: 'apply', kind: 'transfer', row });
  assert.equal(result.ok, true);
  assert.equal(result.exact, true);
  assert.equal(page.selected, 'A02');
  assert.deepEqual(page.starts, { start: row.start, end: row.end });
  assert.equal(page.reason, '其他');
  assert.equal(page.detail, '因为个人原因请假');
  assert.equal(page.inputEvents, 1);
  assert.equal(page.submissionClicks, 0);
});

test('moves official drag-only date and leave wheels and prefills reason and detail', async () => {
  const page = draftPage({ dragOnly: true });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row });
  assert.equal(result.exact, true);
  assert.equal(page.selected, 'A02');
  assert.deepEqual(page.starts, { start: row.start, end: row.end });
  assert.equal(page.reason, '其他');
  assert.equal(page.detail, '因为个人原因请假');
});

test('uses an enabled official leave selector even when it has no default selection', async () => {
  const page = draftPage({ initial: '', submission: 'success' });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
  assert.equal(result.submitted, true);
  assert.equal(page.selected, 'A02');
  assert.equal(page.submissionClicks, 1);
});

test('selects flexible annual leave and the presets without rounding an unsupported minute', async () => {
  const page = draftPage();
  const result = await page.run({ operation: 'apply', kind: 'annual', row: { ...row, start: '2026-02-11 16:42' } });
  assert.equal(result.ok, true);
  assert.equal(result.exact, false);
  assert.equal(page.mode, 'Flexible');
  assert.equal(page.starts.start, '2026-02-10 09:00');
  assert.equal(page.reason, '其他');
  assert.equal(page.detail, '因为个人原因请假');
  assert.match(result.message, /16:42/);
});

test('uses the displayed minute options when the exact time is selectable', async () => {
  const page = draftPage({ minutes: ['00', '05', '40', '42', '45'] });
  const exactRow = { ...row, start: '2026-02-11 16:42' };
  const result = await page.run({ operation: 'apply', kind: 'annual', row: exactRow });
  assert.equal(result.exact, true);
  assert.deepEqual(page.starts, { start: exactRow.start, end: exactRow.end });
});

test('leaves both date fields untouched when the official end minute is unavailable', async () => {
  const page = draftPage();
  const result = await page.run({
    operation: 'apply', kind: 'transfer', row: { ...row, end: '2026-02-11 18:02' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.exact, false);
  assert.deepEqual(page.starts, { start: '2026-02-10 09:00', end: '2026-02-10 18:00' });
  assert.equal(page.detail, '因为个人原因请假');
});

test('fills the planned whole-hour annual leave and preserves the original absence in the official draft note', async () => {
  const page = draftPage({ minutes: ['00', '05', '30', '40', '45'] });
  const planned = { ...row, start: '2026-02-11 16:00' };
  const originalPeriod = { start: '2026-02-11 16:42', end: row.end };
  const result = await page.run({ operation: 'apply', kind: 'annual', row: planned, originalPeriod });
  assert.equal(result.exact, true);
  assert.equal(page.selected, 'J01');
  assert.deepEqual(page.starts, { start: planned.start, end: planned.end });
  assert.match(result.message, /异常时段为 2026-02-11 16:42/);
  assert.match(result.message, /拟请假时段为 2026-02-11 16:00/);
});

test('ignores requests on any other origin before touching the official form', async () => {
  const page = draftPage({ origin: 'https://example.test' });
  const result = await page.run({ operation: 'apply', kind: 'annual', row });
  assert.equal(result.error, 'UNAVAILABLE');
  assert.equal(page.route, dashboardRoute);
});

test('direct submission clicks once and accepts only visible success or official route navigation', async () => {
  for (const submission of ['success', 'navigation']) {
    const page = draftPage({ submission });
    const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
    assert.equal(result.ok, true);
    assert.equal(result.submitted, true);
    assert.equal(result.submissionAttempted, true);
    assert.equal(page.submissionClicks, 1);
  }
});

test('batch submission requires an explicit fresh receipt even if the official page navigates away', async () => {
  const routeOnly = draftPage({ submission: 'navigation' });
  const form = { operation: 'apply', kind: 'transfer', row, submit: true, requireReceipt: true };
  const result = await routeOnly.run(form);
  assert.equal(result.submitted, false);
  assert.equal(result.submissionAttempted, true);
  const withReceipt = draftPage({ nativeToastAfter: '您的请假申请单已提交成功', nativeExitDelay: 2000 });
  assert.equal((await withReceipt.run(form)).submitted, true);
});

test('re-enters the official leave form before submitting the next independently verified request', async () => {
  const page = draftPage({ nativeToastAfter: '您的请假申请单已提交成功', nativeExitDelay: 2000,
    nativeExitRoute: dashboardRoute, nativeToastDuration: 3500, retainSubmitLock: true });
  const first = { operation: 'apply', kind: 'transfer', row, submit: true, requireReceipt: true };
  const second = { ...first, row: { date: '2026-02-10', start: '2026-02-10 09:00', end: '2026-02-10 16:00' } };

  assert.equal((await page.run(first)).submitted, true);
  const result = await page.run(second);

  assert.equal(result.submitted, true, result.message);
  assert.equal(page.officialEntrances, 2);
  assert.equal(page.submissionClicks, 2);
  assert.equal(page.workTabClicks, 0);
  assert.deepEqual(page.submittedPeriods, [
    { start: row.start, end: row.end },
    { start: second.row.start, end: second.row.end },
  ]);
});

test('opens a leave draft by selecting the official Work pane from Home without submitting', async () => {
  const page = draftPage({ dashboardPane: 'home' });

  const result = await page.run({ operation: 'apply', kind: 'transfer', row });

  assert.equal(result.exact, true, result.message);
  assert.equal(page.workTabClicks, 1);
  assert.equal(page.officialEntrances, 1);
  assert.equal(page.submissionClicks, 0);
  assert.equal(page.route, '#/request-leave');
  assert.deepEqual(page.requestedHashes, []);
});

test('stays on Home with no write when the official Work pane cannot be identified', async () => {
  const page = draftPage({ dashboardPane: 'home', workTabAvailable: false, submission: 'success' });

  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true, requireReceipt: true });

  assert.equal(result.error, 'UNAVAILABLE');
  assert.match(result.message, /唯一的「工作」标签/);
  assert.equal(page.workTabClicks, 0);
  assert.equal(page.submissionClicks, 0);
  assert.equal(page.route, dashboardRoute);
  assert.deepEqual(page.requestedHashes, []);
});

test('leaves Work untouched when its official leave entrance cannot be verified', async () => {
  const page = draftPage({ workLeaveLink: false, submission: 'success' });

  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true, requireReceipt: true });

  assert.equal(result.error, 'UNAVAILABLE');
  assert.equal(page.officialEntrances, 0);
  assert.equal(page.submissionClicks, 0);
  assert.equal(page.workTabClicks, 0);
  assert.equal(page.route, dashboardRoute);
  assert.deepEqual(page.requestedHashes, []);
});

test('reports the submit phase immediately before the official click for either leave submission mode', async () => {
  for (const requireReceipt of [false, true]) {
    const page = draftPage({ submission: 'success' });
    const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true, requireReceipt, progressToken });
    assert.equal(result.submitted, true);
    assert.deepEqual(page.submissionActivity, [
      { type: 'we-time-leave-progress', token: progressToken, phase: 'submit' },
      'click',
    ]);
  }
});

test('rejects invalid leave progress requests before opening the official form', async () => {
  for (const command of [{ submit: true, progressToken: 'invalid' }, { progressToken }]) {
    const page = draftPage();
    const result = await page.run({ operation: 'apply', kind: 'transfer', row, ...command });
    assert.equal(result.error, 'INVALID');
    assert.equal(page.route, dashboardRoute);
    assert.deepEqual(page.submissionActivity, []);
  }
});

test('recognizes a fresh native leave success toast and releases the owned form for readback', async () => {
  const examples = [
    { nativeToastAfter: '您的请假申请单已提交成功' },
    { nativeToastBefore: '您的加班申请单已提交成功', nativeToastAfter: 'Your leave request form has been successfully submitted.' },
  ];
  for (const options of examples) {
    const page = draftPage({ nativeExitDelay: 2000, nativeExitRoute: dashboardRoute, ...options });
    const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
    assert.equal(result.ok, true);
    assert.equal(result.submitted, true);
    assert.equal(result.submissionAttempted, true);
    assert.equal(page.submissionClicks, 1);
    assert.equal(page.route, dashboardRoute);
  }
});

test('does not accept old or unrelated native success toasts as the result of this leave', async () => {
  for (const options of [
    { nativeToastBefore: '您的请假申请单已提交成功' },
    { nativeToastAfter: '您的加班申请单已提交成功' },
  ]) {
    const page = draftPage(options);
    const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
    assert.equal(result.error, 'UNCONFIRMED');
    assert.equal(result.submissionAttempted, true);
    assert.equal(page.submissionClicks, 1);
    assert.equal(page.route, '#/request-leave');
  }
});

test('lets successful native navigation finish before returning for the forms refresh', async () => {
  const page = draftPage({ nativeToastAfter: '您的请假申请单已提交成功', nativeExitDelay: 2_000 });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
  assert.equal(result.submitted, true);
  assert.equal(page.submissionClicks, 1);
  assert.equal(page.route, '#/my-forms');
});

test('does not open the next request while an accepted native form is still closing', async () => {
  const page = draftPage({ nativeToastAfter: '您的请假申请单已提交成功', nativeExitDelay: 7_000 });
  const request = { operation: 'apply', kind: 'transfer', row, submit: true, requireReceipt: true };
  assert.equal((await page.run(request)).submitted, true);

  const next = await page.run({ ...request, row: { ...row, end: '2026-02-11 17:00' } });

  assert.equal(next.error, 'DRAFT_OPEN');
  assert.equal(page.officialEntrances, 1);
  assert.equal(page.submissionClicks, 1);
  assert.equal(page.route, '#/request-leave');
});

test('a direct request closes its own unsubmitted form when prefill is incomplete', async () => {
  const page = draftPage();
  const result = await page.run({
    operation: 'apply', kind: 'transfer', row: { ...row, start: '2026-02-11 16:42' }, submit: true, progressToken,
  });
  assert.equal(result.ok, false);
  assert.equal(result.submissionAttempted, false);
  assert.equal(page.submissionClicks, 0);
  assert.equal(page.route, dashboardRoute);
  assert.deepEqual(page.submissionActivity, []);
});

test('does not close or submit a preexisting official form', async () => {
  const page = draftPage({ existingDraft: true });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
  assert.equal(result.error, 'DRAFT_OPEN');
  assert.equal(page.submissionClicks, 0);
  assert.equal(page.route, '#/request-leave');
});

test('does not close or submit when the official form node is replaced before clicking', async () => {
  const page = draftPage({ replaceFormBeforeSubmit: true, submission: 'success' });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true, progressToken });
  assert.equal(result.error, 'INCOMPLETE');
  assert.match(result.message, /表单已切换或重新加载/);
  assert.equal(result.submissionAttempted, false);
  assert.equal(page.submissionClicks, 0);
  assert.equal(page.route, '#/request-leave');
  assert.deepEqual(page.submissionActivity, []);
});

test('allows a loading official form to remount before the first input interaction', async () => {
  const page = draftPage({ replaceFormBeforeReady: true, submission: 'success' });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
  assert.equal(result.submitted, true);
  assert.equal(page.selected, 'A02');
  assert.deepEqual(page.starts, { start: row.start, end: row.end });
  assert.equal(page.submissionClicks, 1);
});

test('rechecks the date picker after a delayed background timer before submitting', async () => {
  const page = draftPage({ dragOnly: true, throttleTimers: true, submission: 'navigation' });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
  assert.equal(result.submitted, true);
  assert.deepEqual(page.starts, { start: row.start, end: row.end });
  assert.equal(page.submissionClicks, 1);
});

const blockedSubmissionCases = [
  ['the official end time changed after prefill', { normalizeBeforeSubmit: true }, /字段.*结束时间/],
  ['the official picker remains open', { popupAfterPrefill: true }, /选择弹窗仍未关闭/],
  ['the submit button is missing', { submitButtonCount: 0 }, /未找到.*「提交」按钮/],
  ['the submit button is disabled', { submitButtonDisabled: true }, /「提交」按钮当前不可用/],
  ['multiple enabled submit buttons are visible', { submitButtonCount: 2 }, /多个可用的「提交」按钮/],
];

for (const [name, options, message] of blockedSubmissionCases) {
  test('reports the exact preflight cause when ' + name, async () => {
    const page = draftPage(options);
    const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true, progressToken });
    assert.equal(result.ok, false);
    assert.equal(result.submissionAttempted, false);
    assert.equal(page.submissionClicks, 0);
    assert.deepEqual(page.submissionActivity, []);
    assert.match(result.message, message);
  });
}

test('unknown or thrown outcomes never retry submission', async () => {
  for (const submission of ['silent', 'throws']) {
    const page = draftPage({ submission });
    const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
    assert.equal(result.ok, false);
    assert.equal(result.submissionAttempted, true);
    assert.equal(page.submissionClicks, 1);
    assert.equal(page.route, '#/request-leave');
  }
});

test('keeps an official validation message and leaves the form open', async () => {
  const page = draftPage({ submission: 'validation' });
  const result = await page.run({ operation: 'apply', kind: 'transfer', row, submit: true });
  assert.equal(result.ok, false);
  assert.equal(result.submissionAttempted, true);
  assert.match(result.message, /余额不足/);
  assert.equal(page.submissionClicks, 1);
  assert.equal(page.route, '#/request-leave');
});
