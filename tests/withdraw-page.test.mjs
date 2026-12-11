import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { stageWithdrawal } from '../withdraw-page.mjs';

const form = {
  type: '调休假Transfer Leave', status: 'ACTIVE', start: '2026-11-05 09:00', end: '2026-11-05 10:30',
};

function page({ background = false, duplicate = false, revokeAvailable = true, afterRevoke, confirmationAppearsAt = 0,
  leaveTitle = 'Leave request Form', detailUrl = '#/form-detail?id=test-leave' } = {}) {
  let now = 0;
  let loaded = 1;
  let detail = false;
  let openCount = 0;
  let revokeClicks = 0;
  let confirmationClicks = 0;
  let notice = '';
  const element = (innerText = '', children = []) => ({ innerText, children, getClientRects: () => [{}] });
  const card = start => ({
    ...element(), classList: ['my-form-list', 'state-ACTIVE'],
    querySelector: selector => selector === '.my-form-list-title' ? element(`${leaveTitle} - ${form.type}`) : null,
    querySelectorAll: selector => selector === '.form-list-label' ? [
      element('', [element('Begin Time:'), element(start)]),
      element('', [element('End Time:'), element(form.end)]),
    ] : [],
    click() { openCount++; detail = true; location.hash = detailUrl; },
  });
  const other = '2026-11-05 09:30';
  const cards = [card(background && !duplicate ? other : form.start), card(duplicate || background ? form.start : other)];
  const allTab = { ...element('All (2)'), classList: ['active'] };
  function makeLoader() {
    let top = 0;
    const scrollListeners = new Set();
    return {
      ...element(),
      scrollHeight: 500,
      clientHeight: 100,
      get scrollTop() { return top; },
      set scrollTop(value) {
        top = Math.min(value, 400);
        if (top === 400 && !background) this.dispatchEvent({ type: 'scroll' });
      },
      addEventListener(type, callback) { if (type === 'scroll') scrollListeners.add(callback); },
      removeEventListener(type, callback) { if (type === 'scroll') scrollListeners.delete(callback); },
      dispatchEvent(event) {
        assert.equal(event.type, 'scroll');
        for (const callback of scrollListeners) callback();
        if (top === 400) loaded = 2;
      },
    };
  }
  const loader = makeLoader();
  const remountedLoader = makeLoader();
  const formsPage = {
    ...element(),
    querySelector: selector => selector === '.gui-infinite-loader'
      ? (background && now >= 300 ? remountedLoader : loader) : null,
    querySelectorAll: selector => selector === '.my-form-list' ? cards.slice(0, loaded) : [allTab],
  };
  const confirm = { ...element('Confirm'), click() { confirmationClicks++; } };
  const confirmRevoke = {
    ...element('确认撤销'),
    click() { confirmationClicks++; location.hash = '#/my-forms'; },
  };
  const confirmTitle = element('确定要撤销这张请假单吗？');
  const nativeTitle = element(afterRevoke === 'walle-unrelated' ? '是否确认删除' :
    afterRevoke === 'walle-ambiguous' ? 'Confirm cancellation' :
      afterRevoke === 'walle-english' ? 'Are you sure you want to revoke this form?' : '是否确认撤销');
  const nativeEnglish = ['walle-ambiguous', 'walle-english'].includes(afterRevoke);
  const nativeCancel = { ...element(nativeEnglish ? 'Cancel' : '取消'), classList: ['type-default'] };
  const nativeConfirm = { ...element(nativeEnglish ? 'OK' : '确定'), classList: ['type-light'],
    click() {
      confirmationClicks++;
      notice = '表单撤销成功';
    },
  };
  const nativeDialog = {
    ...element(),
    matches: selector => selector === '.gui-dialog',
    querySelectorAll(selector) {
      if (selector === '.dialog-hd > .dialog-title') return [nativeTitle];
      if (selector === '.dialog-bd > .dialog-content') return [element()];
      if (selector === '.dialog-ft > .gui-btn-group > button.gui-btn.size-medium.appearance-plain[type="button"]') {
        return [nativeCancel, nativeConfirm];
      }
      return [];
    },
  };
  const revokeDialog = {
    ...element(),
    querySelectorAll(selector) {
      if (selector === 'h1, h2, h3, [role="heading"], p') return [confirmTitle];
      if (selector === 'button[type="button"]') return [afterRevoke === 'specific-confirmation' ? confirmRevoke : confirm];
      return [];
    },
  };
  const revoke = {
    ...element('Revoke'),
    click() {
      revokeClicks++;
      if (afterRevoke === 'list') {
        detail = false;
        location.hash = '#/my-forms';
      }
      if (afterRevoke === 'toast') notice = '撤销成功';
    },
  };
  const location = { origin: 'https://feishu30.gaiaworkforce.com', pathname: '/', hash: '#/dashboard' };
  const document = {
    querySelector: selector => selector === '.my-form-page' && !detail ? formsPage : null,
    querySelectorAll(selector) {
      if (selector === '[role="alert"], [role="status"]') return notice ? [element(notice)] : [];
      if (selector === '.gui-toptip[type="success"] .message') return notice ? [element(notice)] : [];
      if (selector === '[role="alertdialog"], [role="dialog"]' || selector === '[role="alertdialog"], [role="dialog"], .gui-dialog') {
        if (selector.includes('.gui-dialog') && detail && (revokeClicks || afterRevoke === 'walle-existing') &&
            !confirmationClicks && now >= confirmationAppearsAt && afterRevoke?.startsWith('walle-')) return [nativeDialog];
        const confirming = ['specific-confirmation', 'unknown-confirmation'].includes(afterRevoke);
        return confirming && revokeClicks && !confirmationClicks ? [revokeDialog] : [];
      }
      if (selector !== '.form-detail-page .layout-sticky-footer-ft .gui-btn-group button.gui-btn.type-light.size-medium.appearance-plain[type="button"]' ||
          !detail || !revokeAvailable) return [];
      return [revoke];
    },
  };
  class TestDate extends Date { static now() { return now; } }
  const context = vm.createContext({ location, document, Date: TestDate, URLSearchParams,
    Event: class { constructor(type) { this.type = type; } },
    setTimeout(resolve, ms) { now += ms; queueMicrotask(resolve); },
  });
  const call = vm.runInContext(`(${stageWithdrawal.toString()})`, context);
  return {
    run: command => call(command ?? { operation: 'withdraw', form }),
    result: () => ({ openCount, revokeClicks }),
    confirmClicks: () => confirmationClicks,
    route: () => location.hash,
  };
}

test('opens the unique matched leave after paging and leaves Revoke for the user', async () => {
  const fixture = page();
  assert.equal((await fixture.run()).ok, true);
  assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 0 });
});

test('locates a later-page leave when the background loader remounts without scrolling events', async () => {
  const fixture = page({ background: true });
  assert.equal((await fixture.run()).ok, true);
  assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 0 });
  assert.equal(fixture.route(), '#/form-detail?id=test-leave');
});

test('refuses to open a duplicate matching leave even when it is on a later page', async () => {
  const fixture = page({ background: true, duplicate: true });
  assert.match((await fixture.run()).message, /无法唯一定位/);
  assert.deepEqual(fixture.result(), { openCount: 0, revokeClicks: 0 });
  assert.equal(fixture.route(), '#/dashboard');
});

test('requires the official detail to expose a Revoke action', async () => {
  const fixture = page({ revokeAvailable: false });
  assert.ok((await fixture.run()).error);
  assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 0 });
  assert.equal(fixture.route(), '#/dashboard');
});

test('submits a confirmed withdrawal once and reports official navigation or a new success notice for verification', async () => {
  for (const [afterRevoke, route] of [['list', '#/my-forms'], ['toast', '#/form-detail?id=test-leave']]) {
    const fixture = page({ afterRevoke });
    const result = await fixture.run({ operation: 'withdraw', form, submit: true });
    assert.equal(result.ok, true);
    assert.equal(result.submitted, true);
    assert.equal(result.submissionAttempted, true);
    assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 1 });
    assert.equal(fixture.route(), route);
  }
});

test('confirms a new official dialog only when it identifies the withdrawal and has a specific withdrawal button', async () => {
  const fixture = page({ afterRevoke: 'specific-confirmation' });
  const result = await fixture.run({ operation: 'withdraw', form, submit: true });
  assert.equal(result.ok, true);
  assert.equal(result.submissionAttempted, true);
  assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 1 });
  assert.equal(fixture.confirmClicks(), 1);
  assert.equal(fixture.route(), '#/my-forms');
});

test('page fallback only withdraws the bound process when an official process ID is available', async () => {
  const detailUrl = '#/form-detail?formType=PROCESSLEAVEFORM&processId=official-leave';
  for (const [expectedProcessId, hash, matches] of [
    ['official-leave', detailUrl, true],
    ['different-leave', detailUrl, false],
    ['official-leave', detailUrl + '&processId=different-leave', false],
  ]) {
    const fixture = page({ afterRevoke: 'toast', detailUrl: hash });
    const result = await fixture.run({ operation: 'withdraw', form, submit: true, expectedProcessId });
    assert.equal(result.submitted === true, matches);
    assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: matches ? 1 : 0 });
  }
});

test('does not retry a withdrawal click or click an unknown official confirmation', async () => {
  const fixture = page({ afterRevoke: 'unknown-confirmation' });
  const result = await fixture.run({ operation: 'withdraw', form, submit: true });
  assert.equal(result.ok, false);
  assert.equal(result.submissionAttempted, true);
  assert.equal(result.error, 'UNCONFIRMED');
  assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 1 });
  assert.equal(fixture.confirmClicks(), 0);
  assert.equal(fixture.route(), '#/form-detail?id=test-leave');
});

test('confirms the official Walle withdrawal dialog and recognizes a new native success toast', async () => {
  for (const afterRevoke of ['walle-revoke', 'walle-english']) {
    const fixture = page({ afterRevoke });
    const result = await fixture.run({ operation: 'withdraw', form, submit: true });
    assert.equal(result.submitted, true);
    assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 1 });
    assert.equal(fixture.confirmClicks(), 1);
    assert.equal(fixture.route(), '#/form-detail?id=test-leave');
  }
});

test('leaves generic Walle confirmations for unrelated actions untouched', async () => {
  for (const afterRevoke of ['walle-unrelated', 'walle-ambiguous']) {
    const fixture = page({ afterRevoke });
    assert.equal((await fixture.run({ operation: 'withdraw', form, submit: true })).error, 'UNCONFIRMED');
    assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 1 });
    assert.equal(fixture.confirmClicks(), 0);
  }
});

test('does not start a withdrawal while an official dialog was already open', async () => {
  const fixture = page({ afterRevoke: 'walle-existing' });
  const result = await fixture.run({ operation: 'withdraw', form, submit: true });
  assert.equal(result.error, 'UNAVAILABLE');
  assert.equal(result.submissionAttempted, undefined);
  assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 0 });
  assert.equal(fixture.confirmClicks(), 0);
});

test('does not click Revoke when withdrawal expires while loading the official record', async () => {
  const fixture = page({ background: true, afterRevoke: 'list' });
  const result = await fixture.run({ operation: 'withdraw', form, submit: true, expiresAt: 500 });
  assert.equal(result.error, 'WITHDRAW_TIMEOUT');
  assert.deepEqual(fixture.result(), { openCount: 0, revokeClicks: 0 });
  assert.equal(fixture.route(), '#/dashboard');
});

test('does not confirm a matching dialog after the withdrawal deadline', async () => {
  const fixture = page({ afterRevoke: 'walle-revoke', confirmationAppearsAt: 350 });
  const result = await fixture.run({ operation: 'withdraw', form, submit: true, expiresAt: 300 });
  assert.equal(result.error, 'UNCONFIRMED');
  assert.equal(result.submissionAttempted, true);
  assert.deepEqual(fixture.result(), { openCount: 1, revokeClicks: 1 });
  assert.equal(fixture.confirmClicks(), 0);
});

test('locates and withdraws the official Chinese 请假申请单 title', async () => {
  const fixture = page({ leaveTitle: '请假申请单', afterRevoke: 'walle-revoke' });
  const result = await fixture.run({ operation: 'withdraw', form, submit: true });
  assert.equal(result.submitted, true);
  assert.equal(fixture.confirmClicks(), 1);
});
