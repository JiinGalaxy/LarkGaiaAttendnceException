import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readWeTimePage } from '../h5-reader.mjs';

function node(text, { children = [], classes = [], select = () => [], click = () => {} } = {}) {
  return {
    innerText: text,
    children,
    classList: classes,
    getClientRects: () => [{}],
    contains(other) { return this === other || children.some(child => child.contains(other)); },
    querySelectorAll: select,
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    click,
  };
}

function testPage({
  incomplete = false,
  signedIn = true,
  transientZero = false,
  reportedExceptions = 2,
  path = '/',
  originalHash = '#/work',
  period = '2026-02-01-2026-02-28',
  formTotal = 2,
  leaveTitle = 'Leave request Form - 调休假Transfer Leave',
  leaveStatus = 'ACTIVE',
  leaveDetails = [],
  leaveDetailHash,
  includeAnotherLeave = false,
  pageSize = 1,
  deferNativeScroll = false,
  firstPageFits = false,
  nativeScrollOnlySignals = false,
  nativeScrollDelay = 0,
  pageDelay = 0,
  mountFormsInMicrotask = false,
  loaderGap = 0,
  refreshedLeaveTitle = leaveTitle,
  formsRefreshStalls = false,
  punchFixtures,
  reopenedPunchFixtures,
  includeLeaveWithPunches = false,
} = {}) {
  if (punchFixtures) formTotal = punchFixtures.length + Number(includeLeaveWithPunches);
  let now = 0;
  let page = originalHash;
  const progress = [];
  let formsMounted = !mountFormsInMicrotask;
  let reportMutation;
  let visibleCount = pageSize;
  let nextPageAt = null;
  let nativeScrollAt = null;
  let loaderReadyAt = 0;
  let syntheticScrolls = 0;
  let pagesLoaded = 0;
  let pagesRequested = 0;
  const hashes = [];
  const activations = [];
  const formActivations = [];
  const openedPunchDetails = [];
  const openedLeaveDetails = [];
  let activePunchDetail;
  const detail = (date, timeLabels) => {
    const left = node('', { children: timeLabels.map(label => node(label)) });
    return node('', {
      children: [node(date + ' | Mon'), node('')],
      select: selector => selector === '.left' ? [left] : [],
    });
  };
  const category = (title, count, children) => {
    const classes = [];
    const header = node('', {
      classes,
      children: [node(title), node(count)],
      click() {
        activations.push(title);
        classes.push('active');
      },
    });
    return node('', {
      children: [header],
      select: selector => selector === '.detail-content' && classes.includes('active') ? children : [],
    });
  };
  const attendancePage = node('', {
    select(selector) {
      if (selector === '.attendance .time') return [node(period)];
      if (selector === '.exception-echarts-wrapper .total') return [node(reportedExceptions + 'Times\nTotal')];
      if (selector === '.single-exception') return [
        category('早退(次)', '1Times', [detail('2026-02-09', ['Scheduled Time 18:00', 'Actual time 16:42'])]),
        category('补卡异常', '1次', [detail('2026-02-10', ['应打卡时间 09:00', '实际打卡时间 --'])]),
        category('迟到(次)', '0Times', []),
      ];
      return [];
    },
  });
  const label = text => node(text);
  const makeForm = (title, status, times) => node('', {
    classes: status ? ['my-form-list', 'state-' + status] : ['my-form-list'],
    select(selector) {
      if (selector === '.my-form-list-title') return [node(title)];
      if (selector === '.form-list-label') return times.map(([name, value]) => node('', {
        children: [label(name), label(value)],
      }));
      return [];
    },
  });
  const leaveTimes = [
    ['Begin Time:', '2026-02-09 16:00'],
    ['End Time:', '2026-02-09 18:00'],
    ...leaveDetails,
  ];
  const makeLeave = (title = leaveTitle) => {
    const card = makeForm(title, leaveStatus, leaveTimes);
    if (leaveDetailHash) card.click = () => {
      openedLeaveDetails.push(leaveDetailHash);
      location.hash = leaveDetailHash;
    };
    return card;
  };
  const leave = makeLeave();
  const exception = makeForm('Exception Application Form', 'COMPLETED', []);
  const secondForm = includeAnotherLeave ? makeForm('Leave request Form - 法定年假 Annual Leave', 'COMPLETED', [
    ['Begin Time:', '2026-02-11 09:00'],
    ['End Time:', '2026-02-11 18:00'],
  ]) : exception;
  const makePunchForms = (fixtures = punchFixtures) => [...(includeLeaveWithPunches ? [makeLeave()] : []), ...fixtures.map(item => {
    const fields = [[item.cardDateLabel ?? 'Date:', item.date], ...(item.cardFields ?? [])];
    if (item.reason) fields.push([item.reasonLabel ?? 'Reasons:', item.reason]);
    if (item.description) fields.push(['详细说明：', item.description]);
    const card = makeForm(item.title, item.status, fields);
    card.click = () => {
      activePunchDetail = item;
      openedPunchDetails.push(item.id);
      location.hash = '#/form-detail?formType=ExceptionHandlingprocess&processId=' + item.id + '&isApprove=false';
    };
    return card;
  })];
  let records = punchFixtures ? makePunchForms() : Array.from({ length: formTotal }, (_value, index) => {
    if (index === 0 || (formTotal > 2 && index === formTotal - 1)) return leave;
    return index === 1 ? secondForm : exception;
  });
  let activeFilter = 'All';
  let refreshAt = null;
  let emptyTitle = node('No requests');
  function changeFormFilter(filter) {
    assert.equal(refreshAt, null, 'the previous filter request must finish first');
    formActivations.push(filter);
    activeFilter = filter;
    if (!(formsRefreshStalls && filter === 'All')) refreshAt = now + 400;
  }
  function loadNext() {
    pagesLoaded++;
    visibleCount += pageSize;
    loaderReadyAt = now + loaderGap;
    nextPageAt = null;
  }
  function beginNextPage() {
    if (incomplete || nextPageAt !== null) return;
    pagesRequested++;
    if (pageDelay) nextPageAt = now + pageDelay;
    else loadNext();
  }
  function makeLoader() {
    const loader = node('', { select: selector => selector === '.gui-loadmore .gui-loading' && nextPageAt !== null ? [node('')] : [] });
    let scrollTop = 0;
    const listeners = new Set();
    const style = new Map();
    loader.style = {
      getPropertyValue: property => style.get(property)?.[0] ?? '',
      getPropertyPriority: property => style.get(property)?.[1] ?? '',
      setProperty: (property, value, priority = '') => style.set(property, [value, priority]),
      removeProperty: property => style.delete(property),
    };
    const naturalHeight = () => firstPageFits && visibleCount <= pageSize ? 250 : 450;
    Object.defineProperties(loader, {
      clientHeight: { get: () => Math.min(firstPageFits ? 300 : 100,
        Number.parseFloat(loader.style.getPropertyValue('max-height')) || Infinity) },
      scrollHeight: { get: () => Math.max(loader.clientHeight, naturalHeight()) },
    });
    loader.addEventListener = (_type, listener) => listeners.add(listener);
    loader.removeEventListener = (_type, listener) => listeners.delete(listener);
    loader.dispatchEvent = event => {
      assert.equal(event.type, 'scroll');
      syntheticScrolls += 1;
      for (const listener of listeners) listener(event);
      if (scrollTop > 0) beginNextPage();
    };
    Object.defineProperty(loader, 'scrollTop', {
      get: () => scrollTop,
      set: value => {
        scrollTop = Math.min(value, loader.scrollHeight - loader.clientHeight);
        if (deferNativeScroll) return;
        if (scrollTop > 0 && nativeScrollDelay) {
          nativeScrollAt = now + nativeScrollDelay;
          return;
        }
        for (const listener of listeners) listener({ type: 'scroll' });
        if (scrollTop > 0 && !nativeScrollOnlySignals) beginNextPage();
      },
    });
    return loader;
  }
  let loader = makeLoader();
  const formsPage = node('', {
    select(selector) {
      const loading = transientZero && now < 300;
      if (selector === '.h5s-form-status li') {
        return [['All', loading ? 0 : formTotal], ['Pending', Math.min(1, formTotal)]].map(([filter, count]) =>
          node(`${filter} (${count})`, {
            classes: filter === activeFilter ? ['active'] : [],
            click: () => changeFormFilter(filter),
          }));
      }
      if (selector === '.gui-infinite-loader' && records.length && now >= loaderReadyAt) return [loader];
      if (selector === '.my-form-list' && !loading) return records.slice(0, visibleCount);
      if (selector === '.empty-prompt .empty-title' && !loading && !records.length) return [emptyTitle];
      return [];
    },
  });
  const location = {
    origin: 'https://feishu30.gaiaworkforce.com',
    pathname: path,
    get hash() { return page; },
    set hash(value) {
      if (mountFormsInMicrotask && value === '#/my-forms') {
        queueMicrotask(() => {
          formsMounted = true;
          reportMutation?.();
        });
      }
      if (value === '#/my-forms' && page.startsWith('#/form-detail?') && reopenedPunchFixtures) {
        records = makePunchForms(reopenedPunchFixtures);
        formTotal = records.length;
        visibleCount = pageSize;
        nextPageAt = null;
        loaderReadyAt = now;
        loader = makeLoader();
      }
      page = value;
      hashes.push(value);
    },
    get search() { throw new Error('Reader accessed the URL query'); },
  };
  const document = {
    documentElement: {},
    querySelector(selector) {
      if (!signedIn) return null;
      if (page === '#/exception' && selector === '.exception-page') return attendancePage;
      if (page === '#/my-forms' && selector === '.my-form-page' && formsMounted) return formsPage;
      return null;
    },
    querySelectorAll(selector) {
      if (selector !== '.form-detail-page' || !page.startsWith('#/form-detail?') || !activePunchDetail) return [];
      const item = activePunchDetail;
      const fields = [[item.detailDateLabel ?? 'Date', item.detailDate ?? item.date], ['Scheduled Time', '12:00'],
        ...(item.time ? [[item.timeLabel ?? 'Actual Attendance Time', item.time]] : [])];
      const groups = fields.map(([title, value]) => node('', {
        select: key => key === '.form-label' ? [node(title)] : key === '.form-field' ? [node(value)] : [],
      }));
      const detail = node('', {
        classes: ['my-form-detail', 'form-detail-page'],
        select: key => key === '.gui-form-group' ? groups : [],
      });
      if (item.siblingDetails) return [detail, node('', { classes: ['form-detail-page'] })];
      if (!item.nestedDetail) return [detail];
      const footer = node('', {
        classes: ['form-detail-page', 'gui-sticky-footer'],
        children: [detail],
        select: key => key === '.gui-form-group' ? groups : [],
      });
      return [footer, detail];
    },
  };
  class TestDate extends Date {
    static now() { return now; }
  }
  const context = vm.createContext({
    location,
    document,
    Date: TestDate,
    URLSearchParams,
    Event: class { constructor(type) { this.type = type; } },
    chrome: { runtime: { sendMessage(message) { progress.push(JSON.parse(JSON.stringify(message))); } } },
    MutationObserver: mountFormsInMicrotask ? class {
      constructor(callback) { this.callback = callback; }
      observe() { reportMutation = this.callback; }
      disconnect() { reportMutation = null; }
    } : undefined,
    clearTimeout,
    setTimeout(callback, delay) {
      if (mountFormsInMicrotask && !formsMounted) {
        return setTimeout(() => { now += delay; callback(); }, 0);
      }
      now += deferNativeScroll ? Math.max(delay, 1000) : delay;
      if (nativeScrollAt !== null && now >= nativeScrollAt) {
        nativeScrollAt = null;
        beginNextPage();
      }
      if (nextPageAt !== null && now >= nextPageAt) {
        loadNext();
        if (loaderGap) loader = makeLoader();
      }
      if (refreshAt !== null && now >= refreshAt) {
        refreshAt = null;
        visibleCount = pageSize;
        const freshLeave = makeLeave(refreshedLeaveTitle);
        records = punchFixtures ? makePunchForms().slice(0, activeFilter === 'Pending' ? 1 : formTotal)
          : activeFilter === 'Pending'
          ? formTotal ? [freshLeave] : []
          : Array.from({ length: formTotal }, (_value, index) => index === 0 ? freshLeave : index === 1 ? secondForm : exception);
        emptyTitle = node('No requests');
      }
      queueMicrotask(callback);
    },
  });
  return {
    activations,
    formActivations,
    hashes,
    progress,
    openedPunchDetails,
    openedLeaveDetails,
    get now() { return now; },
    get syntheticScrolls() { return syntheticScrolls; },
    get pagesLoaded() { return pagesLoaded; },
    get pagesRequested() { return pagesRequested; },
    get loaderMaxHeight() { return loader.style.getPropertyValue('max-height'); },
    async read(options) {
      return JSON.parse(JSON.stringify(await vm.runInContext(`(${readWeTimePage})(${JSON.stringify(options)})`, context)));
    },
  };
}

test('reads every non-empty attendance category and all leave pages through the DOM', async () => {
  const page = testPage();
  const result = await page.read();
  assert.deepEqual(result.period, { start: '2026-02-01', end: '2026-02-28' });
  assert.deepEqual(page.activations, ['早退(次)', '补卡异常']);
  assert.deepEqual(page.hashes, ['#/exception', '#/my-forms', '#/work']);
  assert.equal(result.exceptions.length, 2);
  assert.equal(result.exceptions[0].expected, '18:00');
  assert.equal(result.exceptions[0].actual, '16:42');
  assert.equal(result.exceptions[1].expected, '09:00');
  assert.equal(result.exceptions[1].actual, undefined);
  assert.equal(result.formCount, 2);
  assert.equal(result.forms.length, 1);
  const [form] = result.forms;
  assert.deepEqual({ type: form.type, status: form.status, start: form.start, end: form.end }, {
    type: '调休假Transfer Leave', status: 'ACTIVE', start: '2026-02-09 16:00', end: '2026-02-09 18:00',
  });
});

test('returns each official leave description verbatim with its own record', async () => {
  const description = '个人事务\n需要提前  两小时离开';
  for (const label of ['Detailed Description:', '详细说明：', 'form.expound:']) {
    const page = testPage({ includeAnotherLeave: true, leaveDetails: [[label, `  ${description} \n`]] });
    for (const options of [undefined, { formsOnly: true }]) {
      const { forms } = await page.read(options);
      assert.equal(forms[0].description, description);
      assert.equal(forms[1].description, undefined);
    }
  }
});

test('keeps a leave without a detailed description when the official placeholder is blank', async () => {
  for (const value of ['', '  ', '--']) {
    const { forms } = await testPage({ leaveDetails: [['Detailed Description:', value]] }).read();
    assert.equal(forms.length, 1);
    assert.equal(forms[0].description, undefined);
  }
});

test('reads explicit leave reasons independently of descriptions in official cards', async () => {
  for (const label of ['Reason:', 'Leave Reason:', '请假原因：']) {
    const page = testPage({ includeAnotherLeave: true,
      leaveDetails: [[label, ' 就医 '], ['详细说明：', '预约']] });
    const { forms } = await page.read();
    assert.equal(forms[0].reason, '就医');
    assert.equal(forms[0].description, '预约');
    assert.ok(!Object.hasOwn(forms[1], 'reason'));
  }
  const { forms } = await testPage({ leaveDetails: [['请假原因：', '—']] }).read();
  assert.ok(!Object.hasOwn(forms[0], 'reason'));
});

test('loads all 27 records when the background page does not deliver native scroll events', async () => {
  const page = testPage({ formTotal: 27, pageSize: 10, deferNativeScroll: true, pageDelay: 1000 });
  const result = await page.read();
  assert.equal(result.formCount, 27);
  assert.equal(result.forms.at(-1).id, 'form-26');
  assert.equal(page.syntheticScrolls, 2);
  assert.equal(page.pagesRequested, 2);
  assert.ok(page.now <= 4000, `background pagination took ${page.now} ms`);
  assert.equal(page.hashes.at(-1), '#/work');
});

test('a late native scroll does not send an extra request after the early fallback starts loading', async () => {
  const page = testPage({ formTotal: 27, pageSize: 10, pageDelay: 700, nativeScrollDelay: 500 });
  const result = await page.read();

  assert.equal(result.formCount, 27);
  assert.equal(result.forms.at(-1).id, 'form-26');
  assert.equal(page.syntheticScrolls, 2);
  assert.equal(page.pagesRequested, 2);
});

test('waits for the scroll container to remount and avoids duplicate requests after native scroll', async () => {
  const page = testPage({ formTotal: 27, pageSize: 10, pageDelay: 2200, loaderGap: 1000 });
  const result = await page.read();
  assert.equal(result.formCount, 27);
  assert.equal(result.forms.at(-1).id, 'form-26');
  assert.equal(page.syntheticScrolls, 0);
});

test('loads all 27 forms when the first 10 fit the viewport and the official loader requires nonzero scroll', async () => {
  const page = testPage({ formTotal: 27, pageSize: 10, firstPageFits: true, deferNativeScroll: true, pageDelay: 1000 });
  const result = await page.read();

  assert.equal(result.formCount, 27);
  assert.equal(result.forms.at(-1).id, 'form-26');
  assert.equal(page.pagesLoaded, 2);
  assert.equal(page.loaderMaxHeight, '');
});

test('requests pagination if a native scroll event never starts the official loader', async () => {
  const page = testPage({ formTotal: 27, pageSize: 10, nativeScrollOnlySignals: true, pageDelay: 1000 });
  const result = await page.read();

  assert.equal(result.formCount, 27);
  assert.equal(result.forms.at(-1).id, 'form-26');
  assert.equal(page.syntheticScrolls, 2);
});

test('returns only display-safe loaded cards and verified attendance when paging stops', async () => {
  const page = testPage({ incomplete: true });
  const result = await page.read();
  assert.equal(result.error, 'INCOMPLETE');
  assert.match(result.message, /当前筛选范围.*已读取 1 条.*共 2 条/);
  assert.equal(result.exceptions.length, 2);
  assert.deepEqual(result.period, { start: '2026-02-01', end: '2026-02-28' });
  assert.equal(result.forms, undefined);
  assert.deepEqual(result.partialForms, { formCount: 2, loadedCount: 1,
    forms: [{ id: 'form-0', type: '调休假Transfer Leave', status: 'ACTIVE',
      start: '2026-02-09 16:00', end: '2026-02-09 18:00', sourceOrder: 0 }] });
  assert.equal(page.hashes.at(-1), '#/work');
});

test('reads only the complete official forms list for a post-write verification', async () => {
  const page = testPage({ reportedExceptions: 3 });
  const result = await page.read({ formsOnly: true });
  assert.equal(result.formCount, 2);
  assert.equal(result.forms.length, 1);
  assert.equal(result.exceptions, undefined);
  assert.deepEqual(page.activations, []);
  assert.deepEqual(page.formActivations, ['Pending', 'All']);
  assert.deepEqual(page.hashes, ['#/my-forms', '#/work']);
});

const identifyLeave = {
  processId: 'identified-leave', type: '调休假Transfer Leave', status: 'CANCEL',
  start: '2026-02-09 16:00', end: '2026-02-09 18:00',
};
const leaveDetailHash = '#/form-detail?formType=PROCESSLEAVEFORM&processId=identified-leave&isApprove=false';

test('identifies only the unique official leave in both complete page reads', async () => {
  for (const formsOnly of [false, true]) {
    const page = testPage({ leaveStatus: 'CANCEL', leaveDetailHash, includeAnotherLeave: true });
    const result = await page.read({ formsOnly, identifyLeave });

    assert.deepEqual(result.forms.map(form => form.processId), ['identified-leave', undefined]);
    assert.deepEqual(page.openedLeaveDetails, [leaveDetailHash]);
    assert.equal(page.hashes.at(-1), '#/work');
  }
});

test('leaves every ID untouched when the unique card opens a different ID or form type', async () => {
  for (const hash of [leaveDetailHash.replace('identified-leave', 'different-leave'),
    leaveDetailHash.replace('PROCESSLEAVEFORM', 'ExceptionHandlingprocess'),
    leaveDetailHash + '&processId=different-leave']) {
    const page = testPage({ leaveStatus: 'CANCEL', leaveDetailHash: hash });
    const result = await page.read({ formsOnly: true, identifyLeave });

    assert.equal(result.forms[0].processId, undefined);
    assert.deepEqual(page.openedLeaveDetails, [hash]);
    assert.equal(page.hashes.at(-1), '#/work');
  }
});

test('does not open any detail when the selected status or unique tuple cannot be verified', async () => {
  for (const settings of [{ leaveStatus: 'ACTIVE' }, { leaveStatus: 'CANCEL', formTotal: 3 }]) {
    const page = testPage({ ...settings, leaveDetailHash });
    const result = await page.read({ identifyLeave });

    assert.ok(result.forms.every(form => form.processId === undefined));
    assert.deepEqual(page.openedLeaveDetails, []);
    assert.equal(page.hashes.at(-1), '#/work');
  }
});

test('rebinds current form cards for punch reads after identifying a leave', async () => {
  const punches = [{ id: 'first-punch', title: 'Exception Complaint Form', date: '2026-02-09', time: '09:00', status: 'ACTIVE' }];
  const page = testPage({ includeLeaveWithPunches: true, leaveStatus: 'CANCEL', leaveDetailHash,
    punchFixtures: punches, reopenedPunchFixtures: punches });

  const result = await page.read({ includePunches: true, identifyLeave });

  assert.equal(result.forms[0].processId, 'identified-leave');
  assert.deepEqual(result.punchForms.map(form => form.id), ['first-punch']);
  assert.deepEqual(page.openedLeaveDetails, [leaveDetailHash]);
  assert.deepEqual(page.openedPunchDetails, ['first-punch']);
  assert.equal(page.hashes.at(-1), '#/work');
});

const punchDate = '2026-12-03';
const punchOnly = { punchOnly: true, punchDate, refreshForms: true };

test('reads exact modified punch times and stable official IDs only for the requested day', async () => {
  const page = testPage({ punchFixtures: [
    { id: 'first-id', title: 'Exception Complaint Form - 上班未刷卡', date: punchDate, time: '09:00', status: 'ACTIVE' },
    { id: 'second-id', title: '异常申诉单 - 下班未刷卡', date: punchDate, time: `${punchDate} 18:00:00`,
      status: 'COMPLETED', cardDateLabel: '发生时间：', detailDateLabel: '发生时间', timeLabel: '应修改时间' },
    { id: 'other-day', title: 'Exception Complaint Form', date: '2026-12-04', time: '18:00', status: 'ACTIVE' },
  ] });
  const result = await page.read(punchOnly);
  assert.equal(result.complete, true);
  assert.deepEqual(result.punchForms, [
    { id: 'first-id', date: punchDate, time: '09:00', status: 'ACTIVE', direction: 'arrival' },
    { id: 'second-id', date: punchDate, time: '18:00', status: 'COMPLETED', direction: 'departure' },
  ]);
  assert.deepEqual(page.openedPunchDetails, ['first-id', 'second-id']);
  assert.deepEqual(page.activations, []);
  assert.equal(page.hashes.at(-1), '#/work');
});

test('after fully verifying the official list, reloads only enough pages to rebind the next punch card', async () => {
  const fixtures = Array.from({ length: 8 }, (_, index) => ({
    id: `punch-${index}`,
    title: 'Exception Complaint Form',
    date: index === 0 || index === 2 ? punchDate : '2026-12-04',
    time: index === 0 ? '09:00' : '18:00',
    status: 'ACTIVE',
  }));
  const page = testPage({ pageSize: 2, punchFixtures: fixtures, reopenedPunchFixtures: fixtures });

  const result = await page.read(punchOnly);

  assert.equal(result.complete, true);
  assert.deepEqual(result.punchForms.map(form => form.id), ['punch-0', 'punch-2']);
  assert.deepEqual(page.openedPunchDetails, ['punch-0', 'punch-2']);
  assert.equal(page.pagesLoaded, 4);
});

test('leaves punch coverage incomplete when the official count changes while a detail is open', async () => {
  const fixtures = [
    { id: 'first', title: 'Exception Complaint Form', date: '2026-02-09', time: '09:00', status: 'ACTIVE' },
    { id: 'second', title: 'Exception Complaint Form', date: '2026-02-09', time: '18:00', status: 'ACTIVE' },
  ];
  const reopened = [...fixtures, { ...fixtures[0], id: 'newly-added', date: '2026-02-10' }];
  const page = testPage({ includeLeaveWithPunches: true, punchFixtures: fixtures, reopenedPunchFixtures: reopened });

  const result = await page.read({ includePunches: true });

  assert.equal(result.punchComplete, false);
  assert.deepEqual(result.punchCompleteDates, []);
  assert.deepEqual(result.punchForms.map(form => form.id), ['first']);
  assert.deepEqual(page.openedPunchDetails, ['first']);
  assert.equal(result.forms.length, 1);
});

test('does not open a different punch when the remounted list reorders with the same total', async () => {
  const first = { id: 'first', title: 'Exception Complaint Form', date: '2026-02-09', time: '09:00', status: 'ACTIVE' };
  const second = { ...first, id: 'second', date: '2026-02-10', time: '18:00' };
  const unrelated = { ...first, id: 'unrelated', date: '2026-02-12' };
  const page = testPage({ punchFixtures: [first, second, unrelated], reopenedPunchFixtures: [first, unrelated, second] });

  const result = await page.read({ includePunches: true });

  assert.equal(result.punchComplete, false);
  assert.deepEqual(result.punchCompleteDates, ['2026-02-09']);
  assert.deepEqual(result.punchForms.map(form => form.id), ['first']);
  assert.deepEqual(page.openedPunchDetails, ['first']);
});

test('complete punch reads distinguish no candidate from an unreadable corrected time', async () => {
  const fixture = { id: 'no-exact-time', title: 'Exception Complaint Form', date: punchDate, status: 'ACTIVE' };
  const outside = testPage({ punchFixtures: [fixture] });
  const absent = await outside.read({ ...punchOnly, punchDate: '2026-12-04' });
  assert.equal(absent.complete, true);
  assert.deepEqual(absent.punchForms, []);
  assert.deepEqual(outside.openedPunchDetails, []);

  const unresolved = testPage({ punchFixtures: [fixture] });
  const unknown = await unresolved.read(punchOnly);
  assert.equal(unknown.complete, false);
  assert.deepEqual(unknown.punchForms, []);
  assert.deepEqual(unresolved.openedPunchDetails, ['no-exact-time']);
  assert.equal(unresolved.hashes.at(-1), '#/work');

  const empty = await testPage({ punchFixtures: [] }).read(punchOnly);
  assert.equal(empty.complete, true);
  assert.deepEqual(empty.punchForms, []);
});

test('ignores retired punch details and fails closed on a relevant unknown status', async () => {
  const item = { title: 'Exception Complaint Form', date: punchDate };
  const retired = testPage({ punchFixtures: [
    { ...item, id: 'retired', status: 'CANCEL' },
    { ...item, id: 'rejected', status: 'REJECT' },
  ] });
  const absent = await retired.read(punchOnly);
  assert.equal(absent.complete, true);
  assert.deepEqual(absent.punchForms, []);
  assert.deepEqual(retired.openedPunchDetails, []);

  const unknown = testPage({ punchFixtures: [{ ...item, id: 'unknown', status: 'UNKNOWN' }] });
  assert.equal((await unknown.read(punchOnly)).complete, false);
  assert.deepEqual(unknown.openedPunchDetails, []);
});

test('includes punch applications for anomaly dates with the same verified attendance and leave read', async () => {
  const page = testPage({ includeLeaveWithPunches: true, punchFixtures: [
    { id: 'shown-retired', title: '异常申诉单 - 下班未刷卡', date: '2026-02-09', time: '18:00', status: 'CANCEL' },
    { id: 'shown-active', title: 'Exception Complaint Form - 上班未刷卡', date: '2026-02-10', time: '09:00', status: 'ACTIVE',
      reason: '其他', description: '漏打卡补卡\n备注' },
    { id: 'outside', title: 'Exception Complaint Form', date: '2026-02-12', time: '18:00', status: 'ACTIVE' },
  ] });
  const result = await page.read({ includePunches: true, refreshForms: true });
  assert.equal(result.punchComplete, true);
  assert.deepEqual(result.punchCompleteDates, ['2026-02-09', '2026-02-10']);
  assert.equal(result.exceptions.length, 2);
  assert.equal(result.forms.length, 1);
  assert.equal(result.formCount, 4);
  assert.deepEqual(result.punchForms, [
    { id: 'shown-retired', date: '2026-02-09', time: '18:00', status: 'CANCEL', direction: 'departure', sourceOrder: 1 },
    { id: 'shown-active', date: '2026-02-10', time: '09:00', status: 'ACTIVE', direction: 'arrival',
      reason: '其他', description: '漏打卡补卡\n备注', sourceOrder: 2 },
  ]);
  assert.deepEqual(page.formActivations, ['Pending', 'All']);
  assert.deepEqual(page.openedPunchDetails, ['shown-retired', 'shown-active']);
  assert.equal(page.hashes.at(-1), '#/work');
});

test('extracts explicit creation and submission timestamps from the visible leave and punch cards', async () => {
  const page = testPage({ includeLeaveWithPunches: true,
    leaveDetails: [['Submitted at:', '2026-02-12 13:05:28'], ['创建时间：', '2026-02-11 8:05:23']],
    punchFixtures: [{ id: 'punch-created', title: 'Exception Complaint Form', date: '2026-02-10', time: '09:00',
      status: 'ACTIVE', cardFields: [['Application Time:', '2026-02-12T02:00:31Z']] }],
  });
  const result = await page.read({ includePunches: true });
  assert.equal(result.forms[0].createdAt, Date.parse('2026-02-11T00:05:23Z'));
  assert.equal(result.punchForms[0].createdAt, Date.parse('2026-02-12T02:00:31Z'));
});

test('reads a canceled punch through the official nested detail and keeps the neighboring leave status separate', async () => {
  const date = '2026-02-09';
  const page = testPage({ includeLeaveWithPunches: true, punchFixtures: [{
    id: 'cancelled-detail', title: 'Exception application form - 下班未刷卡Card Unread',
    date, time: '18:00', status: 'CANCEL', nestedDetail: true,
    reasonLabel: 'Abnormal Reason:', reason: '其他', description: '漏打卡补卡',
  }] });
  const result = await page.read({ includePunches: true, refreshForms: true });
  assert.equal(result.punchComplete, true);
  assert.deepEqual(result.punchForms, [{
    id: 'cancelled-detail', date, time: '18:00', status: 'CANCEL', direction: 'departure',
    reason: '其他', description: '漏打卡补卡', sourceOrder: 1,
  }]);
  assert.equal(result.forms[0].status, 'ACTIVE');
  assert.deepEqual(page.openedPunchDetails, ['cancelled-detail']);
  assert.equal(page.hashes.at(-1), '#/work');
});

test('keeps distinct visible detail panels ambiguous while accepting the official alternate modified-time label', async () => {
  const date = '2026-02-09';
  const setup = { id: 'alternate-detail', title: 'Exception Complaint Form', date, time: '18:00', status: 'CANCEL',
    timeLabel: 'Adjust swipe time' };
  const alternate = await testPage({ punchFixtures: [setup] }).read({ includePunches: true });
  assert.equal(alternate.punchForms[0]?.time, '18:00');
  const sibling = await testPage({ punchFixtures: [{ ...setup, siblingDetails: true }] }).read({ includePunches: true });
  assert.equal(sibling.punchComplete, false);
  assert.deepEqual(sibling.punchForms, []);
});

test('retains verified attendance, leave and readable punches after a partial punch detail read', async () => {
  const page = testPage({ includeLeaveWithPunches: true, punchFixtures: [
    { id: 'missing-time', title: 'Exception Complaint Form', date: '2026-02-09', status: 'ACTIVE' },
    { id: 'readable', title: 'Exception Complaint Form', date: '2026-02-10', time: '09:00', status: 'REJECT' },
  ] });
  const result = await page.read({ includePunches: true });
  assert.equal(result.punchComplete, false);
  assert.deepEqual(result.punchCompleteDates, ['2026-02-10']);
  assert.equal(result.exceptions.length, 2);
  assert.equal(result.forms.length, 1);
  assert.deepEqual(result.punchForms, [
    { id: 'readable', date: '2026-02-10', time: '09:00', status: 'REJECT', sourceOrder: 2 },
  ]);
  assert.deepEqual(page.openedPunchDetails, ['missing-time', 'readable']);
  assert.equal(page.hashes.at(-1), '#/work');
});

test('an official punch title containing Early Leave is kept out of the leave parser', async () => {
  const page = testPage({ includeLeaveWithPunches: true, punchFixtures: [
    { id: 'punch-early', title: 'Exception Complaint Form - Early Leave', date: '2026-02-09', time: '18:00', status: 'ACTIVE' },
  ] });
  const result = await page.read({ includePunches: true });
  assert.equal(result.error, undefined);
  assert.equal(result.forms.length, 1);
  assert.equal(result.punchForms[0]?.id, 'punch-early');
});

test('a punch detail deadline preserves the already verified attendance and leave data', async () => {
  const page = testPage({ includeLeaveWithPunches: true, punchFixtures: [
    { id: 'missing-time', title: 'Exception Complaint Form', date: '2026-02-09', status: 'ACTIVE' },
  ] });
  const result = await page.read({ includePunches: true, deadline: 1000 });
  assert.equal(result.punchComplete, false);
  assert.deepEqual(result.punchCompleteDates, ['2026-02-10']);
  assert.equal(result.exceptions.length, 2);
  assert.equal(result.forms.length, 1);
  assert.deepEqual(result.punchForms, []);
  assert.equal(page.hashes.at(-1), '#/work');
});

test('caps display-only detail time and retains dates with no candidates in the verified date list', async () => {
  const page = testPage({ includeLeaveWithPunches: true, pageSize: 8,
    punchFixtures: Array.from({ length: 7 }, (_, index) => ({
      id: `missing-time-${index}`, title: 'Exception Complaint Form', date: '2026-02-09', status: 'ACTIVE',
    })),
  });
  const result = await page.read({ includePunches: true });
  assert.equal(result.punchComplete, false);
  assert.deepEqual(result.punchCompleteDates, ['2026-02-10']);
  assert.equal(result.forms.length, 1);
  assert.equal(page.now, 25_000);
  assert.equal(page.openedPunchDetails.length, 5);
  assert.equal(page.hashes.at(-1), '#/work');
});

test('reads only fresh attendance exceptions and restores the source route', async () => {
  const page = testPage({ incomplete: true });
  const result = await page.read({ exceptionsOnly: true });
  assert.deepEqual(result.period, { start: '2026-02-01', end: '2026-02-28' });
  assert.equal(result.exceptions.length, 2);
  assert.equal(result.forms, undefined);
  assert.equal(result.formCount, undefined);
  assert.deepEqual(page.activations, ['早退(次)', '补卡异常']);
  assert.deepEqual(page.formActivations, []);
  assert.deepEqual(page.hashes, ['#/exception', '#/work']);
});

test('cleans up a stalled attendance-only read before the caller deadline', async () => {
  const page = testPage({ reportedExceptions: 3 });
  const result = await page.read({ exceptionsOnly: true, deadline: 950 });
  assert.equal(result.error, 'INCOMPLETE');
  assert.match(result.message, /读取 WE-Time 考勤异常超时/);
  assert.equal(page.now, 700);
  assert.deepEqual(page.formActivations, []);
  assert.deepEqual(page.hashes, ['#/exception', '#/work']);
  assert.notEqual((await page.read({ exceptionsOnly: true })).error, 'BUSY');
});

test('reads a newly mounted form list on the DOM change without waiting for a polling tick', async () => {
  const page = testPage({ mountFormsInMicrotask: true, formTotal: 1 });
  const result = await page.read();
  assert.equal(result.formCount, 1);
  assert.equal(page.now, 0);
});

test('reports verified partial pages while matching continues through the complete official list', async () => {
  const page = testPage({ formTotal: 27, pageSize: 10 });
  const token = '7fb7283d-6989-4e05-bbc9-06df05c88162';
  const result = await page.read({ includePunches: true, progressToken: token });
  assert.equal(result.formCount, 27);
  assert.deepEqual(page.progress.map(message => message.stage), ['exceptions', 'form-pages', 'form-pages', 'forms']);
  const pages = page.progress.filter(message => message.stage === 'form-pages');
  assert.deepEqual(pages.map(message => message.data.partialForms.loadedCount), [10, 20]);
  assert.deepEqual(pages.map(message => message.data.partialForms.formCount), [27, 27]);
  assert.equal(pages[0].data.partialForms.forms[0].status, 'ACTIVE');
  assert.equal(pages[0].token, token);
});

test('recognizes the Chinese approval form title in the refreshed forms list', async () => {
  const page = testPage({ leaveTitle: '请假申请单 - 调休假Transfer Leave' });
  const result = await page.read({ formsOnly: true });
  assert.equal(result.forms[0]?.type, '调休假Transfer Leave');
});

test('preserves a COMPLETING leave and reads the other leave in the same official list', async () => {
  const page = testPage({ leaveStatus: 'COMPLETING', includeAnotherLeave: true });
  const result = await page.read({ formsOnly: true });
  assert.equal(result.formCount, 2);
  assert.deepEqual(result.forms.map(({ type, status }) => ({ type, status })), [
    { type: '调休假Transfer Leave', status: 'COMPLETING' },
    { type: '法定年假 Annual Leave', status: 'COMPLETED' },
  ]);
});

test('requests fresh official forms even when an already-open list has the same count', async () => {
  const page = testPage({ originalHash: '#/my-forms', refreshedLeaveTitle: 'Leave request Form - 法定年假 Annual Leave' });
  const result = await page.read({ formsOnly: true });
  assert.equal(result.forms[0]?.type, '法定年假 Annual Leave');
  assert.deepEqual(page.formActivations, ['Pending', 'All']);
  assert.deepEqual(page.hashes, []);
});

test('keeps cached cards out of a fresh read when the official refresh stalls', async () => {
  const page = testPage({ originalHash: '#/my-forms', formsRefreshStalls: true });
  const result = await page.read({ formsOnly: true });
  assert.equal(result.error, 'INCOMPLETE');
  assert.equal(result.forms, undefined);
  assert.deepEqual(page.formActivations, ['Pending', 'All']);
});

test('verifies an empty official forms list after a new result arrives for both filters', async () => {
  const page = testPage({ formTotal: 0 });
  assert.deepEqual(await page.read({ formsOnly: true }), { forms: [], formCount: 0 });
  assert.deepEqual(page.formActivations, ['Pending', 'All']);
});

test('refreshes all official forms across pages together with the attendance snapshot', async () => {
  const page = testPage({
    formTotal: 27,
    pageSize: 10,
    deferNativeScroll: true,
    pageDelay: 1000,
    refreshedLeaveTitle: 'Leave request Form - 法定年假 Annual Leave',
  });
  const result = await page.read({ refreshForms: true });
  assert.equal(result.exceptions.length, 2);
  assert.equal(result.formCount, 27);
  assert.equal(result.forms[0]?.type, '法定年假 Annual Leave');
  assert.equal(page.syntheticScrolls, 2);
  assert.deepEqual(page.formActivations, ['Pending', 'All']);
  assert.deepEqual(page.hashes, ['#/exception', '#/my-forms', '#/work']);
});

test('stops a stalled forms refresh before the caller deadline and releases the page lock', async () => {
  const page = testPage({ formsRefreshStalls: true });
  const result = await page.read({ formsOnly: true, deadline: 1500 });
  assert.equal(result.error, 'INCOMPLETE');
  assert.equal(result.forms, undefined);
  assert.equal(page.now, 1250);
  assert.deepEqual(page.hashes, ['#/my-forms', '#/work']);
  assert.notEqual((await page.read()).error, 'BUSY');
});

test('applies a caller deadline while fetching later forms pages', async () => {
  const page = testPage({ formTotal: 27, pageSize: 10, pageDelay: 9000 });
  const result = await page.read({ formsOnly: true, deadline: 2300 });
  assert.equal(result.error, 'INCOMPLETE');
  assert.equal(result.forms, undefined);
  assert.equal(result.exceptions, undefined);
  assert.equal(result.partialForms?.formCount, 27);
  assert.equal(result.partialForms?.loadedCount, 10);
  assert.equal(result.partialForms?.forms.length, 1);
  assert.equal(page.now, 2050);
  assert.deepEqual(page.formActivations, ['Pending', 'All']);
  assert.deepEqual(page.hashes, ['#/my-forms', '#/work']);
});

test('avoids navigating or changing filters when the caller deadline has elapsed', async () => {
  const page = testPage();
  const result = await page.read({ formsOnly: true, deadline: 0 });
  assert.equal(result.error, 'INCOMPLETE');
  assert.deepEqual(page.hashes, []);
  assert.deepEqual(page.formActivations, []);
});

test('reports a missing signed-in page and restores the original route', async () => {
  const page = testPage({ signedIn: false });
  assert.equal((await page.read()).error, 'LOGIN_REQUIRED');
  assert.deepEqual(page.hashes, ['#/exception', '#/work']);
});

test('does not accept the transient zero from the forms loading screen', async () => {
  const result = await testPage({ transientZero: true }).read();
  assert.equal(result.formCount, 2);
  assert.equal(result.forms.length, 1);
});

test('rejects a list of categories that accounts for fewer exceptions than the official total', async () => {
  const result = await testPage({ reportedExceptions: 3 }).read();
  assert.equal(result.error, 'INCOMPLETE');
  assert.equal(result.exceptions, undefined);
});

test('avoids changing any routes on an unsupported path', async () => {
  const page = testPage({ path: '/not-the-we-time-app' });
  assert.equal((await page.read()).error, 'UNAVAILABLE');
  assert.deepEqual(page.hashes, []);
});

test('leaves an open official leave draft in place', async () => {
  const page = testPage({ originalHash: '#/request-leave' });
  assert.equal((await page.read()).error, 'DRAFT_OPEN');
  assert.deepEqual(page.hashes, []);
});

test('allows only one concurrent read per document', async () => {
  const page = testPage();
  const first = page.read();
  assert.equal((await page.read()).error, 'BUSY');
  assert.equal((await first).formCount, 2);
  assert.equal((await page.read()).formCount, 2);
});
