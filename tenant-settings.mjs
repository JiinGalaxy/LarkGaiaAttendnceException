export const tenantSettingsKey = 'weTimeTenant';

export function normalizeTenantSettings(settings) {
  const companyCode = typeof settings?.companyCode === 'string' ? settings.companyCode.trim() : '';
  const appId = typeof settings?.appId === 'string' ? settings.appId.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(companyCode) || !/^cli_[A-Za-z0-9]{6,64}$/.test(appId)) return null;
  return { companyCode, appId };
}

export async function getTenantSettings() {
  const settings = await chrome.storage.local.get(tenantSettingsKey);
  return normalizeTenantSettings(settings[tenantSettingsKey]);
}

export async function saveTenantSettings(settings) {
  const tenant = normalizeTenantSettings(settings);
  if (!tenant) return false;
  await chrome.storage.local.set({ [tenantSettingsKey]: tenant });
  return true;
}
