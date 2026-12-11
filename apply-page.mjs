// Serialized by chrome.scripting in the extension's isolated world.
export async function stageApplication(command) {
  const origin = 'https://feishu30.gaiaworkforce.com';
  const dashboardRoute = '#/dashboard';
  const route = '#/request-leave';
  const start = command?.row?.start;
  const end = command?.row?.end;
  const code = command?.kind === 'transfer' ? 'A02' : command?.kind === 'annual' ? 'J01' : '';
  const progressToken = command?.progressToken;
  function validTime(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return false;
    const date = new Date(value.slice(0, 10) + 'T00:00:00Z');
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value.slice(0, 10);
  }
  if (location.origin !== origin || location.pathname !== '/') {
    return { error: 'UNAVAILABLE', message: '请在原 WE-Time 标签页操作。' };
  }
  if (command?.operation !== 'apply' || !code || !validTime(start) || !validTime(end) || start >= end) {
    return { error: 'INVALID', message: '请选择有效假别和起止时段。' };
  }
  if (command.requireReceipt !== undefined && (typeof command.requireReceipt !== 'boolean' || command.submit !== true)) {
    return { error: 'INVALID', message: '无法识别请假提交参数。' };
  }
  if (progressToken !== undefined && (command.submit !== true || typeof progressToken !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(progressToken))) {
    return { error: 'INVALID', message: '无法识别请假进度请求。' };
  }
  if (command.description !== undefined && typeof command.description !== 'string') {
    return { error: 'INVALID', message: '请假说明需要填写文本。' };
  }
  const detailsText = command.description?.replace(/\r\n?/g, '\n').trim() || '因为个人原因请假';
  if (detailsText.length > 200) {
    return { error: 'INVALID', message: '请假说明不能超过 200 字。' };
  }

  const original = location.hash;
  const dashboard = original.split('?')[0] === dashboardRoute ? original : dashboardRoute;
  if (/^#\/request-leave(?:[/?#]|$)/.test(original)) {
    return { error: 'DRAFT_OPEN', message: '已有 WE-Time 请假表单打开。请完成或关闭该表单后再准备新的申请。' };
  }
  const lock = '__larkGaiaAttendanceReadInProgress';
  if (globalThis[lock]) return { error: 'BUSY', message: '原 WE-Time 页面正在核对，请稍后重试。' };
  globalThis[lock] = true;
  let staged = false;
  let submissionAttempted = false;
  let ownedPage = null;

  const text = node => (node?.innerText || '').replace(/\s+/g, ' ').trim();
  const visible = node => Boolean(node?.getClientRects().length);
  const find = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const leaveForm = () => document.querySelector('.module-request-leave');
  const popup = () => find(document, '.gui-picker-wrapper .gui-picker').at(-1);
  const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
  const cancelText = /^(?:Cancel|取消)$/i;
  const doneText = /^(?:Done|OK|确定|完成)$/i;
  const otherReason = /^(?:其他|其它|Other)(?:\s*(?:其他|其它|Other))?$/i;
  const flexibleMode = /^(?:Flexible|按时段|按小时|灵活)$/i;

  async function waitFor(read, milliseconds = 4800, expectedRoute = route, fromRoute = expectedRoute) {
    const deadline = Date.now() + milliseconds;
    while (location.hash === expectedRoute || location.hash === fromRoute) {
      const value = read();
      if (value) return value;
      if (Date.now() >= deadline) return null;
      await pause(100);
    }
    throw new Error('route changed');
  }

  function workTab() {
    const tabs = find(document, '.tabs-hd li').filter(tab => visible(tab.querySelector('.h5-icon-work')));
    return tabs.length === 1 ? tabs[0] : null;
  }

  function leaveEntry() {
    const links = find(document, 'a[href]').filter(link => {
      if (!link.href || (link.target && link.target !== '_self')) return false;
      try {
        const destination = new URL(link.href, origin + '/');
        return destination.origin === origin && destination.pathname === '/' && destination.hash === route;
      } catch {
        return false;
      }
    });
    return links.length === 1 ? links[0] : null;
  }

  function button(root, name) {
    return root && find(root, '.gui-picker__action').find(action => name.test(text(action)));
  }

  function cell(page, name) {
    return find(page, '.gui-cell').find(item => name.test(text(item.querySelector('.gui-cell-label'))));
  }

  const valueOf = field => text(field?.querySelector('.gui-cell-value'));

  function selected(item) {
    return item.classList.contains('selected');
  }

  async function chooseItem(item) {
    if (selected(item)) return true;
    item.click();
    if (await waitFor(() => selected(item) || !popup(), 250)) return true;

    const wheel = item.closest('.group');
    if (!wheel) return false;
    wheel.scrollTop = 0;
    const rect = wheel.getBoundingClientRect();
    const step = item.getBoundingClientRect().height;
    if (!step || rect.height <= step) return false;

    // This picker translates its list on a drag, while DOM clicks can leave the selection unchanged.
    const items = () => find(wheel, '.group-item');
    const maxSteps = Math.max(1, Math.floor((rect.height - step) / step));
    const x = rect.x + rect.width / 2;
    const dispatch = (target, type, y, buttons) => {
      target.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true,
        clientX: x, clientY: y, button: 0, buttons,
        view: target.ownerDocument?.defaultView,
      }));
    };

    for (let attempt = 0; attempt < 8 && !selected(item); attempt += 1) {
      const options = items();
      const current = options.findIndex(selected);
      const target = options.indexOf(item);
      if (current < 0 || target < 0) return false;
      const distance = Math.max(-maxSteps, Math.min(maxSteps, current - target)) * step;
      const startY = rect.y + (rect.height - distance) / 2;
      const endY = startY + distance;
      const handle = options[current];
      dispatch(handle, 'mousedown', startY, 1);
      try {
        await pause(35);
        dispatch(handle, 'mousemove', endY, 1);
        await pause(320);
        dispatch(handle, 'mousemove', endY, 1);
      } finally {
        dispatch(handle, 'mouseup', endY, 0);
      }
      if (!await waitFor(() => options.some((option, index) => index !== current && selected(option)), 450)) {
        return false;
      }
    }
    return selected(item);
  }

  async function selectOption(field, option) {
    if (option.test(valueOf(field()))) return true;
    const control = field()?.querySelector('.gui-select');
    if (!visible(control)) return false;
    control.click();
    const match = await waitFor(() => {
      const list = popup();
      const choices = list ? find(list, '.group-item').filter(item => option.test(text(item))) : [];
      return choices.length === 1 ? choices[0] : null;
    });
    if (!match || !await chooseItem(match)) {
      button(popup(), cancelText)?.click();
      return false;
    }
    button(popup(), doneText)?.click();
    return Boolean(await waitFor(() => !popup() && option.test(valueOf(field()))));
  }

  const startLabel = /^(?:Start Date|Begin Time|开始日期|开始时间|请假开始时间)$/i;
  const endLabel = /^(?:End Date|End Time|结束日期|结束时间|请假结束时间)$/i;
  const units = [
    /^(?:Year|年)$/i, /^(?:Month|月)$/i, /^(?:Day|日)$/i,
    /^(?:When|Hour|时|小时)$/i, /^(?:Points|Minute|分|分钟)$/i,
  ];

  function dateOption(index, part) {
    const list = popup();
    const group = list && find(list, '.gui-picker-group')
      .find(item => units[index].test(text(item.querySelector('.group-label'))));
    const candidates = group ? find(group, '.group-item').filter(item => {
      const label = text(item);
      return /^\d{1,4}(?:[年月日时分])?$/.test(label) && parseInt(label, 10) === Number(part);
    }) : [];
    return candidates.length === 1 ? candidates[0] : null;
  }

  async function openDate(field) {
    const control = field?.querySelector('.gui-datepicker');
    if (!visible(control)) return false;
    control.click();
    return Boolean(await waitFor(popup));
  }

  async function supportsMinute(page, name, value) {
    if (valueOf(cell(page, name)) === value) return true;
    if (!await openDate(cell(page, name))) return false;
    const supported = Boolean(dateOption(4, value.slice(-2)));
    button(popup(), cancelText)?.click();
    return Boolean(await waitFor(() => !popup())) && supported;
  }

  async function setDate(page, name, value) {
    const field = () => cell(page, name);
    if (valueOf(field()) === value) return true;
    if (!await openDate(field())) return false;
    for (const [index, part] of value.split(/[- :]/).entries()) {
      const item = await waitFor(() => dateOption(index, part), 650);
      if (!item || !await chooseItem(item)) {
        button(popup(), cancelText)?.click();
        await waitFor(() => !popup());
        return false;
      }
    }
    const confirm = button(popup(), doneText);
    if (!confirm) return false;
    confirm.click();
    return Boolean(await waitFor(() => !popup() && valueOf(field()) === value));
  }

  function descriptionEditor(page) {
    return find(page, 'textarea').find(element => !element.disabled && !element.readOnly &&
      /^(?:Please enter the detailed description|请输入详细描述|请输入详细说明|请输入说明|请输入详情)$/i.test(element.placeholder));
  }

  async function fillDescription(page, description) {
    const editor = () => descriptionEditor(page);
    const input = await waitFor(editor);
    if (!input) return false;
    if (input.value !== description) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setter) return false;
      setter.call(input, description);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return Boolean(await waitFor(() => editor()?.value === description));
  }

  function showDraftNote(page, message) {
    if (!page.prepend) return;
    document.getElementById('lark-gaia-attendance-draft-note')?.remove();
    const note = document.createElement('p');
    note.id = 'lark-gaia-attendance-draft-note';
    note.setAttribute('role', 'status');
    note.style.cssText = 'margin:0;padding:12px;background:#fff5d7;color:#493513;white-space:pre-wrap';
    note.textContent = message;
    page.prepend(note);
  }

  function officialSubmit(page) {
    const buttons = find(page, 'button.gui-btn.type-primary.size-medium.appearance-button[type="button"]')
      .filter(control => /^(?:submit|提交|提交申请|提交请假申请)$/i.test(text(control)));
    if (!buttons.length) return { message: '未找到可识别的 WE-Time「提交」按钮。' };
    const candidates = buttons.filter(control => {
      if (control.disabled || control.matches?.(':disabled') || control.closest?.('[hidden], [aria-hidden="true"]') ||
          control.getAttribute?.('aria-disabled') === 'true') return false;
      if (typeof getComputedStyle !== 'function') return true;
      const style = getComputedStyle(control);
      return style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.pointerEvents !== 'none';
    });
    if (candidates.length === 1) return { control: candidates[0] };
    if (!candidates.length) return { message: 'WE-Time 的「提交」按钮当前不可用。' };
    return { message: 'WE-Time 表单上有多个可用的「提交」按钮，无法确认应点击哪个。' };
  }

  function notices() {
    return find(document, '[role="alert"], [role="status"]').map(text).filter(Boolean);
  }

  function nativeSuccessToasts() {
    return find(document, '.gui-toptip[type="success"] .message');
  }

  function invalidField(page) {
    const field = find(page, 'input:invalid, select:invalid, textarea:invalid')
      .find(control => control.validationMessage);
    return field?.validationMessage ?? '';
  }

  function validation(messages) {
    return messages.find(message =>
      /余额不足|可用额度不足|额度不足|请(?:选择|填写|输入).*(?:假别|原因|说明|起止时间)|(?:请假|提交)(?:申请)?失败|(?:insufficient|not enough).*(?:balance|leave|quota)|(?:leave )?(?:submission|request) failed|(?:select|enter).*(?:leave type|reason|start time|end time|description)/i.test(message)
    )?.slice(0, 240);
  }

  function submitFailure(message, error = 'UNCONFIRMED') {
    return { ok: false, submitted: false, submissionAttempted, error, message };
  }

  function reportSubmission() {
    if (!progressToken) return;
    try {
      const delivery = globalThis.chrome?.runtime?.sendMessage?.({
        type: 'we-time-leave-progress', token: progressToken, phase: 'submit',
      });
      delivery?.catch?.(() => {});
    } catch {
      // The workbench may close before the official form responds.
    }
  }

  async function submitApplication(page, changedFields) {
    function readiness() {
      if (location.hash !== route || leaveForm() !== page || !visible(page)) {
        return { message: 'WE-Time 请假表单已切换或重新加载。' };
      }
      if (popup()) return { message: 'WE-Time 表单的选择弹窗仍未关闭。' };
      const fields = changedFields();
      if (fields.length) return { message: `WE-Time 表单字段与确认的内容不一致（${fields.join('、')}）。` };
      return officialSubmit(page);
    }

    let check;
    if (!await waitFor(() => {
      check = readiness();
      return check.control;
    })) {
      const problem = invalidField(page) || validation(notices());
      return submitFailure(problem || check.message, problem ? 'VALIDATION' : 'INCOMPLETE');
    }
    await pause(300);
    const leaveSuccess = /^(?:您的请假申请单已提交成功|(?:your )?leave (?:application|request)(?: form)? (?:(?:has been|was|is) )?(?:submitted successfully|successfully submitted))[.!。！]?$/i;
    const confirmedMessage = /^(?:提交成功|申请提交成功|请假申请提交成功|(?:application |request )?(?:submitted successfully|submission successful)|(?:your (?:leave )?request )?has been submitted|successfully submitted)[.!。！]?$/i;
    if (command.requireReceipt === true && !await waitFor(() =>
      !nativeSuccessToasts().some(toast => leaveSuccess.test(text(toast))) &&
      !notices().some(message => confirmedMessage.test(message)), 4000)) {
      return submitFailure('上一笔请假的回执仍显示在 WE-Time，请稍后重试。', 'BUSY');
    }
    const problem = invalidField(page) || validation(notices());
    if (problem) return submitFailure(problem, 'VALIDATION');
    const { control, message } = readiness();
    if (!control) return submitFailure(message, 'INCOMPLETE');

    const existing = new Set(notices());
    const existingToasts = new Map(nativeSuccessToasts().map(toast => [toast, text(toast)]));
    submissionAttempted = true;
    reportSubmission();
    control.click();
    const deadline = Date.now() + 8000;
    do {
      if (location.origin !== origin || location.pathname !== '/') break;
      const messages = notices().filter(message => !existing.has(message));
      const problem = validation(messages);
      if (problem) return submitFailure(problem, 'VALIDATION');
      const freshLeaveToast = nativeSuccessToasts().some(toast => {
        const label = text(toast);
        return label !== existingToasts.get(toast) && leaveSuccess.test(label);
      });
      const navigated = location.hash && location.hash !== route;
      if (freshLeaveToast || messages.some(message => confirmedMessage.test(message)) || (!command.requireReceipt && navigated)) {
        if (freshLeaveToast && location.hash === route) {
          // Let the official close finish before another request changes the navigation history.
          const closeDeadline = Date.now() + 6000;
          while (location.hash === route && Date.now() < closeDeadline) await pause(100);
        }
        if (!freshLeaveToast || location.hash !== route) staged = false;
        return { ok: true, submitted: true, submissionAttempted, message: '官方页面已响应提交，请重新读取请假单核对。' };
      }
      const invalid = invalidField(page);
      if (invalid) return submitFailure(invalid, 'VALIDATION');
      await pause(100);
    } while (Date.now() < deadline);
    return submitFailure('官方页面未明确确认提交结果。请核对「我的表单」，避免重复提交。');
  }

  try {
    if (location.hash !== dashboard) location.hash = dashboard;
    const tab = await waitFor(workTab, 4800, dashboard);
    if (!tab) return { error: 'UNAVAILABLE', message: '未在 WE-Time 首页找到唯一的「工作」标签。' };
    if (!selected(tab)) tab.querySelector('.h5-icon-work').click();
    const entry = await waitFor(() => {
      const currentTab = workTab();
      return currentTab && selected(currentTab) && leaveEntry();
    }, 4800, dashboard);
    if (!entry) return { error: 'UNAVAILABLE', message: '未在 WE-Time 工作页找到唯一的「申请请假」入口。' };
    // The official link resets the form on router PUSH. A hash assignment would reuse the last form's submit lock.
    entry.click();
    const leaveLabel = /^(?:Leave Type|假别|请假类型|假期类型)$/i;
    const page = await waitFor(() => {
      if (location.hash !== route) return null;
      const form = leaveForm();
      if (!visible(form)) return null;
      ownedPage = form;
      const field = cell(form, leaveLabel);
      const control = field?.querySelector('.gui-select');
      const selectable = visible(control) && !control.disabled && !control.matches?.(':disabled') &&
        control.getAttribute?.('aria-disabled') !== 'true';
      return (valueOf(field) || selectable) && form;
    }, 4800, route, dashboard);
    if (!page) return { error: 'UNAVAILABLE', message: '官方请假表单暂时无法读取。请确认 WE-Time 登录状态。' };

    const available = code === 'A02'
      ? /^(?:A02(?:\s|$)|(?:调休假(?:\s*Transfer Leave)?|Transfer Leave)$)/i
      : /^(?:J01(?:\s|$)|(?:法定年假(?:\s*Annual Leave)?|Annual Leave)$)/i;
    if (!await selectOption(() => cell(page, leaveLabel), available)) {
      return { error: 'UNAVAILABLE', message: '当前官方表单无法选择该假别，请核对可用假别和额度。' };
    }

    const mode = () => cell(page, /^(?:Leave mode|请假方式|请假模式|休假方式)$/i);
    const timed = code !== 'J01' || !mode() || await selectOption(mode, flexibleMode);
    let timeReady = false;
    if (timed && await supportsMinute(page, startLabel, start) && await supportsMinute(page, endLabel, end)) {
      const fields = start > valueOf(cell(page, endLabel))
        ? [[endLabel, end], [startLabel, start]]
        : [[startLabel, start], [endLabel, end]];
      if (await setDate(page, ...fields[0]) && await setDate(page, ...fields[1])) {
        timeReady = valueOf(cell(page, startLabel)) === start && valueOf(cell(page, endLabel)) === end;
      }
    }

    const reason = () => cell(page, /^(?:Reason|请假原因|原因)$/i);
    const reasonReady = await selectOption(reason, otherReason);
    const detailReady = await fillDescription(page, detailsText);
    const exact = timeReady && reasonReady && detailReady;
    const remaining = [
      !timeReady && '起止时间',
      !reasonReady && '原因（其他）',
      !detailReady && '详细说明',
    ].filter(Boolean);
    const originalPeriod = command.originalPeriod;
    const showOriginal = validTime(originalPeriod?.start) && validTime(originalPeriod?.end) &&
      (originalPeriod.start !== start || originalPeriod.end !== end);
    const originalText = showOriginal ? '异常时段为 ' + originalPeriod.start + ' 至 ' + originalPeriod.end + '。' : '';
    const plannedText = '拟请假时段为 ' + start + ' 至 ' + end + '。';
    const message = exact
      ? `已预填假别、起止时间、原因「其他」和说明「${detailsText}」。` +
        originalText + plannedText + (command.submit === true ? '工作台正在准备提交。' : '请核对计假时数后提交。')
      : '已选假别。请检查并补填' + remaining.join('、') + '。' + originalText + plannedText;
    showDraftNote(page, message);
    staged = true;
    if (command.submit === true) {
      if (!exact) return submitFailure(message, 'INCOMPLETE');
      const changedFields = () => [
        !available.test(valueOf(cell(page, leaveLabel))) && '请假类型',
        code === 'J01' && mode() && !flexibleMode.test(valueOf(mode())) && '请假方式',
        valueOf(cell(page, startLabel)) !== start && '开始时间',
        valueOf(cell(page, endLabel)) !== end && '结束时间',
        !otherReason.test(valueOf(reason())) && '请假原因',
        descriptionEditor(page)?.value !== detailsText && '详细说明',
      ].filter(Boolean);
      return await submitApplication(page, changedFields);
    }
    return { ok: true, exact, message };
  } catch {
    if (submissionAttempted) {
      return submitFailure('官方提交结果未明确返回。请核对「我的表单」，避免重复提交。');
    }
    return { error: 'UNAVAILABLE', message: '官方请假页面已变化，请返回工作台刷新后重试。' };
  } finally {
    delete globalThis[lock];
    const closeOwnedForm = !staged || (command.submit === true && !submissionAttempted);
    if (closeOwnedForm && location.hash !== original &&
        (location.hash === dashboard || (location.hash === route && leaveForm() === ownedPage))) location.hash = original;
  }
}
