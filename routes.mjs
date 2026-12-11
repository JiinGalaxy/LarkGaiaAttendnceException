import { normalizeTenantSettings } from './tenant-settings.mjs';

const origin = 'https://feishu30.gaiaworkforce.com';

export function buildWeTimeLoginUrl(settings) {
  const tenant = normalizeTenantSettings(settings);
  if (!tenant) return null;
  const redirect = new URL('/', origin);
  redirect.search = new URLSearchParams({ companyCode: tenant.companyCode, appid: tenant.appId });
  const login = new URL('https://open.feishu.cn/open-apis/authen/v1/index');
  login.search = new URLSearchParams({
    redirect_uri: redirect.href,
    app_id: tenant.appId,
    state: 'flyBook',
    from: 'workplace_home',
  });
  return login.href;
}

export function isWeTimeUrl(address) {
  try {
    const url = new URL(address);
    return url.origin === origin && url.pathname === '/' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function isTenantWeTimeUrl(address, tenant) {
  if (!tenant || !isWeTimeUrl(address)) return false;
  const { searchParams } = new URL(address);
  const companies = searchParams.getAll('companyCode');
  const apps = searchParams.getAll('appid');
  return companies.length === 1 && companies[0].toLowerCase() === tenant.companyCode.toLowerCase() &&
    (apps.length === 0 || apps.length === 1 && apps[0] === tenant.appId);
}

export function isPunchCorrectionUrl(address) {
  return isWeTimeUrl(address) && /^#\/request-exception(?:\/)?(?:\?|$)/.test(new URL(address).hash);
}
