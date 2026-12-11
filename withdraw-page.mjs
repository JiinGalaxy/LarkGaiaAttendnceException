// Chromium serializes this function for the extension's isolated world.
export async function stageWithdrawal(command) {
  const trusted = () => location.origin === 'https://feishu30.gaiaworkforce.com' && location.pathname === '/';
  const error = (code, message) => ({ error: code, message });
  const lock = '__larkGaiaAttendanceReadInProgress';
  const listRoute = '#/my-forms';
  const detailRoute = /^#\/form-detail(?:[/?]|$)/;
  const revokeControl = '.form-detail-page .layout-sticky-footer-ft .gui-btn-group button.gui-btn.type-light.size-medium.appearance-plain[type="button"]';
  const expiresAt = command?.expiresAt === undefined ? Infinity : command.expiresAt;
  const timedOut = Symbol();
  const visible = element => Boolean(element?.getClientRects().length);
  const text = element => (element?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const find = (element, selector) => [...element.querySelectorAll(selector)].filter(visible);
  const revokeLabel = /^(?:revoke|撤销|撤回|撤销申请|撤回申请)$/i;
  const notices = () => [
    ...find(document, '[role="alert"], [role="status"]'),
    ...find(document, '.gui-toptip[type="success"] .message'),
    ...find(document, '.gui-toptip[type="error"] .message'),
  ].map(text).filter(Boolean);
  const dialogs = () => find(document, '[role="alertdialog"], [role="dialog"], .gui-dialog');

  function usable(button) {
    if (button.disabled || button.matches?.(':disabled') || button.closest?.('[hidden], [aria-hidden="true"]') ||
        button.getAttribute?.('aria-disabled') === 'true') return false;
    if (typeof getComputedStyle !== 'function') return true;
    const style = getComputedStyle(button);
    return style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.pointerEvents !== 'none';
  }

  function revokeAction() {
    const buttons = find(document, revokeControl).filter(button => usable(button) && revokeLabel.test(text(button)));
    return buttons.length === 1 ? buttons[0] : null;
  }

  function revokeConfirmation() {
    const opened = dialogs();
    if (opened.length !== 1) return null;
    const [dialog] = opened;
    const question = /^(?:(?:are you sure (?:you want )?to|do you want to) revoke this (?:leave )?(?:request|application)|(?:你|您)?(?:确定要?|确认|是否要?)(?:撤销|撤回)(?:这|该|此)(?:张|份)?(?:请假单|请假申请|申请|表单)(?:吗)?)[?？]?$/i;
    if (dialog.matches?.('.gui-dialog')) {
      // The official Revoke handler opens a Walle Dialog with a title, empty content and Cancel/OK.
      const titles = find(dialog, '.dialog-hd > .dialog-title');
      if (titles.length !== 1) return null;
      const title = text(titles[0]);
      const chineseQuestion = /^(?:是否(?:确认|確定|確認|确定)|确认|確認)(?:撤销|撤銷|撤回)[?？。.!！]?$/;
      const revokeQuestion = /^(?:confirm (?:revocation|withdrawal)|(?:are you sure (?:you want )?to|do you want to|confirm to|whether to|confirm) (?:revoke|withdraw)(?: (?:(?:this|the) )?(?:leave )?(?:form|request|application))?)[?.!]?$/i;
      const cancelQuestion = /^(?:(?:are you sure (?:you want )?to|do you want to|confirm to|whether to|confirm) )?cancel (?:(?:this|the) )?(?:leave )?(?:form|request|application)[?.!]?$/i;
      if (!chineseQuestion.test(title) && !revokeQuestion.test(title) && !cancelQuestion.test(title) && !question.test(title)) return null;
      const contents = dialog.querySelectorAll('.dialog-bd > .dialog-content');
      if (contents.length !== 1 || text(contents[0]) || contents[0].children.length) return null;
      const buttons = find(dialog, '.dialog-ft > .gui-btn-group > button.gui-btn.size-medium.appearance-plain[type="button"]');
      if (buttons.length !== 2 || !buttons.every(usable)) return null;
      const [cancel, confirm] = buttons;
      return [...cancel.classList].includes('type-default') && /^(?:cancel|取消)$/i.test(text(cancel)) &&
        [...confirm.classList].includes('type-light') && /^(?:ok|confirm|确定|確定|確認|确认)$/i.test(text(confirm)) ? confirm : null;
    }
    if (!find(dialog, 'h1, h2, h3, [role="heading"], p').some(element => question.test(text(element)))) return null;
    const label = /^(?:confirm (?:revoke|withdrawal)|确认(?:撤销|撤回)(?:申请)?)$/i;
    const buttons = find(dialog, 'button[type="button"]').filter(button => usable(button) && label.test(text(button)));
    return buttons.length === 1 ? buttons[0] : null;
  }

  function dateTime(value) {
    if (typeof value !== 'string') return null;
    const match = value.match(/^(\d{4}-\d{2}-\d{2})[ T]([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
    if (!match) return null;
    const date = new Date(match[1] + 'T00:00:00Z');
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) return null;
    return match[1] + ' ' + match[2].padStart(2, '0') + ':' + match[3];
  }

  function requireTime() {
    if (Date.now() >= expiresAt) throw timedOut;
  }

  async function waitFor(callback, { inList = true, timeout = 6000 } = {}) {
    const deadline = Math.min(Date.now() + timeout, expiresAt);
    while (trusted() && (!inList || location.hash === listRoute)) {
      requireTime();
      const result = callback();
      if (result) return result;
      if (Date.now() >= deadline) return null;
      await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(0, deadline - Date.now()))));
    }
    return null;
  }

  async function readNextFormPage(page, cards, previousCount, timeout) {
    let loader;
    let scrolled = false;
    let signalAfter;
    const onScroll = () => { scrolled = true; };

    try {
      return await waitFor(() => {
        const loaded = cards();
        if (loaded.length > previousCount) return loaded;
        const current = page.querySelector('.gui-infinite-loader');
        if (!visible(current)) return null;
        const bottom = Math.max(0, current.scrollHeight - current.clientHeight);
        if (current !== loader) {
          loader?.removeEventListener('scroll', onScroll);
          loader = current;
          scrolled = false;
          signalAfter = Date.now() + 1200;
          loader.addEventListener('scroll', onScroll);
          loader.scrollTop = bottom;
        } else if (!scrolled && Date.now() >= signalAfter && loader.scrollTop >= bottom - 1) {
          // Inactive tabs may move without delivering the native scroll event.
          scrolled = true;
          loader.dispatchEvent(new Event('scroll'));
        }
        return null;
      }, { timeout });
    } finally {
      loader?.removeEventListener('scroll', onScroll);
    }
  }

  const form = command?.form;
  if (!trusted() || command?.operation !== 'withdraw' || typeof form?.type !== 'string' || !form.type.trim() ||
      form.status !== 'ACTIVE' || !dateTime(form.start) || !dateTime(form.end) ||
      dateTime(form.start) >= dateTime(form.end) || (command.expiresAt !== undefined && !Number.isSafeInteger(expiresAt))) {
    return error('UNAVAILABLE', '这张请假单的状态或起止时间无法核对。请刷新后重试。');
  }
  if (globalThis[lock]) return error('BUSY', 'WE-Time 标签页正在核对，请稍后重试。');
  globalThis[lock] = true;
  const original = location.hash;
  let actionRoute = listRoute;
  let staged = false;
  let submissionAttempted = false;
  const unconfirmed = () => ({
    ok: false,
    error: 'UNCONFIRMED',
    submissionAttempted,
    message: 'WE-Time 尚未确认撤销结果，请先刷新核对该单据的状态。',
  });
  try {
    requireTime();
    if (location.hash !== listRoute) location.hash = listRoute;
    const page = await waitFor(() => {
      const element = document.querySelector('.my-form-page');
      return visible(element) ? element : null;
    });
    if (!page) return error('UNAVAILABLE', '请在 WE-Time 登录后打开「我的表单」。');

    const allTab = () => find(page, '.h5s-form-status li').find(tab => /^(?:all|全部)(?=\s|\d|[(（]|$)/i.test(text(tab)));
    const officialCount = () => {
      const tab = allTab();
      const match = text(tab).match(/^(?:all|全部)\s*[(（]?\s*(\d+)\s*[)）]?$/i);
      return match && [...tab.classList].includes('active') ? Number(match[1]) : null;
    };
    const tab = await waitFor(allTab);
    if (!tab) return error('INCOMPLETE', '无法核对「我的表单」的全部记录。');
    if (![...tab.classList].includes('active')) tab.click();
    const total = await waitFor(officialCount);
    const cards = () => find(page, '.my-form-list');
    let loaded = total && await waitFor(() => {
      const items = cards();
      return items.length ? items : null;
    });
    const deadline = Date.now() + 30000;
    while (loaded && loaded.length < total && Date.now() < deadline) {
      const next = await readNextFormPage(page, cards, loaded.length, Math.min(10000, deadline - Date.now()));
      if (!next) break;
      loaded = next;
    }
    const items = cards();
    if (!loaded || items.length !== total || officialCount() !== total) {
      return error('INCOMPLETE', '本次未能加载全部表单。请刷新核对后重试。');
    }

    const matching = [];
    const leave = /^(?:leave\s+(?:request|application)(?:\s+form)?|请假申请[表单]?|请假单|休假申请[表单]?)(?:\s*[-–—:：]\s*|\s+|$)/i;
    for (const card of items) {
      const title = text(card.querySelector('.my-form-list-title'));
      const prefix = title.match(leave)?.[0];
      if (!prefix) continue;
      const type = title.slice(prefix.length).replace(/^[-–—:：\s]+/, '') || title;
      if (type !== form.type) continue;
      const elements = [card, ...find(card, '[class*="state-"]')];
      const status = elements.flatMap(element => [...element.classList])
        .map(value => value.match(/^state-(ACTIVE|COMPLETED|REJECT|CANCEL)$/i)?.[1]?.toUpperCase())
        .find(Boolean);
      if (!status) return error('INCOMPLETE', '有同假别单据的审批状态无法识别。');
      if (status !== form.status) continue;
      let start;
      let end;
      for (const field of find(card, '.form-list-label')) {
        const label = text(field.children[0]).replace(/[:：]\s*$/, '');
        const value = dateTime(text(field.children[field.children.length - 1]));
        if (/^(?:begin time|start time|开始时间|起始时间|请假开始时间)$/i.test(label)) start = value;
        if (/^(?:end time|结束时间|截止时间|请假结束时间)$/i.test(label)) end = value;
      }
      if (!start || !end || start >= end) return error('INCOMPLETE', '有同假别单据的起止时间无法核对。');
      if (start === form.start && end === form.end) matching.push(card);
    }
    if (matching.length !== 1) return error('INCOMPLETE', '当前列表无法唯一定位请假单。请刷新后在 WE-Time 核对。');

    requireTime();
    matching[0].click();
    actionRoute = location.hash;
    const opened = await waitFor(() => {
      const route = location.hash;
      const action = detailRoute.test(route) ? revokeAction() : null;
      return action && { action, route };
    }, { inList: false });
    if (!opened) return error('UNAVAILABLE', '该请假单当前没有可用的撤销操作。请在 WE-Time 核对状态。');
    const { action, route } = opened;
    actionRoute = route;
    if (command.expectedProcessId) {
      const params = new URLSearchParams(route.split('?')[1]);
      const types = params.getAll('formType');
      const ids = params.getAll('processId');
      if (types.length !== 1 || types[0] !== 'PROCESSLEAVEFORM' || ids.length !== 1 || ids[0] !== command.expectedProcessId) {
        return error('UNAVAILABLE', '后台详情页的单据编号与所选请假单不一致，撤回请求未提交。');
      }
    }
    if (command.submit !== true) {
      action.scrollIntoView?.({ block: 'nearest' });
      staged = true;
      return { ok: true, message: '已打开匹配的请假单，可在 WE-Time 点击「撤销」并确认。' };
    }
    if (location.hash !== actionRoute || revokeAction() !== action) {
      return error('UNAVAILABLE', '无法确认当前页面仍是匹配的请假单，撤销请求未提交。');
    }

    if (dialogs().length) return error('UNAVAILABLE', '当前详情页已有提示窗口，请关闭后再刷新核对。');
    const previousNotices = new Set(notices());
    requireTime();
    staged = true;
    submissionAttempted = true;
    action.click();
    let confirmed = false;
    const outcome = await waitFor(() => {
      const current = notices().filter(message => !previousNotices.has(message));
      const failure = current.find(message => /撤销失败|撤回失败|(?:revoke|withdrawal) failed/i.test(message));
      if (failure) return { ok: false, error: 'VALIDATION', submissionAttempted, message: failure.slice(0, 240) };
      if (location.hash === listRoute || current.some(message =>
        /^(?:(?:表单|请假单|申请)?(?:撤销|撤回)成功|(?:(?:the )?(?:leave )?(?:request|application|form) )?(?:was |has been )?(?:revoked|withdrawn|cancelled|canceled) successfully)[.!。！]?$/i.test(message)
      )) return { ok: true, submitted: true, submissionAttempted,
        message: '撤销请求已触发，正在核对单据状态。' };
      if (!confirmed && location.hash === actionRoute) {
        const confirmation = revokeConfirmation();
        if (confirmation) {
          requireTime();
          confirmed = true;
          confirmation.click();
        }
      }
      return null;
    }, { inList: false, timeout: 8000 });
    return outcome ?? unconfirmed();
  } catch (failure) {
    if (submissionAttempted) return unconfirmed();
    if (failure === timedOut) return error('WITHDRAW_TIMEOUT', '等待 WE-Time 核对超时，撤销未提交。');
    return error('UNAVAILABLE', 'WE-Time 暂时无法打开这张请假单。请刷新后重试。');
  } finally {
    delete globalThis[lock];
    if (!staged && trusted() && location.hash === actionRoute && original !== actionRoute) location.hash = original;
  }
}
