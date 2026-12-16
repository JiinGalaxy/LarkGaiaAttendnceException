import { isWeTimeUrl } from './routes.mjs';
import { registerUpdater } from './src/updater/background.mjs';

// Listeners must be registered synchronously at the top level of an MV3 service worker.
registerUpdater();

chrome.action.onClicked.addListener(async tab => {
  const fromWeTime = Number.isInteger(tab.id) && tab.id > 0 && isWeTimeUrl(tab.url);
  const url = chrome.runtime.getURL(fromWeTime ? `dashboard.html?source=${tab.id}` : 'app.html');
  const [existing] = fromWeTime ? [] : await chrome.tabs.query({ url: chrome.runtime.getURL('app.html') + '*' });
  if (existing?.id) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  return chrome.tabs.create({ url, active: true, windowId: tab.windowId });
});