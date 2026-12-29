import { routeMacUpdate, showMacMigration } from './mac-migration.mjs';

const REPOSITORY = "JiinGalaxy/LarkGaiaAttendnceException";
const RELEASES = `https://github.com/${REPOSITORY}/releases`;
const FEED = `https://raw.githubusercontent.com/${REPOSITORY}/main/releases`;
const NATIVE_UPDATE_MANIFEST = `${FEED}/update.xml`;
export const RELEASE_MANIFEST = `${FEED}/version.json`;
export const LOCAL_UPDATE_HOST = 'com.aeoms.local_update';
export const LOCAL_UPDATE_PERMISSION = { permissions: ['nativeMessaging'] };
export const localUpdateReceipt = 'aeoms-local-update-receipt';
const REFRESH_PERIOD = 60 * 60 * 1000;
const STATUS_DURATION = 7000;
const STATUS_FADE_DURATION = 300;

const zipUrl = version => `${RELEASES}/download/v${version}/LarkGaiaAttendnceException.zip`;

async function localPlatform(runtime, permissions) {
  const manifest = runtime?.getManifest?.();
  if (!manifest || manifest.update_url || typeof permissions?.request !== 'function') return false;
  try {
    const { os } = await runtime.getPlatformInfo();
    return (os === 'win' || os === 'mac') && os;
  } catch {
    return false;
  }
}

export async function supportsLocalUpdate(runtime, permissions) {
  return Boolean(await localPlatform(runtime, permissions));
}

export async function sendLocalUpdateMessage(runtime, message, doc = globalThis.document) {
  if (typeof runtime.sendNativeMessage === 'function') {
    return runtime.sendNativeMessage(LOCAL_UPDATE_HOST, message);
  }
  // Edge can grant nativeMessaging without adding its API to an already loaded page.
  // Use a fresh local document only when the API is missing. Never retry a sent install.
  const frame = doc.createElement('iframe');
  frame.hidden = true;
  frame.src = runtime.getURL('native-update.html');
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Update page timed out')), 5000);
      frame.onload = resolve;
      frame.onerror = () => reject(new Error('Update page unavailable'));
      doc.body.append(frame);
    });
    clearTimeout(timer);
    return await frame.contentWindow.chrome.runtime.sendNativeMessage(LOCAL_UPDATE_HOST, message);
  } finally {
    clearTimeout(timer);
    frame.remove();
  }
}

export async function hasLocalUpdatePermission(permissions) {
  try {
    return await permissions?.contains?.(LOCAL_UPDATE_PERMISSION) === true;
  } catch {
    return false;
  }
}

// The native host validates the caller's extension ID and reads the manifest in
// its registered directory. An in-place update keeps that binding across reloads.
export async function checkLocalUpdateBinding(runtime) {
  const version = runtime.getManifest().version;
  let timer;
  try {
    const result = await Promise.race([
      sendLocalUpdateMessage(runtime, { operation: 'status' }),
      new Promise(resolve => { timer = setTimeout(resolve, 5000); }),
    ]);
    if (result?.ok === true && versionParts(version)) {
      if (result.version === version) return { connected: true, message: `更新助手已连接到 v${version}。` };
      return { connected: false, message: '助手与当前插件版本不一致。请在扩展管理页重新加载 AEOMS，再点击版本号。' };
    }
  } catch { /* Host may be unavailable after moving or removing the installation. */ }
  return { connected: false, message: '无法连接本机更新助手，请点击版本号重试。若安装目录已变更，请在新目录运行「启用一键更新」或用安装包修复。' };
}

function versionParts(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.some(part => part > 65535) || !parts.some(Boolean) ? null : parts;
}

export function availableUpdate(installed, published) {
  const current = versionParts(installed);
  const next = versionParts(published?.version);
  if (!current || !next) return null;
  for (let i = 0; i < 4; i++) {
    const delta = (next[i] ?? 0) - (current[i] ?? 0);
    if (delta < 0) return null;
    if (delta > 0) {
      const version = published.version;
      return { version, url: `${RELEASES}/tag/v${version}` };
    }
  }
  return null;
}

async function readPublishedVersion(request, manual = false) {
  // Only interactive checks bypass the five-minute cache on the public raw feed.
  const url = manual ? RELEASE_MANIFEST + '?check=' + Date.now() : RELEASE_MANIFEST;
  const response = await request(url, {
    credentials: "omit",
    redirect: "error",
    cache: manual ? "no-store" : "no-cache",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error('Version manifest unavailable');
  const published = await response.json();
  if (!versionParts(published?.version)) throw new Error('Invalid published version');
  return published;
}

export async function checkForUpdate(installed, request = fetch) {
  try {
    return availableUpdate(installed, await readPublishedVersion(request));
  } catch {
    return null;
  }
}

async function requestBrowserUpdate(runtime) {
  let timer;
  try {
    return await Promise.race([
      runtime.requestUpdateCheck(),
      new Promise(resolve => { timer = setTimeout(resolve, 15000); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function mountExtensionUpdate({ button, status, reloadWhenIdle,
  idle = () => true, guide = showMacMigration,
  runtime = globalThis.chrome?.runtime, tabs = globalThis.chrome?.tabs, request = globalThis.fetch,
  permissions = globalThis.chrome?.permissions, storage = globalThis.chrome?.storage?.local }) {
  const manifest = runtime?.getManifest?.();
  const installed = manifest?.version;
  if (!button || !status || !versionParts(installed)) return;

  const browserManaged = manifest.update_url === NATIVE_UPDATE_MANIFEST;
  let platform = false;
  let granted = false;
  let publishedRelease;
  let browserReady;
  let feedCheck;
  let statusTimer;

  button.textContent = `v${installed}`;
  button.hidden = false;
  // Resolve the platform before the click so the permission prompt keeps the user gesture.
  button.disabled = Boolean(!browserManaged && permissions?.request);

  function badge() {
    const update = browserReady || publishedRelease;
    button.dataset.updateAvailable = String(Boolean(update));
    button.title = update ? `升级到 v${update.version}` : '检查更新';
    button.setAttribute('aria-label', `当前版本 v${installed}，${button.title}`);
  }

  function showStatus(message) {
    clearTimeout(statusTimer);
    delete status.dataset.fading;
    status.textContent = message;
    status.hidden = false;
  }

  function offerManualUpdate(message) {
    showStatus(message);
    if (!publishedRelease) return;
    const link = status.ownerDocument.createElement('a');
    link.href = zipUrl(publishedRelease.version);
    link.textContent = '手动下载 ZIP';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    status.append(link);
  }

  async function authorizeLocalUpdate() {
    if (granted) return true;
    showStatus('请允许 AEOMS 连接本机更新助手…');
    try {
      granted = await permissions.request(LOCAL_UPDATE_PERMISSION);
      if (granted) return true;
      offerManualUpdate('未授权一键更新。再次点击版本号可重试。');
    } catch {
      offerManualUpdate('无法申请一键更新权限，请检查浏览器限制。');
    }
    return false;
  }

  function dismissStatusAfterDelay() {
    statusTimer = setTimeout(() => {
      status.dataset.fading = 'true';
      statusTimer = setTimeout(() => { status.hidden = true; }, STATUS_FADE_DURATION);
    }, STATUS_DURATION);
  }

  async function checkMacLocation(version, automatic) {
    if (platform !== 'mac' || !runtime.id) return true;
    const release = `${RELEASES}/download/v${version}`;
    let action;
    try {
      action = await routeMacUpdate({ runtime, storage, send: sendLocalUpdateMessage, guide, release, idle, automatic });
    } catch {
      showStatus('无法连接本机更新助手。已迁移请加载新目录，否则请使用 ');
      const link = status.ownerDocument.createElement('a');
      link.href = release + '/AEOMS-Setup.pkg';
      link.textContent = 'Mac 完整安装包';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      status.append(link);
      return false;
    }
    if (action === 'continue') return true;
    if (action === 'busy') showStatus('请在当前操作完成后再点击版本号。');
    else if (action === 'download') showStatus('请按向导完成迁移并加载新目录。');
    else if (!automatic) showStatus('已暂停。下次点击版本号可继续核对位置。');
    return false;
  }

  async function showCompletedLocalUpdate() {
    try {
      const saved = await storage?.get?.(localUpdateReceipt);
      if (saved?.[localUpdateReceipt] !== installed || !status.hidden) return;
      const prefix = `已更新到 v${installed}。`;
      const binding = platform && granted ? await checkLocalUpdateBinding(runtime) : null;
      showStatus(prefix + (binding?.message ?? (platform ? '点击版本号可重新授权一键更新。' : '')));
      dismissStatusAfterDelay();
      await storage.remove(localUpdateReceipt);
      if (platform === 'mac' && binding?.connected) {
        await checkMacLocation(installed, true);
        if (!status.hidden) dismissStatusAfterDelay();
      }
    } catch { /* An unavailable receipt does not affect updates. */ }
  }

  async function installLocalUpdate(version) {
    let attempted = false;
    let receipt;
    const reloaded = await reloadWhenIdle?.(version, async () => {
      attempted = true;
      showStatus(`正在下载并验证 v${version}…`);
      try {
        receipt = await sendLocalUpdateMessage(runtime, {
          operation: 'install', currentVersion: installed, version,
        });
      } catch {
        return false;
      }
      if (receipt?.ok !== true || receipt.version !== version) return false;
      try {
        await storage?.set?.({ [localUpdateReceipt]: version });
      } catch { /* Reload the installed files even if the completion tip cannot be saved. */ }
      showStatus(`v${version} 文件已替换，正在重新加载…`);
      return true;
    });
    if (reloaded) return true;
    if (!attempted) showStatus(`请在当前操作完成后再点击升级到 v${version}。`);
    else if (!receipt) offerManualUpdate('无法连接本机更新助手。ZIP 用户请先在 AEOMS 文件夹运行「启用一键更新」，或用安装包修复。');
    else if (receipt.ok === false && typeof receipt.message === 'string' && receipt.message.trim()) {
      showStatus(receipt.message);
    } else showStatus('更新未完成。请重新点击版本号检查更新助手。');
    return false;
  }

  function checkFeed(manual = false) {
    if (feedCheck && !manual) return feedCheck;
    // A click supersedes a pending background read, including its cleanup.
    const current = readPublishedVersion(request, manual).then(published => {
      if (feedCheck !== current) return false;
      publishedRelease = availableUpdate(installed, published);
      badge();
      return true;
    }, () => false).finally(() => {
      if (feedCheck === current) feedCheck = undefined;
    });
    feedCheck = current;
    return current;
  }

  function setBrowserReady(details) {
    const newer = availableUpdate(browserReady?.version || installed, details);
    if (newer) {
      browserReady = newer;
      badge();
    }
  }

  if (browserManaged) runtime.onUpdateAvailable?.addListener(setBrowserReady);

  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    let reloading = false;
    try {
      if (platform && !await authorizeLocalUpdate()) return;
      showStatus('正在检查更新…');
      const checked = browserReady || await checkFeed(true);
      if (!await checkMacLocation(checked && publishedRelease ? publishedRelease.version : installed, false)) return;
      if (!checked && !browserReady) {
        showStatus('暂时无法检查更新，请重试。');
        return;
      }
      if (!browserReady && browserManaged && publishedRelease && runtime.requestUpdateCheck) {
        const ready = await requestBrowserUpdate(runtime);
        if (ready?.status === 'update_available') setBrowserReady(ready);
      }
      if (browserReady) {
        reloading = Boolean(await reloadWhenIdle?.(browserReady.version));
        showStatus(reloading ? `正在安装 v${browserReady.version}…` : `v${browserReady.version} 已就绪，请在当前操作完成后再点击升级。`);
      } else if (publishedRelease) {
        const { version } = publishedRelease;
        const useLocalUpdater = platform || (!browserManaged && typeof runtime.sendNativeMessage === 'function' &&
          await permissions?.contains?.(LOCAL_UPDATE_PERMISSION));
        if (useLocalUpdater) reloading = await installLocalUpdate(version);
        else {
          await tabs.create({ url: zipUrl(version) });
          showStatus(`已打开 v${version} 的下载。只将 AEOMS/Extension 内的文件复制到原插件目录，再重新加载。`);
        }
      } else {
        showStatus('当前已是最新版本。' + (platform ? (await checkLocalUpdateBinding(runtime)).message : ''));
      }
    } catch {
      showStatus('暂时无法完成更新，请重试。');
    } finally {
      button.disabled = reloading;
      if (!reloading) dismissStatusAfterDelay();
    }
  });

  badge();
  if (button.disabled) {
    void localPlatform(runtime, permissions).then(async os => {
      platform = os;
      if (platform) {
        granted = await hasLocalUpdatePermission(permissions);
        permissions.onRemoved?.addListener(change => {
          if (change.permissions?.includes('nativeMessaging')) granted = false;
        });
        permissions.onAdded?.addListener(change => {
          if (change.permissions?.includes('nativeMessaging')) granted = true;
        });
      }
      await showCompletedLocalUpdate();
      button.disabled = false;
    });
  } else void showCompletedLocalUpdate();
  void checkFeed();
  setInterval(checkFeed, REFRESH_PERIOD);
}
