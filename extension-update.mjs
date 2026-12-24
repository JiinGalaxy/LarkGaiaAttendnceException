const REPOSITORY = "JiinGalaxy/LarkGaiaAttendnceException";
const RELEASES = `https://github.com/${REPOSITORY}/releases`;
const FEED = `https://raw.githubusercontent.com/${REPOSITORY}/main/releases`;
const NATIVE_UPDATE_MANIFEST = `${FEED}/update.xml`;
export const RELEASE_MANIFEST = `${FEED}/version.json`;
export const LOCAL_UPDATE_HOST = 'com.aeoms.local_update';
export const LOCAL_UPDATE_PERMISSION = { permissions: ['nativeMessaging'] };
const localUpdateReceipt = 'aeoms-local-update-receipt';
const REFRESH_PERIOD = 60 * 60 * 1000;
const STATUS_DURATION = 7000;
const STATUS_FADE_DURATION = 300;

const zipUrl = version => `${RELEASES}/download/v${version}/LarkGaiaAttendnceException.zip`;

export async function supportsLocalUpdate(runtime, permissions) {
  const manifest = runtime?.getManifest?.();
  if (!manifest || manifest.update_url || typeof permissions?.request !== 'function') return false;
  try {
    const { os } = await runtime.getPlatformInfo();
    return os === 'win' || os === 'mac';
  } catch {
    return false;
  }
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

async function readPublishedVersion(request) {
  const response = await request(RELEASE_MANIFEST, {
    credentials: "omit",
    redirect: "error",
    cache: "no-cache",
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
  runtime = globalThis.chrome?.runtime, tabs = globalThis.chrome?.tabs, request = globalThis.fetch,
  permissions = globalThis.chrome?.permissions, storage = globalThis.chrome?.storage?.local }) {
  const manifest = runtime?.getManifest?.();
  const installed = manifest?.version;
  if (!button || !status || !versionParts(installed)) return;

  const browserManaged = manifest.update_url === NATIVE_UPDATE_MANIFEST;
  let canRequestNative = false;
  let publishedRelease;
  let browserReady;
  let feedCheck;
  let statusTimer;

  button.textContent = `v${installed}`;
  button.hidden = false;
  // Resolve the platform before the click so the permission prompt keeps the user gesture.
  if (!browserManaged && permissions?.request) {
    button.disabled = true;
    supportsLocalUpdate(runtime, permissions).then(supported => {
      canRequestNative = supported;
      button.disabled = false;
    });
  }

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
    showStatus('请允许 AEOMS 连接本机更新助手…');
    try {
      // Already-granted permissions resolve without another browser prompt.
      if (await permissions.request(LOCAL_UPDATE_PERMISSION)) return true;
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

  async function showCompletedLocalUpdate() {
    try {
      const saved = await storage?.get?.(localUpdateReceipt);
      if (saved?.[localUpdateReceipt] !== installed || !status.hidden) return;
      showStatus(`已更新到 v${installed}。`);
      dismissStatusAfterDelay();
      await storage.remove(localUpdateReceipt);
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
    else if (!receipt) offerManualUpdate('无法连接本机更新助手。请用一体化安装包安装或修复助手。');
    else if (receipt.ok === false && typeof receipt.message === 'string' && receipt.message.trim()) {
      showStatus(receipt.message);
    } else showStatus('更新未完成。请在「连接设置」检查更新助手后重试。');
    return false;
  }

  function checkFeed() {
    feedCheck ??= readPublishedVersion(request).then(published => {
      publishedRelease = availableUpdate(installed, published);
      badge();
      return true;
    }, () => false).finally(() => { feedCheck = undefined; });
    return feedCheck;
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
      if (canRequestNative && !await authorizeLocalUpdate()) return;
      showStatus('正在检查更新…');
      const checked = browserReady || await checkFeed();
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
        const useLocalUpdater = canRequestNative || (!browserManaged && typeof runtime.sendNativeMessage === 'function' &&
          await permissions?.contains?.(LOCAL_UPDATE_PERMISSION));
        if (useLocalUpdater) reloading = await installLocalUpdate(version);
        else {
          await tabs.create({ url: zipUrl(version) });
          showStatus(`已打开 v${version} 的下载。解压后覆盖原目录，再在扩展管理页重新加载。`);
        }
      } else {
        showStatus('当前已是最新版本。');
      }
    } catch {
      showStatus('暂时无法完成更新，请重试。');
    } finally {
      button.disabled = reloading;
      if (!reloading) dismissStatusAfterDelay();
    }
  });

  badge();
  void showCompletedLocalUpdate();
  void checkFeed();
  setInterval(checkFeed, REFRESH_PERIOD);
}
