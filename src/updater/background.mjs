// Service-worker side of the updater: periodic checks, action badge and messages.

import { createUpdaterService, SETTINGS_KEY, STATE_KEY, toErrorInfo } from './service.mjs';

export const ALARM_NAME = 'aeoms-update-check';
const BADGE_COLOR = '#f59e0b';

async function safely(task) {
  try {
    return await task();
  } catch (error) {
    console.warn('[updater]', error);
    return undefined;
  }
}

/**
 * Register updater listeners in the MV3 service worker. Call synchronously at top level.
 * @param {{ chrome?: object, fetch?: typeof fetch }} [options]
 * @returns {{ schedule: () => Promise<void>, check: () => Promise<object>, refreshBadge: () => Promise<void> }}
 */
export function registerUpdater({ chrome = globalThis.chrome, fetch = globalThis.fetch } = {}) {
  const service = createUpdaterService({ chrome, fetch: fetch?.bind(globalThis) });
  const defaultTitle = () => chrome.runtime.getManifest?.()?.action?.default_title ?? '';

  async function applyBadge(state) {
    const action = chrome.action;
    if (!action) return;
    if (state?.available && state.latest) {
      await action.setBadgeText({ text: '新' });
      await action.setBadgeBackgroundColor({ color: BADGE_COLOR });
      await action.setTitle({ title: `AEOMS 有新版本 v${state.latest.version}` });
    } else {
      await action.setBadgeText({ text: '' });
      await action.setTitle({ title: defaultTitle() });
    }
  }

  const refreshBadge = () => safely(async () => applyBadge(await service.getState()));

  async function check() {
    const state = await service.checkNow();
    await safely(() => applyBadge(state));
    return state;
  }

  async function schedule() {
    const alarms = chrome.alarms;
    if (!alarms) return;
    const settings = await service.getSettings();
    if (!settings.autoCheck) {
      await alarms.clear(ALARM_NAME);
      return;
    }
    await alarms.create(ALARM_NAME, { delayInMinutes: 1, periodInMinutes: settings.intervalHours * 60 });
  }

  const onBoot = () => safely(async () => {
    await schedule();
    await refreshBadge();
  });

  chrome.runtime?.onInstalled?.addListener(onBoot);
  chrome.runtime?.onStartup?.addListener(onBoot);

  chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm?.name !== ALARM_NAME) return;
    safely(async () => {
      if ((await service.getSettings()).autoCheck) await check();
    });
  });

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[SETTINGS_KEY]) {
      safely(async () => {
        await schedule();
        if ((await service.getSettings()).autoCheck) await check();
      });
    } else if (changes[STATE_KEY]) {
      refreshBadge();
    }
  });

  chrome.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
    const type = message?.type;
    if (type !== 'updater:check' && type !== 'updater:state') return false;
    const task = type === 'updater:check' ? check() : service.getState();
    task.then(sendResponse, (error) => sendResponse({ error: toErrorInfo(error) }));
    return true;
  });

  return { schedule, check, refreshBadge };
}
