import {synchronize} from './collector.mjs';

const alarm = 'tk-order-sync';
void chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'}).catch(() => {});
async function wake() {
  if (!await chrome.alarms.get(alarm)) await chrome.alarms.create(alarm, {periodInMinutes: 1});
  await synchronize(false);
}
chrome.runtime.onInstalled.addListener(() => void wake().catch(() => {}));
chrome.runtime.onStartup.addListener(() => void wake().catch(() => {}));
chrome.alarms.onAlarm.addListener(event => {
  if (event.name === alarm) void synchronize(false).catch(() => {});
});
