const REPOSITORY = "JiinGalaxy/LarkGaiaAttendnceException";
const RELEASES = `https://github.com/${REPOSITORY}/releases`;
const FEED = `https://raw.githubusercontent.com/${REPOSITORY}/main/releases`;
const NATIVE_UPDATE_MANIFEST = `${FEED}/update.xml`;
export const RELEASE_MANIFEST = `${FEED}/version.json`;
const REFRESH_PERIOD = 60 * 60 * 1000;
const STATUS_DURATION = 7000;
const STATUS_FADE_DURATION = 300;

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
  runtime = globalThis.chrome?.runtime, tabs = globalThis.chrome?.tabs, request = globalThis.fetch }) {
  const manifest = runtime?.getManifest?.();
  const installed = manifest?.version;
  if (!button || !status || !versionParts(installed)) return;

  const browserManaged = manifest.update_url === NATIVE_UPDATE_MANIFEST;
  let publishedRelease;
  let browserReady;
  let feedCheck;
  let statusTimer;

  button.textContent = `v${installed}`;
  button.hidden = false;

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

  function dismissStatusAfterDelay() {
    statusTimer = setTimeout(() => {
      status.dataset.fading = 'true';
      statusTimer = setTimeout(() => { status.hidden = true; }, STATUS_FADE_DURATION);
    }, STATUS_DURATION);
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
    showStatus('正在检查更新…');
    try {
      const checked = browserReady || await checkFeed();
      if (!browserReady && browserManaged && publishedRelease && runtime.requestUpdateCheck) {
        const ready = await requestBrowserUpdate(runtime);
        if (ready?.status === 'update_available') setBrowserReady(ready);
      }
      if (browserReady) {
        reloading = Boolean(await reloadWhenIdle?.(browserReady.version));
        showStatus(reloading ? `正在安装 v${browserReady.version}…` : `v${browserReady.version} 已就绪，请在当前操作完成后再点击升级。`);
      } else if (publishedRelease) {
        await tabs.create({ url: `${RELEASES}/download/v${publishedRelease.version}/LarkGaiaAttendnceException.zip` });
        showStatus(`已打开 v${publishedRelease.version} 的下载。解压后覆盖原目录，再在扩展管理页重新加载。`);
      } else {
        showStatus(checked ? '当前已是最新版本。' : '暂时无法检查更新，请重试。');
      }
    } catch {
      showStatus('暂时无法完成更新，请重试。');
    } finally {
      button.disabled = reloading;
      if (!reloading) dismissStatusAfterDelay();
    }
  });

  badge();
  void checkFeed();
  setInterval(checkFeed, REFRESH_PERIOD);
}
