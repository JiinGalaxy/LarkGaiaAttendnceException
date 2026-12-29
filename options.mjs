import { getTenantSettings, saveTenantSettings } from './tenant-settings.mjs';
import { LOCAL_UPDATE_PERMISSION, checkLocalUpdateBinding, hasLocalUpdatePermission, supportsLocalUpdate } from './extension-update.mjs';

const form = document.getElementById('tenant-form');
const companyCode = document.getElementById('company-code');
const appId = document.getElementById('app-id');
const message = document.getElementById('message');

form.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const saved = await saveTenantSettings({ companyCode: companyCode.value, appId: appId.value });
    message.textContent = saved
      ? '设置已保存。点左上角的「返回工作台」，按提示完成飞书认证。'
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

if (await supportsLocalUpdate(chrome.runtime, chrome.permissions)) {
  let granted = await hasLocalUpdatePermission(chrome.permissions);
  localUpdate.hidden = false;
  async function connect() {
    if (enableLocalUpdate.disabled) return;
    enableLocalUpdate.disabled = true;
    localUpdateStatus.textContent = '正在检查更新助手…';
    try {
      if (!granted) granted = await chrome.permissions.request(LOCAL_UPDATE_PERMISSION);
      if (!granted) {
        localUpdateStatus.textContent = '请允许连接本机更新助手后重试。';
        return;
      }
      const binding = await checkLocalUpdateBinding(chrome.runtime);
      localUpdateStatus.textContent = binding.message;
      enableLocalUpdate.hidden = binding.connected;
      enableLocalUpdate.textContent = '重新检测';
    } catch {
      localUpdateStatus.textContent = '无法申请一键更新权限，请检查浏览器限制。';
    } finally {
      enableLocalUpdate.disabled = false;
    }
  }
  enableLocalUpdate.addEventListener('click', connect);
  if (granted) await connect();
}
