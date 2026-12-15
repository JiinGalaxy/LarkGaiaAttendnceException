export const tenantSettingsKey = 'weTimeTenant';
const defaultTenant = { companyCode: 'goodwe', appId: 'cli_a6c86b7482e1900c' };

export function normalizeTenantSettings(settings) {
  const companyCode = typeof settings?.companyCode === 'string' ? settings.companyCode.trim() : '';
  const appId = typeof settings?.appId === 'string' ? settings.appId.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(companyCode) || !/^cli_[A-Za-z0-9]{6,64}$/.test(appId)) return null;
  return { companyCode, appId };
}

// Only a missing key selects the default. Never silently switch a damaged tenant configuration.
export function resolveTenantSettings(value = defaultTenant) {
  return normalizeTenantSettings(value);
}

export async function getTenantSettings() {
  const settings = await chrome.storage.local.get(tenantSettingsKey);
  return resolveTenantSettings(settings[tenantSettingsKey]);
}

export async function saveTenantSettings(settings) {
  const tenant = normalizeTenantSettings(settings);
  if (!tenant) return false;
  await chrome.storage.local.set({ [tenantSettingsKey]: tenant });
  return true;
}
