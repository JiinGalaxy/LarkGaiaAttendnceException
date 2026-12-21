// All entry points serialize the same DOM-only function into Chromium's isolated world.
async function approvalPage(command) {
  const route = '#/approval';
  const trusted = () => location.origin === 'https://feishu30.gaiaworkforce.com' && location.pathname === '/';
  const lock = '__larkGaiaAttendanceReadInProgress';
  const rawText = element => (element?.innerText ?? '').trim();
  const normalize = value => value.replace(/\s+/g, ' ').trim();
  const text = element => normalize(rawText(element));
  const visible = element => Boolean(element?.getClientRects().length);
  const find = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const error = (error, message) => ({ error, message });
  const refresh = command?.refresh === true;
  const verify = command != null && Object.hasOwn(command, 'verifyId');
  const hasExceptionTimeIds = command != null && Object.hasOwn(command, 'exceptionTimeIds');
  const hasSkippedExceptionTimeIds = command != null && Object.hasOwn(command, 'skipExceptionTimeIds');
  const filtersExceptionTimes = hasExceptionTimeIds || hasSkippedExceptionTimeIds;
  const queueOnly = filtersExceptionTimes || (command?.includeExceptionTimes === false && Object.keys(command).length === 1);
  const isStaging = command !== undefined && !refresh && !verify && !queueOnly;
  const isSubmitting = isStaging && command?.submit === true;
  const ids = command?.ids;
  const reviewed = command?.reviewed;
  const decision = command?.decision;
  const opinion = command?.opinion ?? '';
  const verificationTarget = command?.target;
  const progressToken = command?.progressToken;
  const deferVerification = command?.deferVerification;
  const expiresAt = verify || ((refresh || queueOnly || isSubmitting) && command.expiresAt !== undefined) ? command.expiresAt : Infinity;
  const timedOut = Symbol();
  const blockedByDialog = Symbol();
  const timeoutMessage = '审批等待超时，请刷新待办核对。';
  const pendingName = /^(?:pending(?: approval)?|待审批|待审核|待我审批|待处理)(?:\s*[(（]?\s*(\d+)\s*[)）]?)?$/i;
  const approvedName = /^(?:approved|已审批|已审核|已处理)(?:\s*[(（]?\s*(\d+)\s*[)）]?)?$/i;
  const allHistoryCount = /^(?:all|全部|所有)\s*[(（]\s*(\d+)\s*[)）]$/i;
  const approvedHistoryCount = /^(?:approved|已审批|已批准|已同意|已通过)\s*[(（]\s*(\d+)\s*[)）]$/i;
  const batchOptions = '.batch-processing-options > .batch-processing-option';
  const batchActions = '.batch-processing-actions .custom-footer > span.appearance-BatchProcessing-footer';
  const approveLabel = /^(?:approve|同意|批准|btn\.agree)$/i;
  const cancelLabel = /^(?:cancel|取消|btn\.cancel)$/i;
  const batchLabel = /^(?:batch processing|批量处理|批量操作)$/i;
  const exceptionTitle = /^(?:(?:attendance )?exception (?:complaint|application|appeal) form|(?:考勤|打卡)?异常(?:申诉|申请)单)(?:\s*[-–—:：]\s*.+)?$/i;
  const exceptionDateLabel = /^(?:date|exception date|日期|异常日期|发生日期|发生时间|form\.occurrence(?:Time|Date))$/i;
  const applicantLabel = /^(?:applicant(?: name)?|name|申请人姓名|申请人|姓名|form\.applyPersonName)$/i;
  const exceptionTimeLabel = /^(?:actual attendance time|adjust swipe time|modified punch time|应修改时间|调整刷卡时间|form\.(?:ModifiedPunchTime|modifiedSwipeCardTime))$/i;
  const dialogSelector = '.gui-dialog';
  const batchSelector = '.gui-batch-processing';
  const successSelector = '.gui-toptip[type="success"] .message';
  // The vendor's English translation of message.approveSuccess is "Done".
  const isApprovalReceipt = node => /^(?:审核完成|审批成功|审核成功|approval (?:completed|successful)|approved successfully|done)[.。!！]?$/i.test(text(node));
  const validWorkId = value => typeof value === 'string' ? /^[^\s,\u0000-\u001f\u007f-\u009f]{1,256}$/.test(value) :
    Number.isSafeInteger(value) && value > 0;

  if (!trusted()) return error('UNAVAILABLE', '请从当前已登录的 WE-Time 页面操作。');
  if (/^#\/request-leave(?:[/?#]|$)/i.test(location.hash)) {
    return error('DRAFT_OPEN', '请先在 WE-Time 完成或关闭请假草稿，再核对待审批列表。');
  }
  const validExceptionTimeIds = values => Array.isArray(values) && new Set(values).size === values.length &&
    values.every(id => typeof id === 'string' && id.trim() && id.length <= 1500);
  if ((refresh || filtersExceptionTimes) && ((command.expiresAt !== undefined && !Number.isSafeInteger(expiresAt)) ||
      (command.includeExceptionTimes !== undefined && command.includeExceptionTimes !== false) ||
      (hasExceptionTimeIds && hasSkippedExceptionTimeIds) ||
      (hasExceptionTimeIds && !validExceptionTimeIds(command.exceptionTimeIds)) ||
      (hasSkippedExceptionTimeIds && !validExceptionTimeIds(command.skipExceptionTimeIds)) ||
      !Object.keys(command).every(key => ['refresh', 'expiresAt', 'includeExceptionTimes', 'exceptionTimeIds',
        'skipExceptionTimeIds'].includes(key)))) {
    return error('INVALID', '无法识别待办刷新参数。');
  }
  if (verify && (typeof command.verifyId !== 'string' || !command.verifyId.trim() || command.verifyId.length > 1500 ||
      typeof command.historyWasAbsent !== 'boolean' || (command.sawSuccess !== undefined && typeof command.sawSuccess !== 'boolean') ||
      (verificationTarget !== undefined && (!verificationTarget || !validWorkId(verificationTarget.processId) ||
        !validWorkId(verificationTarget.workItemId) || Object.keys(verificationTarget).length !== 2)) ||
      !Number.isSafeInteger(expiresAt) || !Object.keys(command).every(key =>
        ['verifyId', 'historyWasAbsent', 'sawSuccess', 'expiresAt', 'target'].includes(key)))) {
    return error('INVALID', '请核对需要回查的审批单据。');
  }
  if (isStaging && (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !id.length || id.length > 1500) ||
      !['agree', 'reject'].includes(decision) || typeof opinion !== 'string' || opinion.length > 1000 ||
      (isSubmitting && (!opinion.trim() || opinion.length > 200 ||
        (command.expiresAt !== undefined && !Number.isSafeInteger(expiresAt)))))) {
    return error('INVALID', '请核对所选待审批单据和审批意见。');
  }
  if (reviewed !== undefined && (!isSubmitting || ids.length !== 1 || reviewed?.id !== ids[0])) {
    return error('INVALID', '请核对所选待审批单据。');
  }
  if (progressToken !== undefined && (!isSubmitting || ids.length !== 1 || typeof progressToken !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(progressToken))) {
    return error('INVALID', '无法识别审批进度请求。');
  }
  if (deferVerification !== undefined && (!isSubmitting || typeof deferVerification !== 'boolean')) {
    return error('INVALID', '无法识别审批回查请求。');
  }
  if (Date.now() >= expiresAt) return error('APPROVAL_TIMEOUT', timeoutMessage);
  if (globalThis[lock]) return error('BUSY', 'WE-Time 标签页正在核对，请稍后重试。');
  globalThis[lock] = true;
  const original = location.hash;
  let staged = false;

  function reportProgress(phase) {
    if (!progressToken) return;
    try {
      const delivery = globalThis.chrome?.runtime?.sendMessage?.({ type: 'we-time-approval-progress', token: progressToken, phase });
      delivery?.catch?.(() => {});
    } catch {
      // The workbench can close while WE-Time is still processing the request.
    }
  }

  function checkDeadline(closingBatch) {
    if (Date.now() >= expiresAt) throw timedOut;
    if (refresh || verify) {
      const page = document.querySelector('.module-approval');
      if (find(document, dialogSelector).length ||
          (page && find(page, batchSelector).some(batch => batch !== closingBatch))) throw blockedByDialog;
    }
  }

  async function waitFor(read, milliseconds = 6000, { expected = route, returningFrom, closingBatch } = {}) {
    const deadline = Math.min(Date.now() + milliseconds, expiresAt);
    while (trusted() && (location.hash === expected || location.hash === returningFrom)) {
      checkDeadline(closingBatch);
      if (Date.now() >= deadline) return null;
      const result = location.hash === expected ? read() : null;
      if (result) return result;
      const delay = Math.min(100, Math.max(0, deadline - Date.now()));
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    throw new Error('page changed');
  }

  function visibleApprovalPage() {
    const page = document.querySelector('.module-approval');
    return visible(page) ? page : null;
  }

  async function waitForApprovalReturn(detailRoute) {
    const page = await waitFor(visibleApprovalPage, 4000, { returningFrom: detailRoute });
    if (!page && trusted() && location.hash === detailRoute && !find(document, dialogSelector).length) {
      location.hash = route;
    }
    return page;
  }

  function enableApprovalScroll(loader) {
    if (loader.clientHeight < 2 || loader.scrollHeight < 2 || !loader.style) return;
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

  async function readNextPage(getLoader, read, milliseconds) {
    let loader;
    let restoreScroll;
    let scrolled = false;
    let signalAfter;
    const onScroll = () => { scrolled = true; };
    try {
      return await waitFor(() => {
        const result = read();
        if (result) return result;
        const current = getLoader();
        if (!visible(current)) return null;
        if (current !== loader) {
          loader?.removeEventListener?.('scroll', onScroll);
          restoreScroll?.();
          loader = current;
          restoreScroll = null;
          scrolled = false;
          signalAfter = undefined;
          loader.addEventListener?.('scroll', onScroll);
        }
        if (loader.scrollHeight <= loader.clientHeight && !restoreScroll) {
          // The official loader ignores scroll events at zero when its first page fits.
          restoreScroll = enableApprovalScroll(loader);
        }
        const bottom = loader.scrollHeight - loader.clientHeight;
        if (bottom <= 0) return null;
        if (signalAfter === undefined) {
          signalAfter = Date.now() + 1200;
          loader.scrollTop = loader.scrollHeight;
        } else if (!scrolled && Date.now() >= signalAfter && loader.scrollTop >= bottom - 1) {
          scrolled = true;
          loader.dispatchEvent?.(new Event('scroll'));
        }
        return null;
      }, milliseconds);
    } finally {
      loader?.removeEventListener?.('scroll', onScroll);
      restoreScroll?.();
    }
  }

  function record(card) {
    const title = text(card.querySelector('.my-form-list-title'));
    const fields = find(card, '.form-list-label').map(field => {
      const name = text(field.children[0]);
      const value = rawText(field.children[field.children.length - 1]);
      return field.children.length > 1 ? [name.replace(/[:：]$/, ''), value] :
        (rawText(field).match(/^([^:：]+)[:：]\s*([\s\S]*)$/)?.slice(1) ?? []);
    });
    const fieldValue = pattern => fields.find(([name, value]) => value && pattern.test(normalize(name)))?.[1] ?? '';
    const valueOf = pattern => normalize(fieldValue(pattern));
    const applicant = valueOf(/^(?:applicant(?: name)?|requested by|requester|employee(?: name)?|creator(?: name)?|申请人姓名|申请人|提交人|发起人|员工姓名|创建人(?:姓名)?)$/i) ||
      valueOf(applicantLabel);
    if (!title || !applicant) return null;
    const employeeNumber = valueOf(/^(?:(?:applicant\s*)?work number|employee (?:id|number|no\.?)|(?:申请人\s*)?工号|员工(?:编号|工号))$/i);
    const start = valueOf(/^(?:(?:start|begin)(?: time| date)?|开始(?:时间|日期)|起始(?:时间|日期)|请假开始时间)$/i);
    const end = valueOf(/^(?:end(?: time| date)?|结束(?:时间|日期)|截止(?:时间|日期)|请假结束时间)$/i);
    const period = [start, end].filter(Boolean).join(' 至 ') ||
      (exceptionTitle.test(title) ? valueOf(exceptionDateLabel) : '') ||
      valueOf(/^(?:period|date|日期|时段|申请时段)$/i);
    const number = valueOf(/^(?:form (?:no\.?|number)|request (?:no\.?|number)|单据编号|单号|表单编号)$/i);
    const summary = valueOf(/^(?:duration|(?:total )?hours|计假时长|请假时长|时长|时数)$/i);
    const reason = fieldValue(/^(?:reason|leave reason|reason for leave|abnormal reason|异常原因|原因|请假原因|申请原因)$/i);
    const descriptionLabel = /^(?:detailed description|description|详细描述|详细说明|说明|请假说明)$/i;
    const description = fieldValue(descriptionLabel);
    const blankLeave = /^(?:leave request form|请假申请单)(?:$| - )/i.test(title) &&
      fields.some(([name, value]) => descriptionLabel.test(normalize(name)) && value === '');
    const id = JSON.stringify([title, applicant, number, period]);
    if (id.length > 1500) return null;
    return { card, item: { id, title, applicant, ...(period ? { period } : {}), ...(summary ? { summary } : {}),
      ...(employeeNumber ? { employeeNumber } : {}),
      ...(reason ? { reason } : {}), ...(description || blankLeave ? { description } : {}) } };
  }

  function checkbox(card) {
    const choices = find(card, 'input[type="checkbox"], [role="checkbox"]').filter(element =>
      element.tagName === 'INPUT' ? typeof element.checked === 'boolean' :
        /^(?:true|false)$/.test(element.getAttribute('aria-checked') ?? ''));
    if (choices.length !== 1) return null;
    const [control] = choices;
    return !control.disabled && control.getAttribute('aria-disabled') !== 'true' ? control : null;
  }

  const checked = element => element.tagName === 'INPUT' ? element.checked : element.getAttribute('aria-checked') === 'true';

  function approvalTab(page, name) {
    const matches = find(page, '.gui-tabs.approve-state-tabs > .tabs-hd > li').filter(tab => name.test(text(tab)));
    return matches.length === 1 ? matches[0] : null;
  }

  function selectedTab(tab) {
    return Boolean(tab && [...tab.classList].some(token => token === 'selected' || token === 'active'));
  }

  async function switchApprovalTab(page, name) {
    const tab = approvalTab(page, name);
    if (!tab) return false;
    checkDeadline();
    if (!selectedTab(tab)) tab.click();
    return Boolean(await waitFor(() => selectedTab(approvalTab(page, name))));
  }

  async function readQueue(page, name, checkStatus, targetId) {
    const history = name === approvedName;
    const currentTab = () => approvalTab(page, name);
    const activeTab = () => {
      const tab = currentTab();
      return selectedTab(tab) ? tab : null;
    };
    const historyFilters = () => find(page, '.h5s-form-status.approved > li');
    const visibleCards = () => find(page, '.my-form-list');
    const cards = () => activeTab() ? visibleCards() : [];
    const emptyHint = () => page.querySelector('.empty-title') || page.querySelector('.empty-prompt');
    const tab = await waitFor(currentTab);
    if (!tab) return null;
    checkDeadline();
    const switchingTabs = !activeTab();
    const previousCards = switchingTabs ? visibleCards() : [];
    const previousHint = switchingTabs ? emptyHint() : null;
    if (switchingTabs) tab.click();
    let signedFilter = false;
    function counters() {
      const count = text(activeTab()).match(name)?.[1];
      const tabTotal = count === undefined ? null : Number(count);
      if (name === pendingName) {
        const summaries = find(page, '.form-total-count');
        if (!summaries.length) return { total: tabTotal };
        if (summaries.length !== 1) return null;
        const [summary] = summaries;
        const loadedNodes = find(summary, '.form-total-loaded');
        const values = text(summary).match(/\d+/g);
        if (loadedNodes.length !== 1 || values?.length !== 2 || text(loadedNodes[0]) !== values[1]) return null;
        const [total, loaded] = values.map(Number);
        if (![total, loaded].every(Number.isSafeInteger) || loaded > total || (tabTotal !== null && tabTotal !== total)) return null;
        return { total, loaded };
      }
      const filters = historyFilters();
      if (!filters.length) return signedFilter ? null : { total: tabTotal };
      const selected = filters.filter(selectedTab);
      if (selected.length !== 1) return null;
      const label = text(selected[0]);
      const statusCount = approvedHistoryCount.exec(label) || (!signedFilter && allHistoryCount.exec(label));
      return statusCount ? { total: Number(statusCount[1]), nested: true } : null;
    }
    const matchesCount = (counts, items) => counts?.total === items.length &&
      (counts.loaded === undefined || counts.loaded === items.length);
    const cardStatesMatch = (counts, items) => counts && (counts.nested || items.every(checkStatus));

    function firstPage(oldCards, oldHint) {
      let emptySince = null;
      return waitFor(() => {
        if (!activeTab()) return null;
        const counts = counters();
        const items = cards();
        if (items.length && cardStatesMatch(counts, items) && counts.total !== 0 &&
            (!counts.nested || items.length <= counts.total) && items.every(item => !oldCards.includes(item))) {
          return { items, empty: false, nested: counts.nested };
        }
        const hint = emptyHint();
        const empty = !items.length && counts && (counts.total === null || matchesCount(counts, items)) &&
          hint !== oldHint && visible(hint) &&
          /^(?:no requests? for your approval|no (?:pending requests?|requests?|forms?|form applications?|data)|暂无(?:待审批|待审核|待处理|审批记录|表单申请|数据)(?:单据|事项|记录)?)[.。]?$/i.test(text(hint));
        if (!empty) { emptySince = null; return null; }
        emptySince ??= Date.now();
        return Date.now() - emptySince >= 1200 ? { items: [], empty: true, nested: counts.nested } : null;
      });
    }

    let initial = await firstPage(previousCards, previousHint);
    if (!initial) return null;
    if (history && initial.nested) {
      const approved = historyFilters().filter(filter => approvedHistoryCount.test(text(filter)));
      if (approved.length !== 1) return null;
      const [filter] = approved;
      signedFilter = true;
      if (!selectedTab(filter)) {
        // Changing the official status resets the list and starts another query.
        const beforeFilter = cards();
        const beforeHint = emptyHint();
        checkDeadline();
        filter.click();
        initial = await firstPage(beforeFilter, beforeHint);
        if (!initial) return null;
      }
    }
    const { empty } = initial;
    const listLoader = () => page.querySelector('.gui-infinite-loader');
    const reachedFooter = loader => visible(loader) && [...loader.children].some(child =>
      visible(child) && !child.classList?.contains?.('my-form-list') &&
      /^(?:no more (?:data|records?|requests?)|没有更多(?:数据|记录|单据)|暂无更多(?:数据|记录|单据))[.。]?$/i.test(text(child)));
    let items = initial.items;
    const deadline = Date.now() + 20000;
    while (!empty && Date.now() < deadline) {
      checkDeadline();
      const loader = listLoader();
      if ((targetId && signedFilter && items.some(card => record(card)?.item.id === targetId)) ||
          matchesCount(counters(), items) || reachedFooter(loader)) break;
      const previous = items.length;
      const readProgress = () => {
        const rows = cards();
        const counts = counters();
        if (rows.length < previous || !cardStatesMatch(counts, rows)) return null;
        return rows.length > previous || matchesCount(counts, rows) || reachedFooter(listLoader()) ? rows : null;
      };
      const remaining = Math.min(3000, deadline - Date.now());
      const more = await readNextPage(listLoader, readProgress, remaining);
      if (!more) break;
      items = more;
    }
    checkDeadline();
    if (!activeTab()) return null;
    const parsed = items.map(record).filter(Boolean);
    const frequencies = new Map();
    for (const { item } of parsed) frequencies.set(item.id, (frequencies.get(item.id) ?? 0) + 1);
    const records = parsed.filter(({ item }) => frequencies.get(item.id) === 1);
    const finalCounts = counters();
    const finalTotal = empty ? 0 : finalCounts?.total ?? null;
    const countComplete = matchesCount(finalCounts, items);
    const footerComplete = finalCounts?.total === null && reachedFooter(listLoader());
    const complete = Boolean(finalCounts) && records.length === items.length && (empty || countComplete || footerComplete);
    if (!empty && !records.length) return null;
    return { records, complete, total: finalTotal, signedFilter: signedFilter && finalCounts?.nested === true };
  }

  function isPendingCard(card) {
    const status = text(card.querySelector('.approve-status'));
    return ![...card.classList].some(token => /^(?:state-)?(?:COMPLETED|REJECT|CANCEL)$/i.test(token)) &&
      !/^(?:approved|completed|rejected|cancelled|canceled|已审批|已通过|已驳回|已撤销|已完成)$/i.test(status);
  }

  function verifiedApproval(card, signed, exactTarget = false) {
    const status = text(card.querySelector('.approve-status'));
    const hasClass = pattern => [...card.classList].some(token => pattern.test(token));
    if (hasClass(/^(?:state-)?(?:REJECT|CANCEL)$/i)) return false;
    if (hasClass(/^(?:state-)?COMPLETED$/i) && /^(?:approved|已批准|已同意|已通过)$/i.test(status)) return true;
    // The signed filter covers the current approver's action; these states describe the whole workflow.
    return signed?.signedFilter && (signed.complete || exactTarget) && hasClass(/^(?:state-)?(?:ACTIVE|COMPLETING)$/i) &&
      /^(?:pending(?: approval)?|in progress|待审批|待审核|审批中|审核中)$/i.test(status);
  }

  async function inspectSignedWorkItem(page, card, target) {
    checkDeadline();
    if (location.hash !== route || card.isConnected === false || !visible(card) ||
        !selectedTab(approvalTab(page, approvedName))) return { match: false, page };
    card.click();
    const detailRoute = location.hash;
    const query = detailRoute.match(/^#\/form-detail\?([^#]+)$/)?.[1];
    if (!query) return { match: false, page: detailRoute === route ? page : null };

    // The official Approved card routes to its own process and work item without a write.
    const params = new URLSearchParams(query);
    const hasValue = (key, value) => {
      const values = params.getAll(key);
      return values.length === 1 && values[0] === String(value);
    };
    const match = hasValue('requestSource', '2') && hasValue('isApprove', 'false') &&
      hasValue('formType', 'PROCESSLEAVEFORM') && hasValue('processId', target.processId) &&
      hasValue('workItemId', target.workItemId);
    history.back();
    return { match, page: await waitForApprovalReturn(detailRoute) };
  }

  function singleControl(root, selector, label) {
    const matches = find(root, selector).filter(element => label.test(text(element)));
    if (matches.length !== 1) return null;
    const [control] = matches;
    return control.disabled || control.getAttribute?.('aria-disabled') === 'true' ? null : control;
  }

  function officialBatch(page) {
    const batches = find(page, batchSelector);
    return batches.length === 1 ? batches[0] : null;
  }

  async function readExceptionTime(item, card, milliseconds) {
    checkDeadline();
    const queuePage = document.querySelector('.module-approval');
    if (!queuePage || find(queuePage, batchSelector).length || find(document, dialogSelector).length ||
        card.isConnected === false) return null;
    card.click();
    const detailRoute = location.hash;
    const query = detailRoute.match(/^#\/form-detail\?(.+)$/)?.[1];
    if (!query) {
      if (detailRoute !== route) throw new Error('page changed');
      return null;
    }
    const params = new URLSearchParams(query);
    let time = null;
    try {
      if (params.get('formType') === 'ExceptionHandlingprocess' && params.get('isApprove') === 'true' &&
          params.get('processId') && params.get('workItemId')) {
        time = await waitFor(() => {
          const panels = find(document, '.form-detail-page');
          const details = panels.filter(panel => !panels.some(other => other !== panel && panel.contains(other)));
          if (details.length !== 1) return null;
          const fields = find(details[0], '.gui-form-group').map(group => [
            text(group.querySelector('.form-label')).replace(/[:：]$/, ''), text(group.querySelector('.form-field')),
          ]);
          function uniqueValue(label) {
            const matches = fields.filter(([name]) => label.test(name));
            return matches.length === 1 ? matches[0][1] : '';
          }
          const names = fields.filter(([label]) => applicantLabel.test(label));
          if (uniqueValue(exceptionDateLabel) !== item.period || names.length > 1 ||
              (names.length === 1 && names[0][1] !== item.applicant)) return null;
          const number = JSON.parse(item.id)[2];
          if (number && uniqueValue(/^(?:form (?:no\.?|number)|单据编号|表单编号|单号)$/i) !== number) return null;
          const value = uniqueValue(exceptionTimeLabel);
          const match = value.match(/^(?:(\d{4}-\d{2}-\d{2})[ T])?((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$/);
          return match && (!match[1] || match[1] === item.period) ? match[2] : null;
        }, milliseconds, { expected: detailRoute });
      }
    } finally {
      if (trusted() && location.hash === detailRoute) history.back();
    }
    return { time, page: await waitForApprovalReturn(detailRoute) };
  }

  async function readPendingTimes(pending) {
    if (!pending.complete) return pending;
    const requested = hasExceptionTimeIds ? new Set(command.exceptionTimeIds) : null;
    const skipped = hasSkippedExceptionTimeIds ? new Set(command.skipExceptionTimeIds) : null;
    const times = new Map();
    const deadline = Math.min(expiresAt, Date.now() + 15000);
    let latest = pending;
    for (const { item } of pending.records) {
      const remaining = deadline - Date.now();
      if (remaining < 1000) break;
      if ((requested && !requested.has(item.id)) || skipped?.has(item.id)) continue;
      if (!exceptionTitle.test(item.title) || !/^\d{4}-\d{2}-\d{2}$/.test(item.period ?? '')) continue;
      const row = latest.records.find(entry => entry.item.id === item.id);
      if (!row) continue;
      const detail = await readExceptionTime(item, row.card, Math.min(2500, remaining));
      if (!detail) continue;
      if (detail.time) times.set(item.id, detail.time);
      if (!detail.page) break;
      latest = await readQueue(detail.page, pendingName, isPendingCard);
      if (!latest?.complete) return { ...(latest ?? pending), complete: false };
    }
    return { ...latest, records: latest.records.map(row => {
      const time = times.get(row.item.id);
      return time ? { ...row, item: { ...row.item, exceptionTime: time } } : row;
    }) };
  }

  function batchSelection(batch) {
    const ids = new Set();
    const checked = [];
    const options = find(batch, batchOptions);
    for (const option of options) {
      const cards = find(option, '.my-form-list');
      const markers = find(option, 'span.batch-processing-status');
      if (cards.length !== 1 || markers.length !== 1 || !isPendingCard(cards[0])) return null;
      const row = record(cards[0]);
      const [marker] = markers;
      const classes = [...marker.classList];
      const on = classes.includes('iconfont-tick-circle');
      const off = classes.includes('iconfont-tick-circle-o');
      if (!row || ids.has(row.item.id) || on === off || marker.getAttribute?.('aria-disabled') === 'true') return null;
      ids.add(row.item.id);
      if (on) checked.push(row.item.id);
    }
    const summary = find(batch, '.batch-processing-selected-text');
    if (summary.length === 1) {
      const selectedCount = text(summary[0]).match(/^(?:selected|已选(?:择)?)\s*[(（]\s*(\d+)\s*[)）]$/i);
      if (!selectedCount || Number(selectedCount[1]) !== checked.length) return null;
    } else {
      // WE-Time replaces the selected-count node with an inline count when all options are checked.
      if (summary.length || !ids.size || checked.length !== ids.size) return null;
      const toggle = '.batch-processing-actions .custom-footer .toggle-all';
      const markers = find(batch, toggle + ' > span.batch-processing-status');
      const labels = find(batch, toggle + ' > .batch-processing-toggle-container');
      const count = text(labels[0]).match(/[(（]\s*(\d+)\s*[)）]$/);
      if (markers.length !== 1 || labels.length !== 1 || !count || Number(count[1]) !== checked.length ||
          ![...markers[0].classList].includes('iconfont-tick-circle') ||
          [...markers[0].classList].includes('iconfont-tick-circle-o')) return null;
    }
    return { ids, checked, options };
  }

  async function closeEmptyOfficialBatch(page) {
    const batch = page && officialBatch(page);
    if (!batch || find(document, dialogSelector).length || batchSelection(batch)?.checked.length !== 0) return false;
    const cancel = singleControl(batch, batchActions, cancelLabel);
    if (!cancel) return false;
    checkDeadline(batch);
    cancel.click();
    return Boolean(await waitFor(() => !find(page, batchSelector).length, 2000, { closingBatch: batch }));
  }

  async function settleApproval(page, selectionIsReady, observeSuccess, reportSubmitted) {
    function readyOpinion(dialog) {
      const titles = find(dialog, '.dialog-title');
      // Walle's auto-resize copy has no placeholder. Only the real textarea accepts the opinion.
      const editors = find(dialog, '.dialog-bd .dialog-content .gui-textarea textarea[placeholder]');
      const counters = find(dialog, '.dialog-bd .dialog-content .gui-textarea .textarea-counter');
      const length = counters.length === 1 ? text(counters[0]).match(/^(\d+)\s*\/\s*200$/)?.[1] : undefined;
      const approvedEditor = editors.length === 1 && editors[0].tagName === 'TEXTAREA' &&
        !editors[0].readOnly && !editors[0].disabled && length !== undefined;
      const opinionTitle = titles.length === 1 &&
        /^(?:(?:audit|approval|approve|review) (?:opinion|comments?)|审核意见|审批意见|auditOpinion)$/i.test(text(titles[0]));
      const customOpinion = (titles.length === 0 || (titles.length === 1 && !text(titles[0]))) &&
        dialog.classList?.contains('audit-opinion') && /^(?:(?:please )?enter (?:the |your )?(?:audit|approval|approve|review) (?:opinion|comments?)|please update your comments for this action(?:\.{3}|…)|请输入(?:审核|审批)意见|enterauditOpinion)$/i
          .test(editors[0]?.getAttribute('placeholder') ?? '');
      return (opinionTitle || customOpinion) && approvedEditor && selectionIsReady()
        ? { editor: editors[0], length: Number(length) } : null;
    }
    const state = await waitFor(() => {
      observeSuccess();
      const dialogs = find(document, dialogSelector);
      if (dialogs.length !== 1) return !dialogs.length && !find(page, batchSelector).length ? { defaultOpinion: true } : null;
      const [dialog] = dialogs;
      const field = readyOpinion(dialog);
      return field ? { dialog, ...field } : null;
    }, 10000);
    if (!state) return null;
    if (state.defaultOpinion) {
      reportSubmitted();
    } else {
      const { dialog, editor } = state;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setter) return null;
      const expectedLength = opinion.trim().length;
      const sameLengthReplacement = editor.value !== opinion && state.length === expectedLength;
      checkDeadline();
      setter.call(editor, opinion);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      const modalApprove = await waitFor(() => {
        const current = find(document, dialogSelector);
        if (current.length !== 1 || current[0] !== dialog) return null;
        const field = readyOpinion(dialog);
        if (!field || field.editor.value !== opinion || field.length !== expectedLength) return null;
        // Walle also renders the stored value in the sizing copy, even if the length did not change.
        const copies = dialog.querySelectorAll('.dialog-bd .dialog-content .gui-textarea textarea:not([placeholder])');
        if (copies.length > 1 || (copies.length && copies[0].value !== opinion) ||
            (sameLengthReplacement && copies.length !== 1)) return null;
        return singleControl(dialog, '.dialog-ft button', approveLabel);
      }, 2000);
      if (!modalApprove) return null;
      checkDeadline();
      reportSubmitted();
      modalApprove.click();
    }
    const closed = await waitFor(() => {
      observeSuccess();
      return !find(page, batchSelector).length && find(document, dialogSelector).length === 0;
    }, 10000);
    return closed ? { defaultOpinion: Boolean(state.defaultOpinion) } : null;
  }

  async function submitOne(page, id, history) {
    const historyWasAbsent = history?.complete === true && !history.records.some(row => row.item.id === id);
    let sawSuccess = false;
    function outcome(status, message, submissionAttempted = false) {
      return { id, status, ...(message ? { message } : {}), submissionAttempted,
        ...(status === 'accepted' ? { sawSuccess } : {}),
        ...(status === 'unconfirmed' && submissionAttempted ? { historyWasAbsent, sawSuccess } : {}) };
    }
    let attempted = false;
    let batch;
    const stillReviewed = item => reviewed === undefined || (item &&
      ['id', 'title', 'applicant', 'period', 'summary', 'employeeNumber', 'reason', 'description']
        .every(field => item[field] === reviewed[field]));
    try {
      reportProgress('review');
      const pending = await readQueue(page, pendingName, isPendingCard);
      const target = pending?.records.find(row => row.item.id === id && row.item.period);
      if (!pending?.complete || !target) {
        return outcome('not-submitted', '无法在最新待审批清单中唯一核实这张单据。');
      }
      if (!stillReviewed(target.item)) return outcome('not-submitted', '官方单据的内容已变化，请重新核对。');
      if (find(document, dialogSelector).length) return outcome('not-submitted', '官方页面有未关闭的弹窗。');
      if (officialBatch(page)) return outcome('not-submitted', '官方页面已有批量处理选项，请先清理选中状态。');
      const open = singleControl(page, '.batch-operation-button', batchLabel);
      if (!open) return outcome('not-submitted', '无法找到官方批量处理入口。');
      checkDeadline();
      open.click();
      batch = await waitFor(() => officialBatch(page));
      if (!batch) return outcome('not-submitted', '官方批量处理清单未打开。');

      const before = await waitFor(() => batchSelection(batch), 2000);
      if (!before || before.checked.length || before.ids.size !== pending.records.length ||
          !pending.records.every(row => before.ids.has(row.item.id))) {
        return outcome('not-submitted', '无法核实官方选择清单与待审批单据一致。');
      }
      const option = before.options.find(row => record(row.querySelector('.my-form-list'))?.item.id === id);
      const marker = option?.querySelector('span.batch-processing-status');
      if (!marker) return outcome('not-submitted', '未在官方选择清单中找到这张待审批单据。');
      checkDeadline();
      marker.click();
      function selectionIsReady() {
        if (officialBatch(page) !== batch) return false;
        const selection = batchSelection(batch);
        return selection?.checked.length === 1 && selection.checked[0] === id &&
          [...before.ids].every(value => selection.ids.has(value)) && selection.ids.size === before.ids.size &&
          (!reviewed || selection.options.some(row => {
            const item = record(row.querySelector('.my-form-list'))?.item;
            return item?.id === id && stillReviewed(item);
          }));
      }
      const ready = await waitFor(() => selectionIsReady() && singleControl(batch, batchActions, approveLabel), 2000);
      if (!ready) return outcome('not-submitted', '无法确认官方页面只选中了这一张单据。');

      // Walle reuses the same toast DOM node if consecutive approvals show identical text.
      if (deferVerification && !await waitFor(() => !find(document, successSelector).some(isApprovalReceipt), 6000)) {
        return outcome('not-submitted', 'WE-Time 的上一条审批回执尚未消失，请刷新待办后核对。');
      }
      if (deferVerification && (!selectionIsReady() || singleControl(batch, batchActions, approveLabel) !== ready ||
          find(document, dialogSelector).length)) {
        return outcome('not-submitted', '等待回执期间官方选择已变化，请重新核对。');
      }
      // The official tenant may submit on the first click when no opinion dialog is configured.
      const previousSuccess = new Set(find(document, successSelector).filter(node => !deferVerification || isApprovalReceipt(node)));
      let reportedSubmission = false;
      const reportSubmitted = () => {
        if (reportedSubmission) return;
        reportedSubmission = true;
        reportProgress('submit');
      };
      const observeSuccess = () => {
        if (!sawSuccess && find(document, successSelector).some(node => !previousSuccess.has(node) && isApprovalReceipt(node))) {
          sawSuccess = true;
          reportSubmitted();
          reportProgress('accepted');
        }
      };
      checkDeadline();
      attempted = true;
      ready.click();
      const settled = await settleApproval(page, selectionIsReady, observeSuccess, reportSubmitted);
      if (!settled && !await closeEmptyOfficialBatch(page)) {
        return outcome('unconfirmed', '未收到官方审批完成信号，请刷新核对。', true);
      }
      if (deferVerification) {
        return sawSuccess ? outcome('accepted', settled?.defaultOpinion ? '本次使用了 WE-Time 的默认审批意见。' : '', true) :
          outcome('unconfirmed', '未收到这张单据的官方审批回执，请刷新核对。', true);
      }
      const signed = await readQueue(page, approvedName, card => !isPendingCard(card));
      // Returning to Pending reloads the list after the official batch dialog has closed.
      const refreshed = await readQueue(page, pendingName, isPendingCard);
      const match = signed?.records.find(row => row.item.id === id);
      if (!refreshed?.complete || refreshed.records.some(row => row.item.id === id) ||
          (!sawSuccess && !(historyWasAbsent && signed?.complete)) || !match || !verifiedApproval(match.card, signed)) {
        return outcome('unconfirmed', '官方审批结果尚未核实，请刷新后查看。', true);
      }
      if (!sawSuccess) {
        reportSubmitted();
        reportProgress('accepted');
      }
      return outcome('approved', settled?.defaultOpinion ? '本次使用了 WE-Time 的默认审批意见。' : '', true);
    } catch (failure) {
      const message = failure === timedOut ? timeoutMessage : '官方审批页面已变化，请刷新核对。';
      return outcome(attempted ? 'unconfirmed' : 'not-submitted', message, attempted);
    } finally {
      if (!attempted && batch && officialBatch(page) === batch) {
        singleControl(batch, batchActions, cancelLabel)?.click();
      } else if (attempted && (officialBatch(page) || find(document, dialogSelector).length)) {
        staged = true;
      }
    }
  }

  try {
    if ((!isStaging || isSubmitting) && location.hash === route) {
      await closeEmptyOfficialBatch(document.querySelector('.module-approval'));
    }
    checkDeadline();
    if (location.hash !== route) location.hash = route;
    let page = await waitFor(visibleApprovalPage);
    if (!page) return error('UNAVAILABLE', '请确认 WE-Time 已登录，并可打开「我的审批」。');
    let signedHistory;
    let signedTargetMatches = false;
    if (verify && (verificationTarget || command.historyWasAbsent || command.sawSuccess)) {
      if (selectedTab(approvalTab(page, approvedName)) && !await switchApprovalTab(page, pendingName)) {
        return error('INCOMPLETE', '无法刷新 WE-Time 的审批记录，请在官方页面核对。');
      }
      signedHistory = await readQueue(page, approvedName, card => !isPendingCard(card),
        verificationTarget ? command.verifyId : undefined);
      if (verificationTarget && signedHistory?.signedFilter) {
        const candidate = signedHistory.records.find(row => row.item.id === command.verifyId);
        if (candidate && verifiedApproval(candidate.card, signedHistory, true)) {
          const detail = await inspectSignedWorkItem(page, candidate.card, verificationTarget);
          if (!detail.page) return error('INCOMPLETE', '无法返回 WE-Time 待审批列表，请刷新待办后核对。');
          page = detail.page;
          signedTargetMatches = detail.match;
        }
      }
    }
    if ((refresh || verify) && selectedTab(approvalTab(page, pendingName))) {
      if (!await switchApprovalTab(page, approvedName)) {
        return error('INCOMPLETE', '无法刷新 WE-Time 的待审批列表，请在官方页面核对。');
      }
    }
    const pending = await readQueue(page, pendingName, isPendingCard);
    if (!pending) return error('INCOMPLETE', '无法读取待审批列表，请在 WE-Time 核对。');
    const { records, complete, total } = pending;
    if (verify) {
      const match = signedHistory?.records.find(row => row.item.id === command.verifyId);
      const signed = verificationTarget ? signedTargetMatches :
        signedHistory?.complete && match && verifiedApproval(match.card, signedHistory);
      const approved = Boolean(complete && !records.some(row => row.item.id === command.verifyId) &&
        signed);
      return { ok: true, approved, items: records.map(({ item }) => item), complete, total };
    }
    if (!isStaging) {
      const displayed = command?.includeExceptionTimes === false ? pending : await readPendingTimes(pending);
      return { ok: true, items: displayed.records.map(({ item }) => item), complete: displayed.complete, total: displayed.total };
    }

    const byId = new Map(records.map(record => [record.item.id, record]));
    const selected = ids.map(id => byId.get(id));
    if (selected.some(item => !item)) return error('INCOMPLETE', '所选待审批单据已变化或无法唯一定位，请刷新后重选。');
    if (isSubmitting) {
      if (decision !== 'agree') return error('INVALID', '当前仅支持直接提交同意审批。');
      if (!complete) return error('INCOMPLETE', '待审批清单未读齐，无法核实所选单据。');
      if (!singleControl(page, '.batch-operation-button', batchLabel)) {
        return { ok: true, results: ids.map(id => ({ id, status: 'not-submitted', message: '无法核实官方审批提交控件。' })) };
      }
      const history = deferVerification ? undefined : await readQueue(page, approvedName, card => !isPendingCard(card));
      const results = [];
      let stopped = false;
      for (const id of ids) {
        if (stopped) {
          results.push({ id, status: 'not-submitted', message: '前一张单据未核实，本张未提交。' });
          continue;
        }
        const result = await submitOne(page, id, history);
        results.push(result);
        stopped = result.status !== (deferVerification ? 'accepted' : 'approved');
      }
      return { ok: true, results, submissionAttempted: results.some(result => result.submissionAttempted) };
    }
    const targets = new Set(ids);
    const controls = records.map(({ item, card }) => ({ control: checkbox(card), target: targets.has(item.id) }));
    const canSelect = complete && controls.every(({ control, target }) => control && (target || !checked(control)));
    let selectionReady = false;
    if (canSelect) {
      for (const { control, target } of controls) {
        if (target && !checked(control)) control.click();
      }
      selectionReady = Boolean(await waitFor(() => controls.every(({ control, target }) =>
        control.isConnected !== false && checked(control) === target) ? true : null, 2000));
    }

    const label = decision === 'agree' ? '同意' : '驳回';
    const note = document.createElement('p');
    note.id = 'lark-gaia-approval-batch-note';
    note.setAttribute('role', 'status');
    note.style.cssText = 'margin:0;padding:12px;background:#fff5d7;color:#493513;white-space:pre-wrap';
    const instruction = selectionReady ? '请确认已选单据并在 WE-Time 执行。' : '请按清单在 WE-Time 手动选择并确认。';
    note.textContent = [`考勤工作台 · 拟${label} ${selected.length} 条。${instruction}`,
      ...selected.map(({ item }) => [item.title, item.applicant, item.period].filter(Boolean).join(' · ')),
      ...(opinion.trim() ? ['拟填写的审批意见', opinion.trim()] : [])].join('\n');
    document.getElementById(note.id)?.remove();
    page.prepend(note);
    staged = true;
    return {
      ok: true,
      message: selectionReady ? '已在 WE-Time 选择单据，请核对后确认审批。' : '已打开 WE-Time 并显示核对清单，请手动选择单据后确认审批。',
      selectionReady,
      opinionReady: false,
    };
  } catch (failure) {
    if (failure === timedOut) return error('APPROVAL_TIMEOUT', timeoutMessage);
    if (failure === blockedByDialog) {
      staged = true;
      return error('APPROVAL_DIALOG_OPEN', 'WE-Time 仍有未关闭的审批操作。处理后返回工作台。');
    }
    return error('UNAVAILABLE', 'WE-Time 审批页面已变化，请刷新待审批列表后重试。');
  } finally {
    delete globalThis[lock];
    if (!staged && trusted() && location.hash === route && original !== route) location.hash = original;
  }
}

export {
  approvalPage as readApprovalQueue,
  approvalPage as recheckApprovalResult,
  approvalPage as prepareApprovalBatch,
  approvalPage as submitApprovalBatch,
};
