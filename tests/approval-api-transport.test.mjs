import { tenant } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { approvalApiRequest } from '../approval-api-transport.mjs';

const pendingRoute = '/v5.2/Approve/GetDirectorToBeSingnedFormsHeadInfo';
const signRoute = '/v1/Approve/SignOffEmployeeFormRequest';
const request = (route, params, expiresAt = 2000) => ({ method: 'POST', route, params, expiresAt });
const leaveParams = {
  formType: 'PROCESSLEAVEFORM', page: 1, size: 10, latestDateTime: '', SearchCriteria: '',
};
const signParams = {
  SignFormInfosByNewWorkFlow: [{
    WorkItemId: 'work-a', SignType: 'A', Comment: '同意', OTType: false,
    OTParams: null, ProcessHisApproversId: null,
  }],
  SignFormInfosByOldWorkFlow: null,
};

function fixture({ response, failure, host = 'https://feishu30.gaiaworkforce.com', configured = true,
  timeAfterBootstrap = 1000 } = {}) {
  const calls = [];
  const ajax = {
    preprocess: configured ? function (method) { return '/api/mobileCloud/api/' + method; } : function () {},
    get(route, params) { return dispatch('GET', route, params); },
    post(route, params) { return dispatch('POST', route, params); },
  };
  function dispatch(method, route, params) {
    calls.push({ method, route, params: structuredClone(params) });
    return failure ? Promise.reject(failure) : Promise.resolve(response);
  }
  const cache = {
    './src/app.jsx': { exports: {} },
    './node_modules/@gaiaworks/walle/src/js/ajax.js': { exports: { default: ajax } },
    './src/global.js': { exports: { default: {
      companyCode: tenant.companyCode,
      get sessionId() { throw new Error('must not read login credentials'); },
      cloudConfig: {
        verEight: { workflowForm: [{ FormType: 'PROCESSLEAVEFORM', IsUseNewWorkflow: true, secret: 'private' }] },
        verSeven: { isUsedAccrual: true, isUseNewCalculate: false },
        originConfig: { isEnableTimeWhenHalfDayLeave: { configEnable: true } },
      },
      formConfigParams: { istickGpsExamine: 'Y', istickWeChatLook: 'Y', ConFormApproveOp: '1' },
    } } },
    './node_modules/@gaiaworks/walle/src/js/i18n.js': { exports: { default: {
      t: key => (key === 'form.leaveApplyForm' ? 'Leave request Form' : key),
    } } },
    './src/assets/utils.js': { exports: { default: {
      getLeaveName: leaveId => (leaveId === 'A02' ? '调休假' : undefined),
    } } },
  };
  const originalModules = Object.keys(cache);
  const registry = {};
  function loadModule(id) {
    if (cache[id]) return cache[id].exports;
    const mod = { exports: {} };
    cache[id] = mod;
    registry[id](mod, mod.exports, loadModule);
    return mod.exports;
  }
  loadModule.c = cache;
  loadModule.m = registry;
  loadModule.s = './src/app.jsx';
  const queue = [];
  let currentTime = 1000;
  queue.push = entry => {
    Array.prototype.push.call(queue, entry);
    Object.assign(registry, entry[1]);
    for (const [id] of entry[2]) loadModule(loadModule.s = id);
    currentTime = timeAfterBootstrap;
  };
  const context = vm.createContext({
    window: { webpackJsonp: queue },
    location: { origin: host, pathname: '/', hash: '#/dashboard' },
    crypto: { randomUUID: () => 'transport-fixture' },
    Date: class extends Date { static now() { return currentTime; } },
  });
  const mainWorldRequest = vm.runInContext(`(${approvalApiRequest.toString()})`, context);
  const callWire = async input => JSON.parse(JSON.stringify(await mainWorldRequest(input, tenant.companyCode)));
  return {
    calls, queue, cache, registry, originalModules, loadModule,
    call: input => callWire(JSON.stringify(input)), callWire,
  };
}

test('uses the configured native client and removes the temporary Webpack entry', async () => {
  const site = fixture({ response: null });
  assert.deepEqual(await site.call(request(signRoute, signParams)), { ok: true });
  assert.deepEqual(site.calls, [{ method: 'POST', route: signRoute, params: signParams }]);
  assert.equal(site.queue.length, 0);
  assert.deepEqual(Object.keys(site.cache), site.originalModules);
  assert.deepEqual(Object.keys(site.registry), []);
  assert.equal(site.loadModule.s, './src/app.jsx');
});

test('parses the serialized approval command and preserves required null fields', async () => {
  const site = fixture();
  const wire = JSON.stringify(request(signRoute, signParams));
  assert.deepEqual(await site.callWire(wire), { ok: true });
  assert.deepEqual(site.calls, [{ method: 'POST', route: signRoute, params: signParams }]);
});

test('rejects a malformed serialized command before calling the official client', async () => {
  const site = fixture();
  for (const input of ['{invalid', 'null', '[]', request(signRoute, signParams)]) {
    assert.deepEqual(await site.callWire(input), { ok: false, error: 'INVALID_REQUEST', submissionAttempted: false });
  }
  assert.deepEqual(site.calls, []);
});

test('reads only the configuration needed by the approval workflow without accessing credentials', async () => {
  const site = fixture();
  const settings = await site.call({ operation: 'settings', expiresAt: 2000 });
  assert.deepEqual(settings, { ok: true, data: {
    workflows: [{ FormType: 'PROCESSLEAVEFORM', IsUseNewWorkflow: true }],
    isNewWorkflow: true, isUsedAccrual: true, isUseNewCalculate: false, istickGpsExamine: 'Y',
    showWeChatChangedForm: true, approveOpinionMode: '1', leaveTitle: 'Leave request Form',
    isEnableTimeWhenHalfDayLeave: true,
  } });
  assert.equal(site.calls.length, 0);
});

test('ordinary leave list projects only fields needed to correlate a visible approval', async () => {
  const site = fixture({ response: { count: '1', detail: [{
    formType: 'PROCESSLEAVEFORM', ApproveState: 'ACTIVE',
    formDetail: {
      WorkItemId: 'work-a', ProcessId: 'process-a', ApplyDTM: '2026-12-01 11:30:00',
      employeeId: 'fixture', Reason: '其他', ReasonDetail: '个人事务', Authentication: 'private',
      List: [{ EmpName: '测试', Detail: [{ LeaveId: 'A02', private: 'private' }] }],
    },
  }] } });
  const result = await site.call(request(pendingRoute, leaveParams));
  assert.deepEqual(result, { ok: true, data: { count: 1, detail: [{
    formType: 'PROCESSLEAVEFORM', ApproveState: 'ACTIVE', WorkItemId: 'work-a', ProcessId: 'process-a',
    ApplyDTM: '2026-12-01 11:30:00', employeeId: 'fixture', Reason: '其他', ReasonDetail: '个人事务',
    List: [{ EmpName: '测试', Detail: [{ LeaveId: 'A02' }] }], DisplayLeaveName: '调休假',
  }] } });
});

test('accepts zero official pending records when the gateway omits the empty detail array', async () => {
  for (const response of [{ count: 0 }, { count: '0', detail: null }]) {
    const site = fixture({ response });
    assert.deepEqual(await site.call(request(pendingRoute, leaveParams)), { ok: true, data: { count: 0, detail: [] } });
  }
});

test('does not dispatch an expired request or an unrecognized route', async () => {
  const site = fixture();
  assert.deepEqual(await site.call(request(signRoute, signParams, 1000)),
    { ok: false, error: 'EXPIRED', submissionAttempted: false });
  assert.deepEqual(await site.call(request('/Other', signParams)),
    { ok: false, error: 'INVALID_REQUEST', submissionAttempted: false });
  assert.equal(site.calls.length, 0);
});

test('dispatches one homogeneous rejection and refuses blank opinions or mixed decisions', async () => {
  const site = fixture();
  const rejectedRow = { ...signParams.SignFormInfosByNewWorkFlow[0], SignType: 'R', Comment: '不同意' };
  const rejection = { ...signParams, SignFormInfosByNewWorkFlow: [rejectedRow, { ...rejectedRow, WorkItemId: 'work-b' }] };
  assert.deepEqual(await site.call(request(signRoute, rejection)), { ok: true });
  for (const rows of [[{ ...rejectedRow, Comment: ' ' }],
    [rejectedRow, { ...rejectedRow, WorkItemId: 'work-b', SignType: 'A' }]]) {
    assert.deepEqual(await site.call(request(signRoute, { ...signParams, SignFormInfosByNewWorkFlow: rows })),
      { ok: false, error: 'INVALID_REQUEST', submissionAttempted: false });
  }
  assert.deepEqual(site.calls, [{ method: 'POST', route: signRoute, params: rejection }]);
});

test('rechecks the deadline after acquiring the official client and before sending the approval', async () => {
  const site = fixture({ timeAfterBootstrap: 2000 });
  assert.deepEqual(await site.call(request(signRoute, signParams)),
    { ok: false, error: 'EXPIRED', submissionAttempted: false });
  assert.equal(site.calls.length, 0);
});

test('allows one old workflow item with the official empty default opinion', async () => {
  const site = fixture();
  const oldWorkflowParams = {
    SignFormInfosByNewWorkFlow: null,
    SignFormInfosByOldWorkFlow: [{ ...signParams.SignFormInfosByNewWorkFlow[0], Comment: '' }],
  };
  assert.deepEqual(await site.call(request(signRoute, oldWorkflowParams)), { ok: true });
  assert.equal(site.calls.length, 1);
});

test('forwards opaque WE-Time work item IDs unchanged in either workflow', async () => {
  for (const group of ['SignFormInfosByNewWorkFlow', 'SignFormInfosByOldWorkFlow']) {
    const site = fixture();
    const params = {
      SignFormInfosByNewWorkFlow: null,
      SignFormInfosByOldWorkFlow: null,
      [group]: [{ ...signParams.SignFormInfosByNewWorkFlow[0], WorkItemId: 'item[part]=#2' }],
    };
    assert.deepEqual(await site.call(request(signRoute, params)), { ok: true });
    assert.deepEqual(site.calls, [{ method: 'POST', route: signRoute, params }]);
  }
});

test('rejects empty IDs, split identifiers and control characters before the sign call', async () => {
  const site = fixture();
  for (const WorkItemId of ['', 'abc def', 'abc,def', 'abc\n', 'abc\u0085']) {
    const params = { ...signParams, SignFormInfosByNewWorkFlow: [{
      ...signParams.SignFormInfosByNewWorkFlow[0], WorkItemId,
    }] };
    assert.deepEqual(await site.call(request(signRoute, params)),
      { ok: false, error: 'INVALID_REQUEST', submissionAttempted: false });
  }
  assert.equal(site.calls.length, 0);
});

test('rejects read parameters outside the leave query contract', async () => {
  const site = fixture();
  const scenarios = [
    { ...leaveParams, formType: 'Others' },
    { ...leaveParams, formUseWorkflowInfos: [{ FormType: 'PROCESSLEAVEFORM', extra: 'private' }] },
    { ...leaveParams, SearchCriteria: { invalid: true } },
  ];
  for (const params of scenarios) {
    assert.deepEqual(await site.call(request(pendingRoute, params)),
      { ok: false, error: 'INVALID_REQUEST', submissionAttempted: false });
  }
  assert.equal(site.calls.length, 0);
});

test('fails closed on another site or if the official client is not configured', async () => {
  for (const site of [fixture({ host: 'https://example.test' }), fixture({ configured: false })]) {
    assert.deepEqual(await site.call(request(signRoute, signParams)),
      { ok: false, error: 'CLIENT_UNAVAILABLE', submissionAttempted: false });
    assert.equal(site.calls.length, 0);
  }
});

test('does not return vendor error payloads or retry after a rejected write', async () => {
  const site = fixture({ failure: { res: { result: false, errorCode: 'hrone_40003', errorMsg: 'private' } } });
  assert.deepEqual(await site.call(request(signRoute, signParams)),
    { ok: false, error: 'SESSION_EXPIRED', submissionAttempted: true, officialCode: 'hrone_40003' });
  assert.equal(site.calls.length, 1);
});
