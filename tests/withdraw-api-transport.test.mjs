import { tenant } from './tenant-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { withdrawLeaveApi } from '../withdraw-api-transport.mjs';

const origin = 'https://feishu30.gaiaworkforce.com';
const detailRoute = '/v5.2/History/GetMyFormDetailInfo';
const cancelRoute = '/History/CancelMyFormRequest';
const formType = 'PROCESSLEAVEFORM';
const personId = 'actor-me';
const form = {
  processId: 'process-leave-1', workItemId: 'work-leave-1', type: '调休假 Transfer Leave', status: 'ACTIVE',
  start: '2026-12-07 09:00', end: '2026-12-07 09:30',
};
const command = { operation: 'withdraw', form, submit: true, expiresAt: 2_000 };
const flags = { isUsedAccrual: true, isUseNewCalculate: false };

function fixture({ host = origin, hash = '#/dashboard', state = {}, configured = true,
  isNewWorkflow = false, detail = {}, onDetail, rejectsRead, rejectsWrite, canonicalName } = {}) {
  const calls = [];
  let now = 1_000;
  const location = { origin: host, pathname: '/', hash };
  const config = {
    companyCode: tenant.companyCode, userInfo: { PersonID: personId }, personId,
    get sessionId() { throw new Error('must not read session credentials'); },
    cloudConfig: { verEight: { workflowForm: [{ FormType: formType, IsUseNewWorkflow: isNewWorkflow }] }, verSeven: flags },
    formConfigParams: { IsAllowRevoke: 'N', IsAllowAgentedRevoke: 'Y', ...state },
  };
  const displayed = {
    LeaveName: form.type,
    StartDate: '2026-12-07', StartTime: '09:00:00', EndDate: '2026-12-07', EndTime: '09:30:00',
  };
  const response = {
    formType, formDetail: {
      ProcessId: form.processId, WorkItemId: form.workItemId, ApproveState: 'ACTIVE', CreatePersonId: personId,
      EmpPersonId: personId, ...displayed,
      ...(isNewWorkflow ? { List: [{ Detail: [{ ...displayed, LeaveId: 'a02-id', ApproveState: 'ACTIVE' }] }] } : {}),
      ...detail,
    },
  };
  const ajax = {
    preprocess: configured ? function () { return '/api/mobileCloud/api/'; } : function () {},
    post(route, params, options) {
      calls.push({ route, params: structuredClone(params), options });
      if (route === detailRoute) {
        onDetail?.({ expire() { now = 2_000; }, config, location, ajax });
        return rejectsRead ? Promise.reject(rejectsRead) : Promise.resolve(response);
      }
      assert.equal(route, cancelRoute);
      return rejectsWrite ? Promise.reject(rejectsWrite) : Promise.resolve(undefined);
    },
  };
  const cache = {
    './src/app.jsx': { exports: {} },
    './node_modules/@gaiaworks/walle/src/js/ajax.js': { exports: { default: ajax } },
    './src/global.js': { exports: { default: config } },
    './src/assets/utils.js': { exports: { default: { getLeaveName: () => canonicalName } } },
  };
  const initialCache = Object.keys(cache);
  const registry = {};
  function load(id) {
    const module = { exports: {} };
    cache[id] = module;
    registry[id](module, module.exports, load);
  }
  Object.assign(load, { c: cache, m: registry, s: './src/app.jsx' });
  const queue = [];
  queue.push = entry => {
    Array.prototype.push.call(queue, entry);
    Object.assign(registry, entry[1]);
    for (const [id] of entry[2]) load(load.s = id);
  };
  const request = vm.runInNewContext(`(${withdrawLeaveApi.toString()})`, {
    window: { webpackJsonp: queue }, location,
    crypto: { randomUUID: () => 'fixture' },
    Date: class extends Date { static now() { return now; } },
  });
  return {
    call: async (input = command) => JSON.parse(JSON.stringify(await request(input, tenant.companyCode))),
    calls, mutations: () => calls.filter(item => item.route === cancelRoute), queue, cache, initialCache, registry, load,
  };
}

test('reads and then withdraws the exact active own leave by the verified process id', async () => {
  const site = fixture();
  assert.deepEqual(await site.call(), { ok: true, submitted: true, submissionAttempted: true });
  assert.deepEqual(site.calls.map(({ route, params }) => [route, params]), [
    [detailRoute, {
      RequestSource: 0, isNewCancelForm: true, IsUseNewWorkflow: false, isOpenGetClassName: true, IsSplitOTAccrual: true,
      IsInvokeWorkflow: false, formType, processId: form.processId, workItemId: form.workItemId, ...flags,
    }],
    [cancelRoute, { FormType: formType, PriId: form.processId, IsExceptionForm: false, IsUseNewWorkflow: false }],
  ]);
  assert.deepEqual(site.queue.slice(), []);
  assert.deepEqual(Object.keys(site.cache), site.initialCache);
  assert.deepEqual(Object.keys(site.registry), []);
  assert.equal(site.load.s, './src/app.jsx');
});

test('checks a verified single nested new workflow record without sending a withdrawal during preview', async () => {
  const site = fixture({ isNewWorkflow: true, canonicalName: form.type, detail: {
    LeaveName: 'container-label', List: [{ Detail: [{ LeaveId: 'a02-id', LeaveName: 'official-label', ApproveState: 'ACTIVE',
      StartDate: '2026-12-07', StartTime: '09:00', EndDate: '2026-12-07', EndTime: '09:30' }] }],
  } });
  const result = await site.call({ ...command, submit: false });
  assert.deepEqual(result, { ok: true, prepared: true, submissionAttempted: false });
  assert.equal(site.calls.length, 1);
  assert.equal(site.calls[0].params.IsUseNewWorkflow, true);
  assert.equal(site.calls[0].params.IsInvokeWorkflow, true);
  assert.deepEqual(site.mutations(), []);
});

test('refuses approved and canceled commands before loading personal detail', async () => {
  for (const status of ['COMPLETED', 'CANCEL']) {
    const site = fixture();
    const result = await site.call({ ...command, form: { ...form, status } });
    assert.equal(result.error, 'VALIDATION');
    assert.equal(result.submissionAttempted, false);
    assert.equal(result.useOfficialPage, undefined);
    assert.deepEqual(site.calls, []);
  }
});

test('stops if returned ownership, active status, identifiers, leave name or interval differs', async () => {
  for (const detail of [{ EmpPersonId: 'other-user' }, { CreatePersonId: 'other-user' }, { ApproveState: 'COMPLETED' },
    { ProcessId: 'different-process' }, { WorkItemId: 'different-work' }, { LeaveName: '法定年假' }, { EndTime: '10:00' }]) {
    const site = fixture({ detail });
    const result = await site.call();
    assert.equal(result.error, 'VALIDATION');
    assert.equal(result.submissionAttempted, false);
    assert.equal(result.useOfficialPage, undefined);
    assert.deepEqual(site.mutations(), []);
  }
});

test('honors official revoke flags and declines grouped workflow forms', async () => {
  const denied = fixture({ state: { IsAllowRevoke: 'Y' } });
  assert.equal((await denied.call()).error, 'VALIDATION');
  assert.deepEqual(denied.calls, []);

  const grouped = fixture({ isNewWorkflow: true, detail: { List: [{ Detail: [{}, {}] }] } });
  const groupedResult = await grouped.call();
  assert.equal(groupedResult.error, 'VALIDATION');
  assert.equal(groupedResult.useOfficialPage, undefined);
  assert.deepEqual(grouped.mutations(), []);
});

test('never redirects a formal withdrawal when the active page, account, flags or deadline changed during the read', async () => {
  for (const change of [state => { state.config.userInfo.PersonID = 'another-actor'; }, state => state.expire(),
    state => { state.config.personId = ''; },
    state => { state.location.hash = '#/form-detail'; }, state => { state.config.formConfigParams.IsAllowRevoke = 'Y'; },
    state => { state.config.cloudConfig.verEight.workflowForm[0].IsUseNewWorkflow = true; },
    state => { state.ajax.post = () => { assert.fail('must not submit using a replaced client'); }; }]) {
    const site = fixture({ onDetail: change });
    const result = await site.call();
    assert.equal(result.ok, false);
    assert.equal(result.submissionAttempted, false);
    assert.equal(result.useOfficialPage, undefined);
    assert.deepEqual(site.mutations(), []);
  }
});

test('allows an official-page fallback only before a mutating request when the native client is unrecognized', async () => {
  const site = fixture({ configured: false });
  const result = await site.call();
  assert.equal(result.error, 'API_UNAVAILABLE');
  assert.equal(result.submissionAttempted, false);
  assert.equal(result.useOfficialPage, true);
  assert.deepEqual(site.calls, []);
});

test('disambiguates a definite rejection and lost response, with no fallback or second write', async () => {
  const denied = fixture({ rejectsWrite: { res: { result: false, errorCode: 'cancel_403' } } });
  const rejectedResult = await denied.call();
  assert.equal(rejectedResult.error, 'VALIDATION');
  assert.equal(rejectedResult.submissionAttempted, true);
  assert.equal(rejectedResult.submissionRejected, true);
  assert.equal(rejectedResult.useOfficialPage, undefined);
  assert.equal(denied.mutations().length, 1);

  const lost = fixture({ rejectsWrite: new Error('connection lost') });
  const ambiguousResult = await lost.call();
  assert.equal(ambiguousResult.error, 'UNCONFIRMED');
  assert.equal(ambiguousResult.submissionAttempted, true);
  assert.equal(ambiguousResult.useOfficialPage, undefined);
  assert.equal(lost.mutations().length, 1);
});

test('detects an expired session while verifying the active detail without writing', async () => {
  const site = fixture({ rejectsRead: { res: { result: false, errorCode: 'hrone_40003' } } });
  const result = await site.call();
  assert.equal(result.error, 'LOGIN_REQUIRED');
  assert.equal(result.submissionAttempted, false);
  assert.equal(result.useOfficialPage, undefined);
  assert.deepEqual(site.mutations(), []);
});

test('compound personal workflow IDs still require an exact match during the withdrawal preview', async () => {
  const workItemId = form.processId + '|1';
  const preview = { ...command, form: { ...form, workItemId }, submit: false };
  for (const WorkItemId of [workItemId, form.processId + '|2']) {
    const site = fixture({ detail: { WorkItemId } });
    const result = await site.call(preview);
    assert.equal(result.ok, workItemId === WorkItemId);
    assert.deepEqual(site.mutations(), []);
  }
});
