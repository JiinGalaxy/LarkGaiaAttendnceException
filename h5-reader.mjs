// This function is serialized for execution in the extension's isolated world.
export async function readWeTimePage(options) {
  const origin = 'https://feishu30.gaiaworkforce.com';
  if (location.origin !== origin || location.pathname !== '/') {
    return { error: 'UNAVAILABLE', message: '请从当前已登录的 WE-Time 页面读取。' };
  }
  if (location.hash.startsWith('#/request-leave')) {
    return { error: 'DRAFT_OPEN', message: '请先完成或关闭已打开的 WE-Time 请假表单，再刷新核对。' };
  }
  if (/^#\/request-exception(?:[/?#]|$)/.test(location.hash)) {
    return { error: 'DRAFT_OPEN', message: '请先完成或关闭已打开的 WE-Time 打卡异常表单，再刷新核对。' };
  }
  const lock = '__larkGaiaAttendanceReadInProgress';
  if (globalThis[lock]) {
    return { error: 'BUSY', message: '此 WE-Time 标签页正在核对，请等本次完成。' };
  }
  globalThis[lock] = true;

  const originalRoute = location.hash;
  const exceptionsOnly = options?.exceptionsOnly === true;
  const punchOnly = options?.punchOnly === true;
  // Leave time for the injected read to release its lock before the workbench times out.
  let stopAt = Number.isFinite(options?.deadline) ? options.deadline - 250 : Infinity;
  const datePattern = /\b\d{4}-\d{2}-\d{2}\b/g;
  const statePattern = /^state-(ACTIVE|COMPLETING|COMPLETED|REJECT|CANCEL)$/i;
  const leaveTitlePattern = /^(?:leave\s+(?:request|application)(?:\s+form)?|请假申请[表单]?|请假单|休假申请[表单]?)(?:\s*[-–—:：]\s*|\s+|$)/i;
  const punchTitle = /^(?:exception (?:complaint|application|appeal) form|异常申诉单|异常申请单|考勤异常申请单|打卡异常申请单)(?:\s*[-–—:：]\s*(.+))?$/i;
  const punchDateLabel = /^(?:date|date of occurrence|日期|发生日期|发生时间|异常日期)$/i;
  // The public detail template uses this field for ModifiedPunchTime, not the original or scheduled punch.
  const modifiedPunchLabel = /^(?:actual attendance time|modified punch time|adjust swipe time|应修改时间|调整刷卡时间)$/i;
  const exceptionTypeLabel = /^(?:type|exception type|类型|异常类型)$/i;
  const creationLabel = /^(?:created (?:at|on)|creation (?:time|date)|创建时间|创建日期)$/i;
  const submissionLabel = /^(?:(?:application|apply|submission|submit) (?:time|date)|submitted (?:at|on)|申请时间|申请日期|提交时间|提交日期)$/i;
  let route = originalRoute;

  function reportProgress(stage, data) {
    const token = options?.progressToken;
    if (typeof token !== 'string' || !/^[0-9a-f-]{36}$/i.test(token)) return;
    try {
      globalThis.chrome?.runtime?.sendMessage({ type: 'we-time-attendance-progress', token, stage, data })
        ?.catch(() => {});
    } catch {
      // The workbench can close before WE-Time has finished reading.
    }
  }

  function fail(code, message) {
    throw Object.assign(new Error(message), { code });
  }

  function ensureTime() {
    if (Date.now() >= stopAt) {
      fail('INCOMPLETE', punchOnly ? '读取 WE-Time 打卡异常申请超时。' :
        exceptionsOnly ? '读取 WE-Time 考勤异常超时。' : '读取 WE-Time 请假单超时。');
    }
  }

  function visible(element) {
    return Boolean(element?.getClientRects().length);
  }

  function text(element) {
    return (element?.innerText ?? '').replace(/\s+/g, ' ').trim();
  }

  function findAll(parent, selector) {
    return [...parent.querySelectorAll(selector)].filter(visible);
  }

  function observeEmpty(page, labelPattern) {
    let emptySince = null;
    return () => {
      const title = page.querySelector('.empty-prompt .empty-title');
      if (!visible(title) || !labelPattern.test(text(title))) {
        emptySince = null;
        return false;
      }
      emptySince ??= Date.now();
      return Date.now() - emptySince >= 1200;
    };
  }

  function go(hash) {
    ensureTime();
    route = hash;
    if (location.hash !== hash) location.hash = hash;
  }

  async function waitFor(read, milliseconds = 6000) {
    const deadline = Math.min(Date.now() + milliseconds, stopAt);
    let observer;
    let wake;
    try {
      while (location.hash === route) {
        ensureTime();
        const value = read();
        if (value) return value;
        const remaining = deadline - Date.now();
        if (remaining <= 0) return null;
        if (!observer && typeof MutationObserver === 'function' && document.documentElement) {
          observer = new MutationObserver(() => wake?.());
          observer.observe(document.documentElement, {
            subtree: true, childList: true, characterData: true,
            attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
          });
        }
        await new Promise(resolve => {
          const finish = () => {
            if (wake !== finish) return;
            wake = null;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(finish, Math.min(100, remaining));
          wake = finish;
        });
      }
      fail('UNAVAILABLE', 'WE-Time 页面已切换，请重试读取。');
    } finally {
      observer?.disconnect();
    }
  }

  function validDate(value) {
    if (!value) return false;
    const date = new Date(value + 'T00:00:00Z');
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function clock(value) {
    const match = value.match(/(?:^|[^\d])([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)/);
    return match ? match[1].padStart(2, '0') + ':' + match[2] : undefined;
  }

  function dateTime(value) {
    const match = value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:[0-5]\d)(?::[0-5]\d)?$/);
    const time = match && clock(match[2]);
    return time && validDate(match[1]) ? match[1] + ' ' + time : null;
  }

  function cardCreatedAt(fields) {
    for (const pattern of [creationLabel, submissionLabel]) {
      for (const [label, value] of fields) {
        if (!pattern.test(label)) continue;
        const match = value.match(/^(\d{4}-\d{2}-\d{2})(?:[ T]((?:[01]?\d|2[0-3]):[0-5]\d)(:[0-5]\d(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/i);
        if (!match || !validDate(match[1])) continue;
        const time = (match[2] || '00:00').replace(/^\d(?=:)/, '0$&');
        const createdAt = Date.parse(`${match[1]}T${time}${match[3] || ''}${match[4] || '+08:00'}`);
        if (Number.isFinite(createdAt)) return createdAt;
      }
    }
  }

  function exceptionRecord(row, type, period, id) {
    const [date] = text(row.children[0]).match(datePattern) ?? [];
    if (!validDate(date) || date < period.start || date > period.end) {
      fail('INCOMPLETE', '有异常记录的日期无法核对。请检查官方页面后重试。');
    }
    const details = [...(row.querySelector('.left')?.children ?? [])].map(text);
    const expected = clock(details.find(label => /^(?:scheduled\s+time|应打卡时间|应刷卡时间|计划时间)/i.test(label)) ?? '');
    const actual = clock(details.find(label => /^(?:actual\s+time|实际打卡时间|实打卡时间|实际刷卡时间|实际时间)/i.test(label)) ?? '');
    const minuteLabel = details.find(label => /(?:minutes?|分钟)/i.test(label));
    const minutes = minuteLabel?.match(/(\d+)\s*(?:minutes?|分钟)/i)?.[1];
    const record = { id, date, type, expected, actual };
    if (minutes !== undefined) record.minutes = Number(minutes);
    if (expected && actual && /^(?:early\s+leave|early\s+departure)\b/i.test(type) && actual < expected) {
      record.start = date + ' ' + actual;
      record.end = date + ' ' + expected;
    }
    if (expected && actual && /^(?:late|tardy)\b/i.test(type) && expected < actual) {
      record.start = date + ' ' + expected;
      record.end = date + ' ' + actual;
    }
    return record;
  }

  async function readExceptions() {
    go('#/exception');
    const page = await waitFor(() => {
      const element = document.querySelector('.exception-page');
      return visible(element) ? element : null;
    });
    if (!page) fail('LOGIN_REQUIRED', '请在 Edge 通过飞书登录 WE-Time，并确认能打开「我的异常」。');
    const settledEmpty = observeEmpty(page, /^(?:no (?:abnormalit(?:y|ies)|exceptions?|data|records?)(?: found| available)?|暂无(?:异常|数据|记录)|无异常(?:记录)?)\s*[.。]?$/i);
    const data = await waitFor(() => {
      const [start, end] = text(page.querySelector('.attendance .time')).match(datePattern) ?? [];
      if (!validDate(start) || !validDate(end) || start > end) return null;
      const categories = findAll(page, '.single-exception').map(element => {
        const header = element.children[0];
        const type = text(header?.children[0]);
        const count = text(header?.children[1]).match(/^(\d+)(?:\s*(?:times?|次|条))?$/i)?.[1];
        return { element, header, type, count: count === undefined ? null : Number(count) };
      });
      if (categories.some(({ type, count }) => !type || count === null)) return null;
      const sum = categories.reduce((total, category) => total + category.count, 0);
      const official = text(page.querySelector('.exception-echarts-wrapper .total'))
        .match(/^(\d+)(?:\s*(?:times?|次|条))?(?:\s|$)/i)?.[1];
      const complete = sum > 0 && sum === Number(official);
      const empty = sum === 0 && (official === undefined || Number(official) === 0) && settledEmpty();
      if (complete || empty) {
        return { period: { start, end }, categories };
      }
      return null;
    });
    if (!data) fail('INCOMPLETE', '无法核对考勤周期或异常分类总数。请检查「我的异常」是否加载完成。');
    const { period, categories } = data;
    const exceptions = [];
    for (const [categoryIndex, { element, header, type, count }] of categories.entries()) {
      if (count === 0) continue;
      if (![...header.classList].includes('active')) header.click();
      const rows = await waitFor(() => {
        const items = findAll(element, '.detail-content');
        return items.length === count ? items : null;
      });
      if (!rows) fail('INCOMPLETE', '异常明细与分类计数不一致。请刷新「我的异常」后重试。');
      for (const [rowIndex, row] of rows.entries()) {
        exceptions.push(exceptionRecord(row, type, period, 'exception-' + categoryIndex + '-' + rowIndex));
      }
    }
    return { period, exceptions };
  }

  function formStatus(card) {
    return [card, ...findAll(card, '[class*="state-"]')]
      .flatMap(element => [...element.classList])
      .map(className => className.match(statePattern)?.[1]?.toUpperCase())
      .find(Boolean);
  }

  function formRecord(card, index) {
    const title = text(card.querySelector('.my-form-list-title'));
    if (punchTitle.test(title)) return null;
    if (/销假|撤销请假|取消请假|请假取消|\bcancel(?:lation)?\b.*\bleave\b|\bleave\b.*\bcancel(?:lation)?\b/i.test(title)) return null;
    const prefix = title.match(leaveTitlePattern)?.[0];
    if (!prefix) {
      if (!title || /请假|休假|调休|年假|\bleave\b/i.test(title)) {
        fail('INCOMPLETE', '有表单的请假类型无法识别。请检查「我的表单」后重试。');
      }
      return null;
    }
    const type = title.slice(prefix.length).replace(/^[-–—:：\s]+/, '') || title;
    const status = formStatus(card);
    let start;
    let end;
    let reason;
    let description;
    const dates = [];
    for (const field of findAll(card, '.form-list-label')) {
      const label = text(field.children[0]).replace(/[:：]\s*$/, '');
      const value = field.children[field.children.length - 1];
      if (/^(?:begin time|start time|开始时间|起始时间|请假开始时间)$/i.test(label)) start = dateTime(text(value));
      if (/^(?:end time|结束时间|截止时间|请假结束时间)$/i.test(label)) end = dateTime(text(value));
      if (field.children.length > 1 && /^(?:reasons?|leave reason|reason for leave|原因|请假原因|申请原因)$/i.test(label)) {
        reason = text(value);
      }
      if (field.children.length > 1 && /^(?:detailed description|详细说明|详细描述|form\.expound)$/i.test(label)) {
        description = (value.textContent ?? value.innerText ?? '').trim();
      }
      if (field.children.length > 1 && (creationLabel.test(label) || submissionLabel.test(label))) dates.push([label, text(value)]);
    }
    if (!status || !start || !end || start >= end) {
      fail('INCOMPLETE', '有请假单的审批状态或起止时间无法核对。请检查「我的表单」后重试。');
    }
    const createdAt = cardCreatedAt(dates);
    return { id: 'form-' + index, type, status, start, end,
      ...(createdAt === undefined ? { sourceOrder: index } : { createdAt }),
      ...(reason && !/^[-–—]+$/.test(reason) ? { reason } : {}),
      ...(description && !/^[-–—]+$/.test(description) ? { description } : {}) };
  }

  function availableFormRecord(card, index) {
    try {
      return formRecord(card, index);
    } catch (error) {
      if (error?.code !== 'INCOMPLETE') throw error;
      return null;
    }
  }

  function enableFormScroll(loader) {
    if (loader.clientHeight < 2 || loader.scrollHeight < 2) return null;
    const { style } = loader;
    const previous = ['min-height', 'max-height', 'overflow-y']
      .map(property => [property, style.getPropertyValue(property), style.getPropertyPriority(property)]);
    const height = Math.min(360, Math.floor(loader.clientHeight * .8));
    style.setProperty('min-height', '0', 'important');
    style.setProperty('max-height', height + 'px', 'important');
    style.setProperty('overflow-y', 'auto', 'important');
    return () => {
      for (const [property, value, priority] of previous) {
        if (value) style.setProperty(property, value, priority);
        else style.removeProperty(property);
      }
    };
  }

  async function readNextFormPage(page, cards, previousCount, milliseconds) {
    let loader;
    let restoreScroll;
    let positioned = false;
    let signalled = false;
    let signalAfter;

    try {
      return await waitFor(() => {
        const loaded = cards();
        if (loaded.length > previousCount) return loaded;
        const current = page.querySelector('.gui-infinite-loader');
        if (!visible(current)) return null;
        if (current !== loader) {
          restoreScroll?.();
          loader = current;
          restoreScroll = null;
          positioned = signalled = false;
        }
        if (loader.scrollHeight <= loader.clientHeight && !restoreScroll) {
          // The official loader ignores scroll events at zero, including when the first page fits.
          restoreScroll = enableFormScroll(loader);
        }
        const bottom = loader.scrollHeight - loader.clientHeight;
        if (bottom <= 0) return null;
        const loading = loader.querySelector('.gui-loadmore .gui-loading');
        if (!positioned || (!loading && loader.scrollTop < bottom - 1)) {
          loader.scrollTop = bottom;
          positioned = loader.scrollTop > 0;
          if (positioned) signalAfter = Date.now() + 250;
        }
        if (!signalled && positioned && Date.now() >= signalAfter && loader.scrollTop >= bottom - 1 &&
            !loader.querySelector('.gui-loadmore .gui-loading')) {
          // Walle starts loading in its scroll handler and exposes the spinner while the request runs.
          signalled = true;
          loader.dispatchEvent(new Event('scroll'));
        }
        return null;
      }, milliseconds);
    } finally {
      restoreScroll?.();
    }
  }

  async function readFormCards(forceFresh = false, rebind, onPage) {
    go('#/my-forms');
    const page = await waitFor(() => {
      const element = document.querySelector('.my-form-page');
      return visible(element) ? element : null;
    });
    if (!page) fail('UNAVAILABLE', 'WE-Time 未打开「我的表单」。请确认有权限查看该页面。');
    const statusTabs = () => findAll(page, '.h5s-form-status li');
    const allTab = () => statusTabs().find(tab => /^(?:all|全部)(?=\s|\d|[(（]|$)/i.test(text(tab)));
    const active = tab => tab && [...tab.classList].includes('active');
    const parseStatus = tab => text(tab).match(/^(\D+?)\s*(?:[(（]\s*)?(\d+)(?:\s*[)）])?$/);
    const getCount = tab => parseStatus(tab)?.[2];
    const cards = () => findAll(page, '.my-form-list');
    const emptyTitle = () => page.querySelector('.empty-prompt .empty-title');
    const emptyLabel = /^(?:no request for your approval|no (?:requests?|forms?|records?|data)(?: found| available)?|暂无(?:申请|单据|表单|记录|数据)|无(?:申请|表单|记录))\s*[.。]?$/i;

    async function firstPage(findTab, previousCards = [], previousEmpty) {
      const settledEmpty = observeEmpty(page, emptyLabel);
      return waitFor(() => {
        const tab = findTab();
        const count = active(tab) ? getCount(tab) : undefined;
        if (count === undefined) return null;
        const total = Number(count);
        const items = cards();
        if (total > 0) {
          return items.length > 0 && items.length <= total && items.every(item => !previousCards.includes(item))
            ? { total, items } : null;
        }
        if (items.length || visible(page.querySelector('.gui-infinite-loader')) || emptyTitle() === previousEmpty) return null;
        return settledEmpty() ? { total, items } : null;
      });
    }

    async function switchFormStatus(findTab) {
      const tab = findTab();
      if (!tab) return null;
      const previousCards = cards();
      const previousEmpty = emptyTitle();
      ensureTime();
      tab.click();
      return firstPage(findTab, previousCards, previousEmpty);
    }

    const initialTab = await waitFor(allTab);
    if (!initialTab) fail('INCOMPLETE', '未找到「我的表单」的全部状态筛选。');
    let first;
    if (forceFresh) {
      if (!await firstPage(() => statusTabs().find(active))) {
        fail('INCOMPLETE', 'WE-Time 的状态筛选尚未加载完成，请刷新核对。');
      }
      if (active(allTab())) {
        // Changing the official status resets the singleton's cached list and requests page one.
        const candidates = statusTabs().filter(tab => !active(tab) && parseStatus(tab));
        const preferred = candidates.find(tab => Number(getCount(tab)) > 0) ?? candidates[0];
        const label = parseStatus(preferred)?.[1];
        const anotherStatus = () => statusTabs().find(tab => parseStatus(tab)?.[1] === label);
        if (!label || !await switchFormStatus(anotherStatus)) {
          fail('INCOMPLETE', 'WE-Time 未返回新的状态筛选结果，请刷新核对。');
        }
      }
      first = await switchFormStatus(allTab);
    } else {
      if (!active(initialTab)) initialTab.click();
      first = await firstPage(allTab);
    }
    if (!first) fail('INCOMPLETE', '无法核对「我的表单」的全部记录。');
    const { total: formCount } = first;
    const expectedTotal = rebind?.formCount ?? formCount;
    const requiredCount = rebind ? rebind.index + 1 : formCount;
    function checkCount(actual) {
      if (actual !== expectedTotal) {
        fail(rebind ? 'FORMS_CHANGED' : 'INCOMPLETE', '「我的表单」的筛选状态或总条数已变化。请刷新核对。');
      }
    }
    checkCount(formCount);
    let { items } = first;
    const publish = available => {
      const tab = allTab();
      if (available.length < formCount && active(tab) && Number(getCount(tab)) === formCount) onPage(available, formCount);
    };
    if (onPage) publish(items);
    const deadline = Math.min(Date.now() + 30000, stopAt);
    try {
      while (items && items.length < requiredCount && Date.now() < deadline) {
        const loaded = await readNextFormPage(page, cards, items.length, Math.min(10000, deadline - Date.now()));
        if (!loaded) break;
        items = loaded;
        if (onPage) publish(items);
      }
    } catch (error) {
      if (rebind || punchOnly || error?.code !== 'INCOMPLETE' || Date.now() < stopAt) throw error;
    }
    const finalTab = allTab();
    if (!active(finalTab)) {
      fail('INCOMPLETE', '「我的表单」的筛选状态或总条数已变化。请刷新核对。');
    }
    checkCount(Number(getCount(finalTab)));
    const loaded = cards();
    if (loaded.length > formCount) fail('INCOMPLETE', '「我的表单」的总条数已变化。请刷新核对。');
    if (loaded.length < requiredCount) {
      if (rebind) fail('INCOMPLETE', '「我的表单」尚未加载到待核对的补卡单。请刷新核对。');
      const message = `「我的表单」当前筛选范围内已读取 ${loaded.length} 条，共 ${formCount} 条。`;
      if (punchOnly) fail('INCOMPLETE', message);
      const forms = loaded.map(availableFormRecord).filter(Boolean);
      throw Object.assign(new Error(message), { code: 'INCOMPLETE', partialForms: { forms, formCount, loadedCount: loaded.length } });
    }
    ensureTime();
    return { loaded, formCount };
  }

  async function readForms(forceFresh = false) {
    const { loaded, formCount } = await readFormCards(forceFresh);
    return { forms: leaveRecords(loaded), formCount };
  }

  function leaveRecords(loaded) {
    const records = loaded.map(formRecord);
    const forms = records.filter(Boolean);
    const selection = options?.identifyLeave;
    const processId = selection?.processId;
    if (typeof processId !== 'string' || !/^[A-Za-z0-9_.{}=-]{1,200}$/.test(processId) ||
        /^(?:0|null|undefined)$/i.test(processId) || location.hash !== route || Date.now() >= stopAt) return forms;

    const matching = forms.filter(form => form.type === selection.type && form.status === selection.status &&
      form.start === selection.start && form.end === selection.end);
    if (matching.length !== 1) return forms;
    const [form] = matching;
    const card = loaded[records.indexOf(form)];
    if (!visible(card) || findAll(document, '.form-detail-page').length) return forms;

    card.click();
    if (location.hash === route) return forms;
    const detail = location.hash.match(/^#\/form-detail\?([^#]+)$/);
    if (!detail) fail('UNAVAILABLE', 'WE-Time 页面已切换，请重试读取。');
    route = location.hash;
    const params = new URLSearchParams(detail[1]);
    const types = params.getAll('formType');
    const ids = params.getAll('processId');
    if (types.length === 1 && types[0] === 'PROCESSLEAVEFORM' && ids.length === 1 && ids[0] === processId) {
      form.processId = processId;
    }
    return forms;
  }

  function punchCard(card) {
    const title = text(card.querySelector('.my-form-list-title'));
    if (!title) return { dates: [] };
    const match = title.match(punchTitle);
    if (!match) return null;
    const fields = findAll(card, '.form-list-label').map(field => [
      text(field.children[0]).replace(/[:：]\s*$/, ''), (field.children[field.children.length - 1]?.innerText ?? '').trim(),
    ]);
    const dateFields = fields.filter(([label]) => punchDateLabel.test(label));
    const dates = dateFields.length === 1 ? [...new Set(dateFields[0][1].match(datePattern) ?? [])].sort() : [];
    const status = formStatus(card);
    const fieldValue = pattern => {
      const matches = fields.filter(([label]) => pattern.test(label));
      const value = matches.length === 1 ? matches[0][1] : '';
      return /^[-–—]+$/.test(value) ? '' : value;
    };
    const reason = fieldValue(/^(?:reasons?|abnormal reason|申诉原因|异常原因)$/i);
    const description = fieldValue(/^(?:detailed description|详细说明|详细描述)$/i);
    return { status, type: match[1] ?? '', dates: dates.every(validDate) ? dates : [],
      ...(reason ? { reason } : {}), ...(description ? { description } : {}), createdAt: cardCreatedAt(fields),
      fingerprint: JSON.stringify([title, fields, status]) };
  }

  function punchDirection(type) {
    if (/^(?:上班未[刷打]卡(?:\s*Card Unread)?|(?:Clock[- ]in|In) (?:Card Unread|Missing Punch)|Missing Clock[- ]in)$/i.test(type)) return 'arrival';
    if (/^(?:下班未[刷打]卡(?:\s*Card Unread)?|(?:Clock[- ]out|Out) (?:Card Unread|Missing Punch)|Missing Clock[- ]out)$/i.test(type)) return 'departure';
  }

  async function readPunchDetail(card, candidate, dates) {
    if (findAll(document, '.form-detail-page').length) return null;
    ensureTime();
    card.click();
    const detailRoute = location.hash.match(/^#\/form-detail\?(.+)$/);
    if (!detailRoute) {
      if (location.hash !== route) fail('UNAVAILABLE', 'WE-Time 页面已切换，请重试读取。');
      return null;
    }
    route = location.hash;
    try {
      const query = new URLSearchParams(detailRoute[1]);
      const id = query.get('processId');
      if (query.get('formType') !== 'ExceptionHandlingprocess' || query.get('isApprove') !== 'false' ||
          !/^[A-Za-z0-9_.{}=-]{1,200}$/.test(id ?? '') || /^(?:null|undefined)$/i.test(id)) return null;
      return await waitFor(() => {
        const panels = findAll(document, '.form-detail-page');
        // The withdrawn-form wrapper and its inner document use the same class.
        const details = panels.filter(panel => !panels.some(other => other !== panel && panel.contains(other)));
        if (details.length !== 1) return null;
        const fields = findAll(details[0], '.gui-form-group').map(group => [
          text(group.querySelector('.form-label')).replace(/[:：]\s*$/, ''), text(group.querySelector('.form-field')),
        ]);
        const occurrences = fields.filter(([label]) => punchDateLabel.test(label));
        const corrected = fields.filter(([label]) => modifiedPunchLabel.test(label));
        if (occurrences.length !== 1 || corrected.length !== 1) return null;
        const occurrence = occurrences[0][1];
        const date = validDate(occurrence) ? occurrence : dateTime(occurrence)?.slice(0, 10);
        if (!dates.includes(date)) return null;
        const value = corrected[0][1];
        const stamp = dateTime(value);
        const time = stamp?.slice(0, 10) === date ? stamp.slice(11) :
          /^\d{1,2}:[0-5]\d(?::[0-5]\d)?$/.test(value) ? clock(value) : undefined;
        if (!time) return null;
        const types = fields.filter(([label]) => exceptionTypeLabel.test(label));
        const detailDirection = types.length === 1 ? punchDirection(types[0][1]) : undefined;
        const cardDirection = punchDirection(candidate.type);
        if (detailDirection && cardDirection && detailDirection !== cardDirection) return null;
        const direction = detailDirection ?? cardDirection;
        return { id, date, time, status: candidate.status, ...(direction ? { direction } : {}) };
      });
    } finally {
      if (location.hash === route) go('#/my-forms');
    }
  }

  async function readPunchCards(loaded, dates, forDisplay = false) {
    const punchForms = [];
    if (!dates.length) return { punchForms, complete: true, completeDates: [] };
    const formCount = loaded.length;
    const candidates = loaded.flatMap((card, index) => {
      const candidate = punchCard(card);
      if (!candidate || (!forDisplay && ['REJECT', 'CANCEL'].includes(candidate.status))) return [];
      const matchingDates = dates.filter(date => date >= candidate.dates[0] && date <= candidate.dates.at(-1));
      return !candidate.dates.length || matchingDates.length ? [{ ...candidate, index, matchingDates }] : [];
    });
    const completeDates = new Set(dates);
    function markIncomplete({ matchingDates }) {
      for (const date of matchingDates.length ? matchingDates : dates) completeDates.delete(date);
    }
    let opened = false;
    for (const [index, candidate] of candidates.entries()) {
      if (!candidate.matchingDates.length || !candidate.status) {
        markIncomplete(candidate);
        if (!forDisplay) break;
        continue;
      }
      let form;
      try {
        // The original All list was read completely. Rebind only through the next card's position.
        if (opened) ({ loaded } = await readFormCards(false, { formCount, index: candidate.index }));
        const card = loaded[candidate.index];
        if (!card || punchCard(card)?.fingerprint !== candidate.fingerprint) {
          candidates.slice(index).forEach(markIncomplete);
          break;
        }
        opened = true;
        form = await readPunchDetail(card, candidate, candidate.matchingDates);
      } catch (error) {
        if (error?.code === 'FORMS_CHANGED') {
          completeDates.clear();
          break;
        }
        if (!forDisplay || location.origin !== origin || location.pathname !== '/' ||
            !/^#\/[^/?#]+/.test(location.hash) || /^#\/(?:login|oauth|sso)(?:[/?#]|$)/i.test(location.hash) ||
            error?.code === 'LOGIN_REQUIRED') throw error;
        candidates.slice(index).forEach(markIncomplete);
        break;
      }
      if (!form || punchForms.some(previous => previous.id === form.id)) {
        markIncomplete(candidate);
        if (!forDisplay) break;
        continue;
      }
      if (forDisplay) {
        if (candidate.reason) form.reason = candidate.reason;
        if (candidate.description) form.description = candidate.description;
        if (candidate.createdAt === undefined) form.sourceOrder = candidate.index;
        else form.createdAt = candidate.createdAt;
      }
      punchForms.push(form);
    }
    return { punchForms, complete: completeDates.size === dates.length, completeDates: [...completeDates] };
  }

  let attendance;
  try {
    if (punchOnly) {
      const date = options?.punchDate;
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !validDate(date)) {
        return { punchForms: [], complete: false };
      }
      const { loaded, formCount } = await readFormCards(options?.refreshForms === true);
      const forms = options?.includeLeaveForms ? leaveRecords(loaded) : undefined;
      const { punchForms, complete } = await readPunchCards(loaded, [date]);
      return { punchForms, complete, ...(forms ? { forms, formCount } : {}) };
    }
    if (options?.formsOnly === true) return await readForms(true);
    attendance = await readExceptions();
    if (exceptionsOnly) return attendance;
    reportProgress('exceptions', attendance);
    const previews = new WeakMap();
    const onPage = options?.includePunches === true && options.progressToken ? (cards, formCount) => {
      const forms = cards.flatMap((card, index) => {
        if (!previews.has(card)) previews.set(card, availableFormRecord(card, index));
        const form = previews.get(card);
        return form ? [{ ...form, id: 'form-' + index, ...(form.createdAt === undefined ? { sourceOrder: index } : {}) }] : [];
      });
      reportProgress('form-pages', { ...attendance, partialForms: { forms, formCount, loadedCount: cards.length } });
    } : undefined;
    let { loaded, formCount } = await readFormCards(options?.refreshForms === true, undefined, onPage);
    const result = { ...attendance, forms: leaveRecords(loaded), formCount };
    if (options?.includePunches !== true) return result;
    reportProgress('forms', result);
    stopAt = Math.min(stopAt, Date.now() + 25_000);
    const dates = [...new Set(attendance.exceptions.map(row => row.date))];
    if (dates.length && route !== '#/my-forms') {
      // The leave detail may have unmounted every card used for the punch lookup.
      try {
        ({ loaded } = await readFormCards(false, { formCount, index: formCount - 1 }));
      } catch (error) {
        if (!['INCOMPLETE', 'FORMS_CHANGED'].includes(error?.code)) throw error;
        return { ...result, punchForms: [], punchComplete: false, punchCompleteDates: [] };
      }
    }
    const { punchForms, complete: punchComplete, completeDates: punchCompleteDates } = await readPunchCards(loaded, dates, true);
    return { ...result, punchForms, punchComplete, punchCompleteDates };
  } catch (error) {
    const incomplete = punchOnly ? { punchForms: [], complete: false } : {};
    if (['LOGIN_REQUIRED', 'INCOMPLETE', 'UNAVAILABLE'].includes(error?.code)) {
      return { ...incomplete, error: error.code, message: error.message,
        ...(error.partialForms ? { ...attendance, partialForms: error.partialForms } : {}) };
    }
    return { ...incomplete, error: 'UNAVAILABLE', message: '无法读取当前 WE-Time 页面。请刷新官方页面后重试。' };
  } finally {
    delete globalThis[lock];
    if (location.hash === route && route !== originalRoute) location.hash = originalRoute;
  }
}
