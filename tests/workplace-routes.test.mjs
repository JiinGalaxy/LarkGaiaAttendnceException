import { tenant, tenantUrl } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWeTimeLoginUrl, isTenantWeTimeUrl, isWeTimeUrl } from '../routes.mjs';
import { buildAttendanceRows } from '../we-time-model.mjs';

test('recognizes only the official WE-Time H5 root document', () => {
  assert.equal(isWeTimeUrl(tenantUrl('#/exception')), true);
  for (const value of [
    '', undefined, 'http://feishu30.gaiaworkforce.com/',
    'https://feishu30.gaiaworkforce.com.example.test/',
    'https://example.test/?site=https://feishu30.gaiaworkforce.com/',
    'https://employee@feishu30.gaiaworkforce.com/',
    'https://feishu30.gaiaworkforce.com:8443/',
    'https://feishu30.gaiaworkforce.com/api/mobileCloud/api/GET',
  ]) {
    assert.equal(isWeTimeUrl(value), false, String(value));
  }
});

test('links to official workplace sign-in without embedding issued credentials', () => {
  const login = new URL(buildWeTimeLoginUrl(tenant));
  assert.equal(login.origin + login.pathname, 'https://open.feishu.cn/open-apis/authen/v1/index');
  assert.equal(login.searchParams.get('app_id'), tenant.appId);
  assert.equal(login.searchParams.get('state'), 'flyBook');
  assert.equal(login.searchParams.get('from'), 'workplace_home');
  assert.equal(login.searchParams.has('code'), false);
  const destination = new URL(login.searchParams.get('redirect_uri'));
  assert.ok(isWeTimeUrl(destination.href));
  assert.equal(destination.searchParams.get('companyCode'), tenant.companyCode);
  assert.equal(destination.searchParams.get('appid'), login.searchParams.get('app_id'));
  assert.equal(destination.searchParams.has('code'), false);
});

test('shows only the overlapping pending leave and retains disjoint same-day exception rows', () => {
  const date = '2026-11-15';
  const time = value => `${date} ${value}`;
  const exceptions = [
    { id: 'e1', date, type: '迟到', expected: '09:00', actual: '09:17' },
    { id: 'e2', date, type: '早退(次)', expected: '18:00', actual: '16:42' },
    { id: 'e3', date, type: '早退旷工(分钟)', expected: '18:00', actual: '17:00' },
  ];
  const forms = [
    { id: 'historical', type: '调休假', status: 'COMPLETED', start: time('10:00'), end: time('11:00') },
    { id: 'pending', type: '调休假', status: 'ACTIVE', start: time('16:30'), end: time('18:00') },
  ];
  const [morning, afternoon] = buildAttendanceRows(exceptions, forms);
  assert.equal(morning.forms.length, 0);
  assert.equal(afternoon.start, time('16:42'));
  assert.deepEqual(afternoon.exceptionIds, ['e2', 'e3']);
  assert.deepEqual(afternoon.forms.map(({ id, status, relation }) => ({ id, status, relation })), [
    { id: 'pending', status: 'ACTIVE', relation: 'covered' },
  ]);
});

test('binds the source to the configured company and validates any app identifier', () => {
  const source = new URL(tenantUrl('#/work'));
  assert.equal(isTenantWeTimeUrl(source.href, tenant), true);
  source.searchParams.set('companyCode', 'different-tenant');
  assert.equal(isTenantWeTimeUrl(source.href, tenant), false);
  source.searchParams.set('companyCode', tenant.companyCode);
  source.searchParams.append('companyCode', 'different-tenant');
  assert.equal(isTenantWeTimeUrl(source.href, tenant), false);
  source.searchParams.set('companyCode', tenant.companyCode);
  source.searchParams.set('appid', 'cli_otherapp001');
  assert.equal(isTenantWeTimeUrl(source.href, tenant), false);
  assert.equal(isTenantWeTimeUrl('https://feishu30.gaiaworkforce.com/#/work', tenant), false);
  assert.equal(buildWeTimeLoginUrl({ companyCode: tenant.companyCode, appId: '' }), null);
});
