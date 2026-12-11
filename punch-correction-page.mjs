// Serialized by chrome.scripting in the extension's isolated world.
export async function stagePunchCorrection({ date, time, description: requestedDescription, submit, expiresAt } = {}) {
  const route = '#/request-exception';
  const onRoute = () => location.hash.split('?')[0].replace(/\/$/, '') === route;
  const trusted = () => location.origin === 'https://feishu30.gaiaworkforce.com' && location.pathname === '/';
  const submitting = submit === true;
  let submissionAttempted = false;
  const fail = (error, message) => submitting
    ? { ok: false, submitted: false, submissionAttempted, error, message } : { error, message };
  if ((submit !== undefined && typeof submit !== 'boolean') ||
      (submitting && expiresAt !== undefined && !Number.isSafeInteger(expiresAt))) {
    return fail('INVALID', '打卡异常申请的提交参数无效。');
  }
  const deadline = submitting ? (expiresAt ?? Date.now() + 40_000) : Infinity;
  const expired = () => Date.now() >= deadline;
  const formActive = () => trusted() && onRoute() && !expired();
  const timedOut = () => fail('TIMEOUT', '等待 WE-Time 表单超时，未点击提交。');
  const expected = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date + 'T00:00:00Z');
  if (!expected || Number.isNaN(expected.getTime()) || expected.toISOString().slice(0, 10) !== date ||
      (time !== '09:00' && time !== '18:00')) {
    return fail('INVALID', '请选择有效的异常日期和补卡时间。');
  }
  if (requestedDescription !== undefined && typeof requestedDescription !== 'string') {
    return fail('INVALID', '打卡异常说明需要填写文本。');
  }
  const description = requestedDescription?.replace(/\r\n?/g, '\n').trim() || '漏打卡补卡';
  if (description.length > 200) {
    return fail('INVALID', '打卡异常说明不能超过 200 字。');
  }
  if (!trusted()) {
    return fail('UNAVAILABLE', '请在已登录的 WE-Time 页面准备异常申请。');
  }
  if (expired()) return timedOut();
  const original = location.hash;
  if (/^#\/(?:request-exception(?:-batch)?|request-(?:sick-)?leave(?:-batch)?)(?:[/?]|$)/.test(original)) {
    return fail('DRAFT_OPEN', 'WE-Time 已打开一张申请单。请先完成或关闭该申请单。');
  }
  const lock = '__larkGaiaAttendanceReadInProgress';
  if (globalThis[lock]) return fail('BUSY', '原 WE-Time 页面正在处理其他操作，请稍后重试。');
  globalThis[lock] = true;

  const dateLabel = /^(?:异常日期|Exception Date|bsh\.form\.exceptionDate)$/i;
  const typeLabel = /^(?:异常类型|Exception Type|bsh\.form\.exceptionType)$/i;
  const timeLabel = /^(?:申诉时间|Exception Time|Appeal Time|bsh\.form\.exceptionTime)$/i;
  const reasonLabel = /^(?:申诉原因|异常原因|Exception Reason|Appeal Reason|Reason|bsh\.form\.reason\.exceptionReason)$/i;
  const otherReason = /^(?:其他|其它|Other)(?:\s*(?:其他|其它|Other))?$/i;
  const typeOption = time === '09:00'
    ? /^(?:上班未刷卡(?:\s*Card Unread)?|(?:Clock[- ]in|In) (?:Card Unread|Missing Punch)|Missing Clock[- ]in|bsh\.form\.exceptionDate\.30)$/i
    : /^(?:下班未刷卡(?:\s*Card Unread)?|(?:Clock[- ]out|Out) (?:Card Unread|Missing Punch)|Missing Clock[- ]out|bsh\.form\.exceptionDate\.31)$/i;
  const dateUnits = [
    /^(?:年|年份|Year|cmpt\.datepicker\.year)$/i,
    /^(?:月|月份|Month|cmpt\.datepicker\.month)$/i,
    /^(?:日|日期|号|Date|Day|cmpt\.datepicker\.date)$/i,
  ];
  const timeUnits = [
    /^(?:时|小时|When|Hours?|cmpt\.datepicker\.hour)$/i,
    /^(?:分|分钟|Points|Minutes?|cmpt\.datepicker\.minute)$/i,
  ];
  const visible = node => Boolean(node?.getClientRects().length);
  const find = (root, selector) => root ? [...root.querySelectorAll(selector)].filter(visible) : [];
  const text = node => (node?.innerText || node?.textContent || '').replace(/\s+/g, ' ').trim();
  const only = items => items.length === 1 ? items[0] : null;
  const cell = (page, label) => only(find(page, '.gui-cell').filter(node => {
    // WE-Time renders its required-field asterisk inside the label.
    const caption = text(node.querySelector('.gui-cell-label')).replace(/\s*[*＊]$/, '');
    return label.test(caption);
  }));
  const fieldSpecs = [
    ['date', dateLabel, '.gui-datepicker'],
    ['type', typeLabel, '.gui-select'],
    ['reason', reasonLabel, '.gui-select'],
    ['time', timeLabel, '.gui-datepicker'],
  ];

  function officialFields(page) {
    const labeled = Object.fromEntries(fieldSpecs.map(([key, label, control]) => {
      const field = cell(page, label);
      return [key, visible(field?.querySelector(control)) ? field : null];
    }));
    if (Object.values(labeled).every(Boolean)) return labeled;

    // The official single-request form groups these four controls in a fixed order.
    const card = only(find(page, '.card-wrapper'));
    const group = card?.querySelector(':scope > .gui-cells:first-child');
    const fields = find(group, ':scope > .gui-cell');
    const knownLayout = fields.length === fieldSpecs.length && fields.every((field, index) => {
      const [key, , control] = fieldSpecs[index];
      const other = control === '.gui-datepicker' ? '.gui-select' : '.gui-datepicker';
      return (!labeled[key] || labeled[key] === field) &&
        find(field, control).length === 1 && !find(field, other).length;
    });
    return knownLayout
      ? Object.fromEntries(fieldSpecs.map(([key], index) => [key, fields[index]]))
      : labeled;
  }
  const value = field => text(field?.querySelector('.gui-cell-value'));
  const popup = () => find(document, '.gui-picker-wrapper .gui-picker').at(-1);
  const currentForm = () => only(find(document, '.appeal-page:not(.appeal-page-more)'));
  const officialOverlay = () => find(document, '.gui-toast, .gui-dialog').length > 0;
  const selected = node => node.classList.contains('selected');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function waitFor(probe, ms = 4500) {
    const until = Math.min(deadline, Date.now() + ms);
    while (formActive()) {
      const result = probe();
      if (result) return result;
      if (Date.now() >= until) break;
      await pause(Math.min(100, until - Date.now()));
    }
    return null;
  }

  function pickerAction(label) {
    return only(find(popup(), '.gui-picker__action').filter(node => label.test(text(node))));
  }

  async function choose(item) {
    const picker = popup();
    if (!formActive() || !picker || item.classList.contains('disabled')) return false;
    if (selected(item)) return true;
    item.click();
    if (await waitFor(() => selected(item), 220)) return true;
    if (!formActive() || popup() !== picker) return false;
    const wheel = item.closest('.gui-picker-group');
    const items = find(wheel, '.group-item');
    const current = items.indexOf(only(items.filter(selected)));
    const target = items.indexOf(item);
    if (current < 0 || target < 0) return false;

    // Walle's wheel handler moves one option per 34 pixels and divides Windows deltas by 20.
    const pixelsPerOption = navigator.userAgent.includes('Windows') ? 680 : 34;
    wheel.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaY: (target - current) * pixelsPerOption,
    }));
    return Boolean(await waitFor(() => popup() === picker && selected(item), 450));
  }

  async function edit(field, selector, matches, chooseValues) {
    if (!formActive() || popup()) return false;
    if (matches(value(field()))) return true;
    const control = field()?.querySelector(selector);
    if (!visible(control) || control.disabled || control.getAttribute?.('aria-disabled') === 'true') return false;
    control.click();
    const opened = await waitFor(popup, 750);
    if (!opened) return false;
    try {
      if (!await chooseValues() || !formActive() || popup() !== opened) return false;
      const done = pickerAction(/^(?:确定|完成|Done|OK|btn\.ok)$/i);
      if (!done) return false;
      done.click();
      return Boolean(await waitFor(() => !popup() && matches(value(field())), 1400));
    } finally {
      if (onRoute() && popup() === opened) {
        pickerAction(/^(?:取消|Cancel|btn\.cancel)$/i)?.click();
        await waitFor(() => !popup(), 1000);
      }
    }
  }

  function fillPicker(field, expectedValue, parts, units) {
    return edit(field, '.gui-datepicker', actual => actual === expectedValue, async () => {
      for (const [index, part] of parts.entries()) {
        const item = await waitFor(() => {
          const group = only(find(popup(), '.gui-picker-group')
            .filter(node => units[index].test(text(node.querySelector('.group-label')))));
          return only(find(group, '.group-item').filter(node => {
            const label = text(node);
            return /^\d{1,4}(?:[年月日时分])?$/.test(label) && parseInt(label, 10) === Number(part);
          }));
        }, 650);
        if (!item || !await choose(item)) return false;
      }
      return true;
    });
  }

  function selectOption(field, option, optionWait = 650) {
    return edit(field, '.gui-select', actual => option.test(actual), async () => {
      const item = await waitFor(() => only(find(popup(), '.group-item').filter(node => option.test(text(node)))), optionWait);
      return item ? choose(item) : false;
    });
  }

  function descriptionEditor(page) {
    return only(find(page, 'textarea').filter(input => !input.disabled && !input.readOnly &&
      /^(?:请输入详细描述|请输入详细说明|请输入说明|请输入详情|Please enter (?:the )?detailed description)$/i.test(input.placeholder)));
  }

  async function fillDescription(page) {
    const input = await waitFor(() => descriptionEditor(page), 1400);
    if (!input || !formActive()) return;
    if (input.value !== description) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setter) return;
      setter.call(input, description);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await waitFor(() => descriptionEditor(page)?.value === description, 1400);
  }

  function officialSubmit(page) {
    const button = only(find(page, 'button.gui-btn.type-primary.size-medium.appearance-button[type="button"]')
      .filter(control => /^(?:提交|提交申请|提交异常申请|Submit|btn\.submit)$/i.test(text(control))));
    if (!button || button.disabled || button.matches?.(':disabled') || button.closest?.('[hidden], [aria-hidden="true"]') ||
        button.getAttribute('aria-disabled') === 'true') return null;
    if (typeof getComputedStyle === 'function') {
      const { visibility, pointerEvents } = getComputedStyle(button);
      if (visibility === 'hidden' || visibility === 'collapse' || pointerEvents === 'none') return null;
    }
    return button;
  }

  function validationMessage(page) {
    const hint = find(page, '.hr1-hint.error[data-hint]').map(node => node.getAttribute('data-hint')?.trim()).find(Boolean);
    const invalid = find(page, 'input:invalid, select:invalid, textarea:invalid').find(node => node.validationMessage);
    return (hint || invalid?.validationMessage || '').slice(0, 240);
  }

  const toastMessages = type => find(document, `.gui-toptip[type="${type}"] .message`);
  const readableToast = node => text(node).slice(0, 240);
  const captureToasts = type => new Map(toastMessages(type).map(node => [node, readableToast(node)]));
  const freshToasts = (type, existing) => toastMessages(type).map(node => {
    const message = readableToast(node);
    return existing.get(node) !== message ? message : '';
  }).filter(Boolean);
  const unconfirmed = message => fail('UNCONFIRMED', message || '未收到 WE-Time 的提交回执，请核对异常申请记录。');

  async function submitOfficial(page, missingFields) {
    const readyButton = () => formActive() && location.hash === route && currentForm() === page &&
      !popup() && !officialOverlay() && missingFields().length === 0 && officialSubmit(page);
    if (!await waitFor(readyButton, 2800)) {
      if (expired()) return timedOut();
      const problem = validationMessage(page);
      return problem ? fail('VALIDATION', problem) : fail('INCOMPLETE', '未能核对 WE-Time 表单和提交按钮。');
    }
    const accepted = /^(?:您的异常申请单已提交成功|您的異常申請單已提交成功|Your exception information has been submitted for review|form\.exceptionSubmitSuccess)[.!。！]?$/i;
    const problem = validationMessage(page);
    if (problem) return fail('VALIDATION', problem);
    const previousSuccess = captureToasts('success');
    const previousErrors = captureToasts('error');
    const button = readyButton();
    if (expired()) return timedOut();
    if (!button) return fail('INCOMPLETE', 'WE-Time 表单内容已变化，请重新核对。');

    submissionAttempted = true;
    button.click();
    const receiptDeadline = Math.min(deadline, Date.now() + 8000);
    const explicitValidation = /不能为空|不能超过\s*\d+\s*(?:个字符|字)|重复提交|(?:already submitted|cannot be (?:empty|blank)|cannot exceed \d+ characters|required field)/i;
    let errorText = '';
    while (trusted() && Date.now() < receiptDeadline) {
      if (freshToasts('success', previousSuccess).some(message => accepted.test(message))) {
        // The native success callback also navigates back. Give it time to finish.
        await waitFor(() => currentForm() !== page, 600);
        return { ok: true, submitted: true, submissionAttempted };
      }
      const hint = onRoute() ? validationMessage(page) : '';
      if (hint) return fail('VALIDATION', hint);
      const messages = freshToasts('error', previousErrors);
      const rejected = messages.find(message => explicitValidation.test(message));
      if (rejected) return fail('VALIDATION', rejected);
      if (messages.length) errorText = messages[0];
      await pause(Math.min(100, Math.max(0, receiptDeadline - Date.now())));
    }
    return unconfirmed(errorText);
  }

  let staged = false;
  let page;
  let exactForm;
  try {
    location.hash = route;
    page = await waitFor(currentForm, 10000);
    if (!page) return expired() ? timedOut() : fail('UNAVAILABLE', 'WE-Time 未加载单笔异常申请表单，请在 WE-Time 核对后重试。');
    await waitFor(() => Object.values(officialFields(page)).every(Boolean), 1600);

    const dateField = () => officialFields(page).date;
    const typeField = () => officialFields(page).type;
    const timeField = () => officialFields(page).time;
    const reasonField = () => officialFields(page).reason;
    const fillTime = () => fillPicker(timeField, time, time.split(':'), timeUnits);
    await fillPicker(dateField, date, date.split('-'), dateUnits);
    await selectOption(typeField, typeOption);
    // WE-Time can reset the punch time when the selected reason changes.
    await selectOption(reasonField, otherReason, 3500);
    if (value(dateField()) === date && typeOption.test(value(typeField()))) await fillTime();
    await fillDescription(page);
    if (expired()) return timedOut();
    if (!onRoute() || !visible(page)) {
      return fail('UNAVAILABLE', 'WE-Time 表单已关闭，未准备异常申请。');
    }

    const missingFields = () => [
      value(dateField()) !== date && '异常日期',
      !typeOption.test(value(typeField())) && '异常类型',
      !otherReason.test(value(reasonField())) && '申诉原因「其他」',
      value(timeField()) !== time && '申诉时间',
      descriptionEditor(page)?.value !== description && `详细描述「${description}」`,
    ].filter(Boolean);
    const missing = missingFields();
    const prepared = missing.length === 0;
    exactForm = () => missingFields().length === 0;
    if (submitting) {
      if (!prepared) return fail('INCOMPLETE', `WE-Time 未能填写${missing.join('、')}。`);
      return await submitOfficial(page, missingFields);
    }
    const direction = time === '09:00' ? '上班未刷卡' : '下班未刷卡';
    const note = document.createElement('div');
    note.id = 'lark-gaia-punch-correction-note';
    note.setAttribute('role', 'status');
    note.style.cssText = 'padding:12px;background:#fff5d7;color:#493513';
    const detail = document.createElement('p');
    detail.style.whiteSpace = 'pre-wrap';
    detail.textContent = `拟申请 ${date} ${time} · ${direction}。` + (prepared
      ? `已预填申诉原因「其他」和详细描述「${description}」。请核对后提交。`
      : `请核对并补填${missing.join('、')}。`);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = `填入 ${time}`;
    retry.addEventListener('click', async () => {
      if (!onRoute() || !visible(page) || globalThis[lock]) return;
      if (value(dateField()) !== date || !typeOption.test(value(typeField()))) {
        detail.textContent = `请先把异常日期和类型核对为 ${date} · ${direction}。`;
        return;
      }
      globalThis[lock] = true;
      retry.disabled = true;
      let filled = false;
      try { filled = await fillTime(); } catch { /* The official form may have changed. */ }
      finally { delete globalThis[lock]; retry.disabled = false; }
      detail.textContent = filled
        ? `已填入 ${time}。请核对申请内容后提交。`
        : `未能填入 ${time}，请检查所选原因和 WE-Time 是否允许填写该时间。`;
    });
    note.append(detail, retry);
    page.prepend(note);
    staged = true;
    return { ok: true, prepared };
  } catch {
    return submissionAttempted ? unconfirmed() : fail('UNAVAILABLE', 'WE-Time 表单已变化，请刷新工作台后重试。');
  } finally {
    try {
      if (!staged && trusted() && location.hash === route && original !== route && (!page || currentForm() === page) &&
          (!submissionAttempted || (!officialOverlay() && !popup() && exactForm?.()))) location.hash = original;
    } finally {
      delete globalThis[lock];
    }
  }
}
