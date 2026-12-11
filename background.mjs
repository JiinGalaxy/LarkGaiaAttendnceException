import { isWeTimeUrl } from './routes.mjs';

chrome.action.onClicked.addListener(tab => {
  const ready = Number.isInteger(tab.id) && tab.id > 0 && isWeTimeUrl(tab.url);
  const path = ready ? `dashboard.html?source=${tab.id}` : 'dashboard.html';
  return chrome.tabs.create({ url: chrome.runtime.getURL(path), active: true, windowId: tab.windowId });
});
