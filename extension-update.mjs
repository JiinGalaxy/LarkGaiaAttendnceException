const REPOSITORY = "JiinGalaxy/LarkGaiaAttendnceException";
export const RELEASE_MANIFEST = `https://raw.githubusercontent.com/${REPOSITORY}/main/releases/version.json`;
const REFRESH_PERIOD = 60 * 60 * 1000;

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
      return { version, url: `https://github.com/${REPOSITORY}/releases/tag/v${version}` };
    }
  }
  return null;
}

export async function checkForUpdate(installed, request = fetch) {
  try {
    const response = await request(RELEASE_MANIFEST, {
      credentials: "omit",
      redirect: "error",
      cache: "no-cache",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(6000),
    });
    return response.ok ? availableUpdate(installed, await response.json()) : null;
  } catch {
    return null;
  }
}

const updateLink = globalThis.document?.getElementById("extension-update");
const installed = globalThis.chrome?.runtime?.getManifest?.().version;
if (updateLink && installed) {
  async function showUpdate() {
    const release = await checkForUpdate(installed);
    if (!release) return;
    updateLink.href = release.url;
    updateLink.textContent = `新版 ${release.version}`;
    updateLink.title = "查看 GitHub 发布；解压版需要手动升级";
    updateLink.hidden = false;
  }
  void showUpdate();
  setInterval(showUpdate, REFRESH_PERIOD);
}
