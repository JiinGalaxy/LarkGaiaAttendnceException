import { isWeTimeUrl } from './routes.mjs';
import { localUpdateReceipt } from './extension-update.mjs';

chrome.action.onClicked.addListener(tab => {
  const ready = Number.isInteger(tab.id) && tab.id > 0 && isWeTimeUrl(tab.url);
  const path = ready ? `dashboard.html?source=${tab.id}` : 'dashboard.html';
  return chrome.tabs.create({ url: chrome.runtime.getURL(path), active: true, windowId: tab.windowId });
});

// A local reload can close the initiating tab. Only restore a Windows or Mac workbench
// for a matching user-initiated update, never on startup or installation.
chrome.runtime.onInstalled?.addListener(async ({ reason }) => {
  if (reason !== 'update' || !chrome.runtime.getContexts) return;
  const manifest = chrome.runtime.getManifest();
  if (manifest.update_url || !['mac', 'win'].includes((await chrome.runtime.getPlatformInfo()).os)) return;
  const url = chrome.runtime.getURL('dashboard.html');
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  if (contexts.some(({ documentUrl }) => documentUrl?.split(/[?#]/)[0] === url)) return;
  const saved = await chrome.storage.local.get(localUpdateReceipt);
  if (saved[localUpdateReceipt] === manifest.version) await chrome.tabs.create({ url });
});
