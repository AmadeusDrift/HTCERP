import {shouldRunScheduled, loadCredentials} from './collector.mjs';

const alarm = 'tk-order-sync';
void Promise.resolve()
  .then(() => chrome.storage.local.setAccessLevel?.({accessLevel: 'TRUSTED_CONTEXTS'}))
  .catch(() => {});

async function ensureAlarm() {
  if (!await chrome.alarms.get(alarm)) {
    await chrome.alarms.create(alarm, {periodInMinutes: 1});
  }
}

async function launchScheduledCollector() {
  const ready = await shouldRunScheduled();
  if (!ready) return;
  const url = chrome.runtime.getURL('collector.html?auto=1');
  // Avoid duplicate auto-collector tabs
  const existing = await chrome.tabs.query({url: chrome.runtime.getURL('collector.html') + '*'}).catch(() => []);
  if (existing.length > 0) return;
  await chrome.tabs.create({url, active: false}).catch(() => {});
}

async function wake() {
  await ensureAlarm();
  await launchScheduledCollector();
}

chrome.runtime.onInstalled.addListener(() => void wake().catch(() => {}));
chrome.runtime.onStartup.addListener(() => void wake().catch(() => {}));
chrome.alarms.onAlarm.addListener(event => {
  if (event.name === alarm) void launchScheduledCollector().catch(() => {});
});

// Supply stored credentials safely to htccustom.com/user/login when user enabled auto-fill
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.action !== 'tk-request-autofill') return;
  const senderUrl = sender.tab?.url || sender.url || '';
  if (!/^https?:\/\/(?:www\.)?htccustom\.com\/user\/login/i.test(senderUrl)) return;
  (async () => {
    const {autoFillLogin = true} = await chrome.storage.local.get(['autoFillLogin']);
    if (!autoFillLogin) return sendResponse({credentials: null});
    const credentials = await loadCredentials();
    sendResponse({credentials, autoLogin: true});
  })().catch(() => sendResponse({credentials: null}));
  return true;
});
