// A path change gives an unpacked extension a different ID. Keep the
// compatibility decision local to this browser profile and this ID.
const confirmedLocation = 'aeoms-mac-applications-id';

export async function macLocation(runtime, storage, send) {
  const result = await send(runtime, { operation: 'macLocation' });
  if (result?.ok && ['applications', 'bundle', 'legacy'].includes(result.location)) return result.location;
  // Helpers through 0.5.20 validate the calling ID but know only status/install.
  // A version alone cannot distinguish an in-place update from a new install.
  if (result?.code !== 'INVALID_REQUEST') throw new Error('Cannot verify local binding');
  const saved = await storage?.get?.(confirmedLocation);
  return saved?.[confirmedLocation] === runtime.id ? 'applications' : 'unknown';
}

export async function routeMacUpdate({ runtime, storage, send, guide, release, idle, automatic }) {
  let location;
  try {
    location = await macLocation(runtime, storage, send);
  } catch {
    if (automatic) return 'later';
    throw new Error('Local update helper unavailable');
  }
  if (location === 'applications' || location === 'bundle') return 'continue';
  if (!idle()) return 'busy';
  const action = await guide({ location, release });
  if (location === 'unknown' && action === 'current') {
    await storage?.set?.({ [confirmedLocation]: runtime.id });
    return 'continue';
  }
  return action === 'download' ? 'download' : 'later';
}

export function showMacMigration({ location, release }, doc = document, browser = chrome) {
  const dialog = doc.getElementById('mac-migration');
  if (dialog.open) return 'later';
  const field = name => doc.getElementById('migration-' + name);
  const known = location === 'legacy';
  const start = field('start');
  const result = field('result');
  const current = field('current');
  const edge = /Edg\//.test(navigator.userAgent);
  const details = (edge ? 'edge' : 'chrome') + '://extensions/?id=' + browser.runtime.id;
  const tool = release + '/AEOMS-Migrate.pkg';
  const setup = release + '/AEOMS-Setup.pkg';
  field('title').textContent = known ? '迁移到个人「应用程序」' : '首次更新，核对 Mac 加载位置';
  field('reason').textContent = known
    ? 'AEOMS 仍从旧目录加载。迁移到下方目录后，清理「下载」也能正常使用。'
    : '旧助手无法识别加载位置。点「查看加载位置」核对路径，~ 代表个人文件夹。路径相同可直接继续更新，其他位置请迁移。';
  field('details').onclick = async () => {
    try { await browser.tabs.create({ url: details }); }
    catch {
      result.hidden = false;
      result.textContent = '请从浏览器的扩展管理页打开 AEOMS「详细信息」，查看加载位置。';
    }
  };
  current.hidden = known;
  field('setup').href = setup;
  field('setup').target = '_blank';
  field('setup').rel = 'noopener noreferrer';
  field('cancel').textContent = '稍后处理';
  result.hidden = true;
  start.disabled = false;
  start.textContent = '下载迁移工具';
  let downloaded = false;
  start.onclick = async () => {
    start.disabled = true;
    try {
      await browser.tabs.create({ url: tool });
      downloaded = true;
      result.textContent = '已请求下载。请双击 AEOMS-Migrate.pkg 完成迁移，再加载新目录。';
      field('cancel').textContent = '关闭';
      start.textContent = '重新下载';
      current.hidden = true;
    } catch {
      result.textContent = '未能打开下载，请检查网络或浏览器的下载限制后重试。';
    } finally {
      result.hidden = false;
      start.disabled = false;
    }
  };
  dialog.returnValue = '';
  dialog.showModal();
  if (known) void start.onclick();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(downloaded ? 'download' : dialog.returnValue), { once: true });
  });
}
