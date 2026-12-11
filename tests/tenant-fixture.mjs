export const tenant = { companyCode: 'example-tenant', appId: 'cli_testapp001' };

export const tenantStorage = {
  local: { get: async key => ({ [key]: tenant }) },
};

export function tenantUrl(hash = '') {
  const url = new URL('https://feishu30.gaiaworkforce.com/');
  url.search = new URLSearchParams({ companyCode: tenant.companyCode, appid: tenant.appId });
  url.hash = hash;
  return url.href;
}
