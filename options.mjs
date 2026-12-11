import { getTenantSettings, saveTenantSettings } from './tenant-settings.mjs';

const form = document.getElementById('tenant-form');
const companyCode = document.getElementById('company-code');
const appId = document.getElementById('app-id');
const message = document.getElementById('message');

form.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const saved = await saveTenantSettings({ companyCode: companyCode.value, appId: appId.value });
    message.textContent = saved
      ? '设置已保存。请打开工作台连接 WE-Time。'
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
