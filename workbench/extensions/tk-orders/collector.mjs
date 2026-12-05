import {collectShop, restoreOrders, shops} from './orders.mjs';
import {closeAfter} from './pairing.mjs';

export const erpPage = 'https://htcerp.app/tk-sales';
export const ordersUrl = 'http://htccustom.com/admin/orders';
export const credentialHost = 'com.htcerp.tk_orders';
const pause = (ms = 500) => new Promise(resolve => setTimeout(resolve, ms));
const knownErrors = new Set(['source-timeout', 'source-unavailable', 'manual-verification', 'login-required',
  'login-backoff', 'credentials-missing', 'login-fields-mismatch', 'login-page-mismatch', 'login-unavailable',
  'shop-unavailable', 'page-unavailable', 'order-list-changed', 'incomplete', 'erp-offline', 'erp-upload-timeout',
  'erp-unauthorized', 'erp-rejected']);

async function send(tab, action, details = {}) {
  const response = await closeAfter(chrome.tabs.sendMessage(tab, {channel: 'tk-order-source', action, ...details},
    {frameId: 0}), 4000, 'source-timeout');
  if (!response || response.error) throw new Error(response?.error || 'source-unavailable');
  return response.result;
}

async function sourceState(tab, {afterLogin, requireOrders} = {}) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const state = await send(tab, 'state').catch(() => 'loading');
    if (state === 'challenge') throw new Error('manual-verification');
    if (state === 'orders' || (!requireOrders && state === 'signed-in') || (!afterLogin && state === 'login')) return state;
    const info = await closeAfter(chrome.tabs.get(tab), 4000, 'source-timeout');
    if (afterLogin && info.status === 'complete' && info.url?.startsWith('http://htccustom.com/') &&
      !info.url.includes('/user/login') && !info.url.includes('/admin/orders')) return 'signed-in';
    await pause();
  }
  throw new Error(afterLogin ? 'login-required' : 'source-unavailable');
}

async function prepareShop(shop, report) {
  let tab;
  try {
    await restoreOrders({
      open: async () => {
        report({phase: 'opening', shop});
        if (tab !== undefined) {
          await closeAfter(chrome.tabs.update(tab, {url: ordersUrl}), 5000, 'source-timeout');
          await pause(800);
        } else {
          const page = await closeAfter(chrome.tabs.create({url: ordersUrl, active: false}), 5000, 'source-timeout');
          tab = page.id;
        }
      },
      state: options => sourceState(tab, options),
      login: async () => {
        report({phase: 'login', shop});
        const {lastLoginAttempt = 0} = await chrome.storage.local.get('lastLoginAttempt');
        if (Date.now() - lastLoginAttempt < 900_000) throw new Error('login-backoff');
        const credentials = await closeAfter(chrome.runtime.sendNativeMessage(credentialHost, {action: 'get-login'}),
          6000, 'credentials-missing').catch(() => null);
        if (!credentials?.merchant || !credentials?.username || !credentials?.password) throw new Error('credentials-missing');
        await chrome.storage.local.set({lastLoginAttempt: Date.now()});
        await send(tab, 'submit', {credentials});
      },
    });
    return await collectShop(shop, {
      select: async name => {
        report({phase: 'selecting', shop});
        for (let attempt = 0; attempt < 20; attempt++) {
          if (await send(tab, 'select', {shop: name})) {
            await pause(850);
            return;
          }
          await pause();
        }
        throw new Error('shop-unavailable');
      },
      snapshot: () => send(tab, 'snapshot', {shop}),
      next: () => send(tab, 'next'),
      pause,
      onPage: ({page, orders, total}) => report({phase: 'reading', shop, page, orders, total}),
    });
  } finally {
    if (tab !== undefined) await closeAfter(chrome.tabs.remove(tab), 4000, 'source-timeout').catch(() => {});
  }
}

async function upload(captures, token) {
  const tabs = await closeAfter(chrome.tabs.query({url: erpPage + '*'}), 4000, 'erp-upload-timeout');
  const tab = tabs.find(item => item.status === 'complete' && typeof item.url === 'string' && new URL(item.url).pathname === '/tk-sales');
  if (tab?.id !== undefined) {
    let result;
    try {
      result = await closeAfter(chrome.tabs.sendMessage(tab.id, {action: 'tk-upload-on-erp', captures, token},
        {frameId: 0}), 28000, 'erp-upload-timeout');
    } catch (error) {
      if (!/receiving end does not exist/i.test(error.message)) throw error;
    }
    if (result?.error) throw new Error(result.error);
    if (result) return verifiedUpload(result);
  }

  try {
    const response = await fetch('https://htcerp.app/api/tk-order-device/orders', {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
      body: JSON.stringify({shops: captures}), signal: AbortSignal.timeout(25000),
    });
    return verifiedUpload({status: response.status, body: response.ok ? await response.json() : null});
  } catch (error) {
    if (knownErrors.has(error.message)) throw error;
    throw new Error('erp-offline');
  }
}

function verifiedUpload({status, body}) {
  if (status === 401) throw new Error('erp-unauthorized');
  if (status !== 200 || !Number.isSafeInteger(body?.orders) || !Number.isSafeInteger(body?.syncedAt)) throw new Error('erp-rejected');
  return {orders: body.orders, syncedAt: body.syncedAt};
}

function localClock() {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts();
  const {year, month, day, hour, minute} = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {day: [year, month, day].join('-'), time: hour + ':' + minute};
}

export async function synchronize(manual, report = () => {}) {
  return navigator.locks.request('tk-orders-capture', {ifAvailable: true}, async lock => {
    if (!lock) return {state: 'busy'};
    const {token, schedule = '', status = {}} = await closeAfter(chrome.storage.local.get(['token', 'schedule', 'status']),
      5000, 'source-timeout');
    const clock = localClock();
    if (!manual && (!token || !schedule || clock.time < schedule || status.successDay === clock.day ||
      (status.attemptedAt && Date.now() - status.attemptedAt < 900_000))) return status;
    if (!token) return {state: 'failed', code: 'erp-unpaired'};
    const attemptedAt = Date.now();
    await chrome.storage.local.set({status: {...status, attemptedAt, state: 'running'}});
    let outcome;
    try {
      const captures = [];
      for (const name of shops) {
        const orders = await prepareShop(name, report);
        captures.push({name, orders});
        report({phase: 'completed', shop: name, orders: orders.length});
      }
      report({phase: 'uploading'});
      const result = await upload(captures, token);
      outcome = {state: 'synced', attemptedAt, successDay: clock.day, ...result};
    } catch (error) {
      outcome = {...status, attemptedAt, state: 'failed', code: knownErrors.has(error.message) ? error.message : 'sync-failed'};
    }
    await chrome.storage.local.set({status: outcome});
    return outcome;
  });
}
