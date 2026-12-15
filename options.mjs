import { getTenantSettings, saveTenantSettings } from './tenant-settings.mjs';
import { LOCAL_UPDATE_HOST, LOCAL_UPDATE_PERMISSION } from './extension-update.mjs';

const form = document.getElementById('tenant-form');
const companyCode = document.getElementById('company-code');
const appId = document.getElementById('app-id');
const message = document.getElementById('message');

form.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const saved = await saveTenantSettings({ companyCode: companyCode.value, appId: appId.value });
    message.textContent = saved
      ? '设置已保存。点击左上角的「返回工作台」连接 WE-Time。'
      : '请输入有效的企业代码和以 cli_ 开头的飞书应用 ID。';
  } catch {
    message.textContent = '暂时无法保存设置，请重试。';
  }
});

try {
  const settings = await getTenantSettings();
  if (settings) {
    companyCode.value = settings.companyCode;
    appId.value = settings.appId;
  }
} catch {
  message.textContent = '暂时无法读取设置，请刷新页面。';
}

const localUpdate = document.getElementById('local-update');
const enableLocalUpdate = document.getElementById('enable-local-update');
const localUpdateStatus = document.getElementById('local-update-status');
const manifest = chrome.runtime?.getManifest?.();

if (manifest && !manifest.update_url && chrome.permissions?.request) {
  const platform = await chrome.runtime.getPlatformInfo?.().catch(() => null);
  if (['mac', 'win'].includes(platform?.os)) {
    localUpdate.hidden = false;
    enableLocalUpdate.addEventListener('click', async () => {
      if (enableLocalUpdate.disabled) return;
      enableLocalUpdate.disabled = true;
      localUpdateStatus.textContent = '正在检查更新助手…';
      try {
        if (!await chrome.permissions.request(LOCAL_UPDATE_PERMISSION)) {
          localUpdateStatus.textContent = '请允许连接本机更新助手后重试。';
          return;
        }
        const result = await chrome.runtime.sendNativeMessage(LOCAL_UPDATE_HOST, { operation: 'status' });
        if (result?.ok !== true) {
          localUpdateStatus.textContent = '请按安装步骤绑定当前扩展目录，再点击启用。';
        } else if (result.version !== manifest.version) {
          localUpdateStatus.textContent = '助手识别的版本与当前插件不同。请核对扩展目录，重新加载后重试。';
        } else {
          localUpdateStatus.textContent = `更新助手已连接到 v${result.version}。有新版时，点击工作台版本号即可安装。`;
        }
      } catch {
        localUpdateStatus.textContent = '暂时无法连接更新助手。请确认已安装并绑定后重试。';
      } finally {
        enableLocalUpdate.disabled = false;
      }
    });
  }
}
