import { buildWeTimeLoginUrl, isPunchCorrectionUrl, isTenantWeTimeUrl, isWeTimeUrl } from './routes.mjs';
import { getTenantSettings } from './tenant-settings.mjs';
import { attendanceReadRequest } from './attendance-read-transport.mjs';

const originPattern = 'https://feishu30.gaiaworkforce.com/*';

function isSource(tab, tenant, includeDiscarded = false) {
  if (!Number.isSafeInteger(tab?.id) || tab.id <= 0 || (tab.discarded && !includeDiscarded) || !isTenantWeTimeUrl(tab.url, tenant)) return false;
  if (tab.pendingUrl && !isTenantWeTimeUrl(tab.pendingUrl, tenant)) return false;
  const { hash } = new URL(tab.url);
  return hash !== '' && hash !== '#/';
}

async function getSource(id, tenant, includeDiscarded = false) {
  if (!tenant || !Number.isSafeInteger(id) || id <= 0) return null;
  try {
    const tab = await chrome.tabs.get(id);
    return isSource(tab, tenant, includeDiscarded) ? tab : null;
  } catch {
    return null;
  }
}

function sourceRef({ id, windowId }) {
  return { id, windowId };
}

export async function findSource(preferredTabId, { includeDiscarded = false } = {}) {
  const tenant = await getTenantSettings();
  if (!tenant) return null;
  const preferred = await getSource(preferredTabId, tenant, includeDiscarded);
  if (preferred) return sourceRef(preferred);
  if (!await hasSourceAccess()) return null;

  const [dashboard, tabs] = await Promise.all([
    chrome.tabs.getCurrent(),
    chrome.tabs.query({ url: originPattern }),
  ]);
  const sameWindow = tab => Number(tab.windowId === dashboard?.windowId);
  const [selected] = tabs.filter(tab => isSource(tab, tenant, includeDiscarded)).sort((a, b) =>
    sameWindow(b) - sameWindow(a) ||
    Number(Boolean(b.active)) - Number(Boolean(a.active)) ||
    (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0) ||
    a.id - b.id
  );
  return selected ? sourceRef(selected) : null;
}

export function hasSourceAccess() {
  return chrome.permissions.contains({ origins: [originPattern] });
}

export function requestSourceAccess() {
  return chrome.permissions.request({ origins: [originPattern] });
}

export function watchSourceMessages(sourceId, type, onMessage) {
  const runtime = chrome.runtime;
  const messages = runtime?.onMessage;
  if (!messages) return { stop() {} };
  const token = crypto.randomUUID();
  const listener = (message, sender) => {
    if (message?.type !== type || message.token !== token || sender?.id !== runtime.id ||
        sender?.tab?.id !== sourceId || sender?.frameId !== 0) return;
    onMessage(message);
  };
  messages.addListener(listener);
  return { token, stop: () => messages.removeListener(listener) };
}

export async function waitForSourceResult(operation, milliseconds, onTimeout) {
  let timer;
  try {
    const deadline = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        try {
          resolve(onTimeout());
        } catch (error) {
          reject(error);
        }
      }, milliseconds);
    });
    return await Promise.race([operation, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function refreshRoute(tab) {
  return new URL(tab.url).hash.split('?')[0].replace(/\/$/, '');
}

const reloadableRoutes = new Set(['#/dashboard', '#/work', '#/exception', '#/my-forms', '#/approval']);

async function reloadSourceTab(id) {
  const tabUpdates = chrome.tabs.onUpdated;
  let listener;
  const loaded = new Promise(resolve => {
    listener = (tabId, change) => {
      if (tabId === id && change.status === 'complete') resolve();
    };
  });
  tabUpdates.addListener(listener);
  try {
    return await waitForSourceResult(
      Promise.all([chrome.tabs.reload(id), loaded]).then(() => true),
      15000, () => false,
    );
  } finally {
    tabUpdates.removeListener(listener);
  }
}

export async function refreshSleepingSource(source, onRefreshing) {
  const tenant = await getTenantSettings();
  const getTab = async () => {
    const tab = await getSource(source.id, tenant, true);
    return tab?.windowId === source.windowId ? tab : null;
  };
  const unavailable = { error: 'SOURCE_UNAVAILABLE', message: sourceErrorMessages.SOURCE_UNAVAILABLE };
  const current = await getTab();
  if (!current) return unavailable;
  if (!current.frozen && !current.discarded) return null;

  const busy = { error: 'BUSY', message: '另一项 WE-Time 操作正在进行，请稍后刷新。' };
  const loading = { error: 'SOURCE_LOADING', message: 'WE-Time 页面仍在加载，请稍后刷新。' };
  const failed = { error: 'SOURCE_SLEEPING', message: '未能在后台恢复 WE-Time，请打开 WE-Time 确认页面状态。' };
  const locks = navigator.locks;
  if (!locks) return failed;
  const options = { ifAvailable: true };
  return locks.request('we-time-batch-leave', options, async leaveLock => {
    if (!leaveLock) return busy;
    return locks.request('we-time-batch-approval', options, async approvalLock => {
      if (!approvalLock) return busy;
      const tab = await getTab();
      if (!tab || tab.url !== current.url) return unavailable;
      if (tab.pendingUrl || tab.status === 'loading') return loading;
      if (!tab.frozen && !tab.discarded) return null;
      if (!reloadableRoutes.has(refreshRoute(tab))) {
        return { error: 'DRAFT_OPEN', message: 'WE-Time 停在单据或表单页面，请先返回列表再刷新。' };
      }
      onRefreshing?.('正在后台刷新 WE-Time 页面…');
      try {
        if (!await reloadSourceTab(tab.id)) return failed;
      } catch {
        return failed;
      }

      const ready = await getTab();
      if (!ready) return unavailable;
      if (ready.pendingUrl || ready.status !== 'complete') return loading;
      if (ready.frozen || ready.discarded) return failed;
      const route = refreshRoute(ready);
      if (['#/login', '#/sso', '#/oauth'].includes(route)) {
        return { error: 'LOGIN_REQUIRED', message: 'WE-Time 登录已失效，请重新通过飞书连接。' };
      }
      return reloadableRoutes.has(route) ? { reloaded: true } : unavailable;
    });
  });
}

export async function openLogin({ active = true } = {}) {
  const url = buildWeTimeLoginUrl(await getTenantSettings());
  if (!url) throw new SourceSessionError('CONFIGURATION_REQUIRED');
  return chrome.tabs.create({ url, active });
}

export async function showPunchCorrectionDraft(tab) {
  const source = await getSource(tab?.id, await getTenantSettings());
  if (!source || source.windowId !== tab.windowId || !isPunchCorrectionUrl(source.url) ||
      (source.pendingUrl && !isPunchCorrectionUrl(source.pendingUrl))) return false;
  await chrome.tabs.update(source.id, { active: true });
  if (!(await chrome.windows.get(source.windowId)).focused) {
    await chrome.windows.update(source.windowId, { focused: true });
  }
  return true;
}

function isLoginHome(url) {
  return isWeTimeUrl(url) && new URL(url).hash.split('?')[0] === '#/dashboard';
}

export async function checkSourceSession(source) {
  const unavailable = { error: 'UNAVAILABLE', message: '暂时无法核对飞书登录状态，请点「连接 WE-Time」重新认证。' };
  const tab = await getSource(source?.id, await getTenantSettings());
  if (!tab || tab.windowId !== source.windowId) return unavailable;
  if (tab.status === 'loading') return { error: 'SOURCE_LOADING', message: 'WE-Time 页面仍在加载，加载后请重新连接。' };
  const timeout = 4000;
  try {
    return await waitForSourceResult(runInSource(source, attendanceReadRequest,
      [{ op: 'check-session', expiresAt: Date.now() + timeout }],
      { background: true, allowInactiveRead: true, world: 'MAIN' }), timeout, () => unavailable);
  } catch {
    return unavailable;
  }
}

export async function checkWeTimeLogin() {
  const deadline = Date.now() + 10000;
  while (location.origin === 'https://feishu30.gaiaworkforce.com' && location.pathname === '/' &&
         location.hash.split('?')[0] === '#/dashboard') {
    const welcome = document.querySelector('.header .welcome');
    const greeting = welcome?.textContent?.trim() ?? '';
    const account = greeting.replace(/^(?:hi|hello|你好|您好)\s*[,，:：]?\s*/i, '').trim();
    if (welcome?.getClientRects().length && account &&
        document.querySelector('.layout-sticky-header-bd .my-schedule')) return true;
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}

export async function returnAfterLogin(tabId) {
  const tenant = await getTenantSettings();
  const source = await getSource(tabId, tenant);
  if (!isLoginHome(source?.url) || source.frozen || source.status === 'loading') return null;
  const [check] = await waitForSourceResult(chrome.scripting.executeScript({
    target: { tabId }, func: checkWeTimeLogin, args: [],
  }), 11000, () => []);
  if (check?.result !== true) return null;

  const [dashboard, signedIn] = await Promise.all([chrome.tabs.getCurrent(), getSource(tabId, tenant)]);
  if (!dashboard || !isLoginHome(signedIn?.url) || signedIn.windowId !== dashboard.windowId ||
      !(await chrome.windows.get(dashboard.windowId)).focused) return null;
  const [active] = await chrome.tabs.query({ active: true, windowId: dashboard.windowId });
  if (active?.id !== dashboard.id) {
    if (active?.id !== tabId || !isLoginHome(active.url) || !isTenantWeTimeUrl(active.url, tenant)) return null;
    await chrome.tabs.update(dashboard.id, { active: true });
  }
  return sourceRef(signedIn);
}

async function restoreDashboard(dashboard, source, tenant) {
  try {
    const [current, currentSource, window] = await Promise.all([
      chrome.tabs.get(dashboard.id),
      getSource(source.id, tenant),
      chrome.windows.get(source.windowId),
    ]);
    if (!currentSource?.active || currentSource.windowId !== source.windowId || !window.focused) return;
    if (current.windowId !== dashboard.windowId) return;
    if (!current.active) await chrome.tabs.update(dashboard.id, { active: true });
    if (current.windowId !== source.windowId) await chrome.windows.update(current.windowId, { focused: true });
  } catch {
    // Closing or moving a tab can prevent focus restoration.
  }
}

const sourceErrorMessages = {
  CONFIGURATION_REQUIRED: '请先设置 WE-Time 企业连接。',
  SOURCE_UNAVAILABLE: '原 WE-Time 标签页已关闭或切换，请重新连接。',
  WORKBENCH_INACTIVE: '请回到考勤工作台后重试。',
  SOURCE_EXECUTION_FAILED: '浏览器暂时无法在原 WE-Time 标签页执行操作，请刷新后再试。',
};

class SourceSessionError extends Error {
  constructor(code) {
    super(sourceErrorMessages[code]);
    this.code = code;
  }
}

async function getWorkbench() {
  try {
    return await chrome.tabs.getCurrent();
  } catch {
    return null;
  }
}

async function isActiveWorkbench(tab) {
  if (!tab?.active) return false;
  try {
    return (await chrome.windows.get(tab.windowId)).focused === true;
  } catch {
    return false;
  }
}

async function canUseWorkbench(tab, checkVisibility) {
  if (!checkVisibility) return isActiveWorkbench(tab);
  if (!Number.isSafeInteger(tab?.id) || tab.id <= 0 ||
      !Number.isSafeInteger(tab.windowId) || tab.windowId < 0) return false;
  // Edge split view can display this document without marking its tab active or its window focused.
  if (typeof document === 'undefined') return isActiveWorkbench(tab);
  try {
    return document.visibilityState === 'visible' && document.hidden !== true;
  } catch {
    return false;
  }
}

export async function runInSource(tab, func, args = [], {
  background = false,
  allowInactiveRead = false,
  allowVisibleWorkbench = false,
  returnToDashboard = true,
  world,
} = {}) {
  const tenant = await getTenantSettings();
  if (!tenant) throw new SourceSessionError('CONFIGURATION_REQUIRED');
  const [dashboard, source] = await Promise.all([getWorkbench(), getSource(tab?.id, tenant)]);
  if (!source || (tab?.windowId !== undefined && tab.windowId !== source.windowId)) {
    throw new SourceSessionError('SOURCE_UNAVAILABLE');
  }
  const checkVisibility = background && allowVisibleWorkbench === true;
  const inactiveRead = background && allowInactiveRead === true && !checkVisibility;
  if (!dashboard || (!inactiveRead && !await canUseWorkbench(dashboard, checkVisibility))) {
    throw new SourceSessionError('WORKBENCH_INACTIVE');
  }

  const openPunchDraft = {
    error: 'DRAFT_OPEN',
    message: 'WE-Time 已打开打卡异常申请。请先完成或关闭表单，再回到工作台。',
  };
  if (isPunchCorrectionUrl(source.url) || isPunchCorrectionUrl(source.pendingUrl)) return openPunchDraft;

  let result;
  try {
    if (!background) {
      if (!source.active) await chrome.tabs.update(source.id, { active: true });
      if (source.windowId !== dashboard.windowId) await chrome.windows.update(source.windowId, { focused: true });
    }
    const current = await getSource(source.id, tenant);
    if (!current || current.windowId !== source.windowId || (!background && !current.active)) {
      throw new SourceSessionError('SOURCE_UNAVAILABLE');
    }
    if (isPunchCorrectionUrl(current.url) || isPunchCorrectionUrl(current.pendingUrl)) {
      return result = openPunchDraft;
    }
    if (background && current.frozen) {
      return { error: 'SOURCE_SLEEPING', message: '后台 WE-Time 标签页已休眠。请恢复该标签页，再回到工作台刷新核对。' };
    }
    if (background && !inactiveRead) {
      const latestWorkbench = await getWorkbench();
      const sameWorkbench = !checkVisibility ||
        (latestWorkbench?.id === dashboard.id && latestWorkbench.windowId === dashboard.windowId);
      if (!sameWorkbench || !await canUseWorkbench(latestWorkbench, checkVisibility)) {
        throw new SourceSessionError('WORKBENCH_INACTIVE');
      }
    }
    const sourceArgs = world === 'MAIN' ? [...args, tenant.companyCode] : args;
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: source.id }, func, args: sourceArgs, ...(world ? { world } : {}),
    });
    result = execution?.result;
    if (result == null) throw new SourceSessionError('SOURCE_EXECUTION_FAILED');
    return result;
  } catch (error) {
    if (error instanceof SourceSessionError) throw error;
    throw new SourceSessionError('SOURCE_EXECUTION_FAILED');
  } finally {
    if (!background && result?.error !== 'BUSY' && (returnToDashboard || result?.ok !== true)) {
      await restoreDashboard(dashboard, source, tenant);
    }
  }
}
