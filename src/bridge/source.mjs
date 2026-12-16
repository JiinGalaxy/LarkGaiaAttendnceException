import { weTimeBridge } from './we-time-bridge.mjs';
import { buildWeTimeLoginUrl } from '../../routes.mjs';
import { getTenantSettings } from '../../tenant-settings.mjs';

export const WE_TIME_ORIGIN = 'https://feishu30.gaiaworkforce.com';
export const WE_TIME_PATTERN = WE_TIME_ORIGIN + '/*';

const EXECUTE_TIMEOUT = 8000;
const LOGIN_WAIT = 180_000;
const CLIENT_RETRIES_BEFORE_RELOAD = 4;

export class SourceError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** True when the URL belongs to WE-Time and is not a login route. */
export function isUsableWeTimeUrl(address) {
  try {
    const url = new URL(address);
    return url.origin === WE_TIME_ORIGIN && !url.username && !url.password &&
      !/^#\/(?:login|oauth|sso)(?:[/?#]|$)/i.test(url.hash);
  } catch {
    return false;
  }
}

function withTimeout(promise, ms, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise(resolve => { timer = setTimeout(() => resolve(onTimeout()), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Connection to a signed-in WE-Time tab.
 * `env` is injectable for tests; it defaults to the extension's chrome API.
 */
export function createSource({
  env = globalThis.chrome, tenant: tenantLoader = getTenantSettings, log = () => {},
  timing = { executeTimeout: EXECUTE_TIMEOUT, loginWait: LOGIN_WAIT, poll: 700 },
} = {}) {
  let preferredTabId = null;
  let loginTabId = null;

  async function hasAccess() {
    try {
      return await env.permissions.contains({ origins: [WE_TIME_PATTERN] });
    } catch {
      return false;
    }
  }

  /**
   * Requests host access. Call it first in a click handler, before any other await,
   * so the browser still sees the user gesture.
   */
  function requestAccess() {
    return env.permissions.request({ origins: [WE_TIME_PATTERN] });
  }

  async function candidateTabs() {
    const tabs = await env.tabs.query({ url: WE_TIME_PATTERN });
    return tabs.filter(tab => Number.isSafeInteger(tab.id) && isUsableWeTimeUrl(tab.url))
      .sort((a, b) => Number(b.id === preferredTabId) - Number(a.id === preferredTabId) ||
        Number(b.id === loginTabId) - Number(a.id === loginTabId) ||
        Number(Boolean(a.discarded)) - Number(Boolean(b.discarded)) ||
        Number(b.status === 'complete') - Number(a.status === 'complete') ||
        (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  }

  async function execute(tabId, command, companyCode) {
    const timedOut = { ok: false, error: 'EXECUTE_TIMEOUT', message: 'WE-Time 页面没有响应（可能已休眠或仍在加载）。' };
    try {
      const executions = await withTimeout(env.scripting.executeScript({
        target: { tabId }, world: 'MAIN', func: weTimeBridge, args: [command, companyCode],
      }), timing.executeTimeout, () => [{ result: timedOut }]);
      return executions?.[0]?.result ?? { ok: false, error: 'EXECUTION_FAILED', message: '没有收到 WE-Time 页面的返回。' };
    } catch (error) {
      return { ok: false, error: 'EXECUTION_FAILED', message: '浏览器无法在 WE-Time 页面执行读取：' + (error?.message ?? '未知错误') };
    }
  }

  async function tabState(tabId) {
    try {
      return await env.tabs.get(tabId);
    } catch {
      return null;
    }
  }

  /** Opens the Feishu SSO login for WE-Time in the foreground. */
  async function openLogin() {
    const url = buildWeTimeLoginUrl(await tenantLoader());
    if (!url) throw new SourceError('CONFIGURATION_REQUIRED', '请先在「连接与更新」中填写企业代码和飞书应用 ID。');
    const existing = loginTabId !== null ? await tabState(loginTabId) : null;
    const tab = existing
      ? await env.tabs.update(existing.id, { url, active: true })
      : await env.tabs.create({ url, active: true });
    loginTabId = tab.id;
    preferredTabId = tab.id;
    return tab;
  }

  async function returnToWorkbench() {
    try {
      const current = await env.tabs.getCurrent?.();
      if (current?.id) {
        await env.tabs.update(current.id, { active: true });
        await env.windows?.update?.(current.windowId, { focused: true });
      }
    } catch { /* focus is a convenience */ }
  }

  /**
   * Runs a bridge command in the best WE-Time tab.
   * With `interactive`, a missing or signed-out session opens the Feishu login in front of the user
   * and waits for it; otherwise it fails fast so the UI never hangs.
   * @returns {Promise<{ ok: true, data: any, tabId: number }>}
   */
  async function run(command, { timeout = 20000, interactive = false, onStatus = log } = {}) {
    const tenant = await tenantLoader();
    if (!tenant) throw new SourceError('CONFIGURATION_REQUIRED', '请先在「连接与更新」中填写企业代码和飞书应用 ID。');
    if (!await hasAccess()) throw new SourceError('PERMISSION_REQUIRED', '需要授权访问 feishu30.gaiaworkforce.com，请点「连接 WE-Time」。');

    let deadline = Date.now() + timeout;
    let loginOpened = false;
    let lastFailure = null;
    const clientFailures = new Map();
    const reloaded = new Set();

    async function beginLogin(reason) {
      if (!interactive) {
        throw new SourceError(reason.error ?? 'LOGIN_REQUIRED', reason.message ?? 'WE-Time 未登录。点「连接 WE-Time」通过飞书登录。');
      }
      if (loginOpened) return;
      loginOpened = true;
      deadline = Date.now() + timing.loginWait;
      await openLogin();
      onStatus('已打开飞书登录页，请在该页面完成登录，登录后会自动返回并读取考勤…');
    }

    while (Date.now() < deadline) {
      const tabs = await candidateTabs();
      if (!tabs.length) {
        if (!loginOpened) await beginLogin({ error: 'NO_SOURCE', message: '没有找到已登录的 WE-Time 页面。点「连接 WE-Time」会打开飞书登录。' });
        await sleep(timing.poll);
        continue;
      }
      for (const tab of tabs) {
        if (tab.status !== 'complete' || tab.discarded) {
          if (tab.discarded && !reloaded.has(tab.id)) {
            reloaded.add(tab.id);
            onStatus('WE-Time 标签页已休眠，正在唤醒…');
            try { await env.tabs.reload(tab.id); } catch { /* try the next tab */ }
          }
          lastFailure = { error: 'SOURCE_LOADING', message: 'WE-Time 页面仍在加载。' };
          continue;
        }
        const result = await execute(tab.id, { ...command, expiresAt: Math.min(deadline, Date.now() + 15000) }, tenant.companyCode);
        if (result?.ok) {
          preferredTabId = tab.id;
          if (loginOpened) await returnToWorkbench();
          return { ...result, tabId: tab.id };
        }
        lastFailure = result;
        if (result.error === 'LOGIN_REQUIRED') {
          await beginLogin(result);
          continue;
        }
        if (['TENANT_MISMATCH', 'BAD_REQUEST', 'API_ERROR', 'API_DENIED', 'BAD_RESPONSE'].includes(result.error)) {
          throw new SourceError(result.error, result.message, { tabId: tab.id, facts: result.facts });
        }
        if (['CLIENT_UNAVAILABLE', 'EXECUTE_TIMEOUT', 'EXECUTION_FAILED'].includes(result.error)) {
          const failures = (clientFailures.get(tab.id) ?? 0) + 1;
          clientFailures.set(tab.id, failures);
          if (failures === CLIENT_RETRIES_BEFORE_RELOAD && !reloaded.has(tab.id)) {
            reloaded.add(tab.id);
            onStatus('WE-Time 页面没有就绪，正在刷新该页面…');
            try { await env.tabs.reload(tab.id); } catch { /* ignore */ }
          } else if (failures > CLIENT_RETRIES_BEFORE_RELOAD + 3 && !loginOpened) {
            // The page stays unusable after a reload: usually an expired session that did not redirect.
            await beginLogin(result);
          }
        }
      }
      await sleep(timing.poll);
    }
    if (loginOpened) throw new SourceError('LOGIN_TIMEOUT', '等待飞书登录超时。请在飞书页面完成登录后点「刷新」。');
    throw new SourceError(lastFailure?.error ?? 'TIMEOUT', lastFailure?.message ?? '连接 WE-Time 超时。', { facts: lastFailure?.facts });
  }

  return { hasAccess, requestAccess, openLogin, run, get tabId() { return preferredTabId; } };
}
