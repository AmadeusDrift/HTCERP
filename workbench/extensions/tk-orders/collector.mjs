import {collectShop, restoreOrders, shops} from './orders.mjs';
import {closeAfter} from './pairing.mjs';

export const erpPage = 'https://htcerp.app/tk-sales';
export const ordersUrl = 'http://htccustom.com/admin/orders';
export const loginUrl = 'http://htccustom.com/user/login?redirect=%2Fadmin%2Forders';
export const credentialHost = 'com.htcerp.tk_orders';
export const extensionVersion = '0.3.3';
const pause = (ms = 500) => new Promise(resolve => setTimeout(resolve, ms));
const knownErrors = new Set(['source-timeout', 'source-unavailable', 'manual-verification', 'login-required',
  'login-backoff', 'credentials-missing', 'login-fields-mismatch', 'login-page-mismatch', 'login-unavailable',
  'shop-unavailable', 'page-unavailable', 'order-list-changed', 'incomplete', 'erp-offline', 'erp-upload-timeout',
  'erp-unauthorized', 'erp-rejected']);
const transientShopErrors = new Set(['page-unavailable', 'order-list-changed', 'incomplete', 'shop-unavailable',
  'source-timeout']);
const transientRetryErrors = new Set([...transientShopErrors, 'source-unavailable', 'erp-offline',
  'erp-upload-timeout']);
const scheduledCooldownMs = status =>
  status?.state === 'failed' && transientRetryErrors.has(status.code) ? 300_000 : 900_000;

export async function loadCredentials() {
  const {loginCredentials} = await chrome.storage.local.get(['loginCredentials']).catch(() => ({}));
  if (loginCredentials?.merchant && loginCredentials?.username && loginCredentials?.password) {
    return {
      merchant: String(loginCredentials.merchant).trim(),
      username: String(loginCredentials.username).trim(),
      password: String(loginCredentials.password),
      source: 'extension',
    };
  }
  const nativeCreds = await closeAfter(
    Promise.resolve().then(() => chrome.runtime.sendNativeMessage?.(credentialHost, {action: 'get-login'})),
    4000,
    'credentials-missing',
  ).catch(() => null);
  if (nativeCreds?.merchant && nativeCreds?.username && nativeCreds?.password) {
    return {
      merchant: String(nativeCreds.merchant).trim(),
      username: String(nativeCreds.username).trim(),
      password: String(nativeCreds.password),
      source: 'native',
    };
  }
  return null;
}

export async function saveCredentials({merchant, username, password}) {
  await chrome.storage.local.set({
    loginCredentials: {
      merchant: merchant.trim(),
      username: username.trim(),
      password,
      updatedAt: Date.now(),
    },
    lastLoginAttempt: 0,
  });
  await Promise.resolve()
    .then(() => chrome.storage.local.setAccessLevel?.({accessLevel: 'TRUSTED_CONTEXTS'}))
    .catch(() => {});
}

async function send(tab, action, details = {}, timeoutMs = 4500) {
  const response = await closeAfter(chrome.tabs.sendMessage(tab, {channel: 'tk-order-source', action, ...details},
    {frameId: 0}), timeoutMs, 'source-timeout');
  if (!response || response.error) throw new Error(response?.error || 'source-unavailable');
  return response.result;
}

async function waitForLoginResult(tab, maxMs = 6000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const state = await send(tab, 'state').catch(() => 'loading');
    if (state === 'challenge') throw new Error('manual-verification');
    if (state === 'orders' || state === 'signed-in') return state;
    const info = await closeAfter(chrome.tabs.get(tab), 4000, 'source-timeout').catch(() => null);
    if (info?.status === 'complete' && /^https?:\/\/(?:www\.)?htccustom\.com\//i.test(info.url || '') &&
      !info.url.includes('/user/login') && !info.url.includes('/admin/orders')) return 'signed-in';
    await pause(500);
  }
  return await send(tab, 'state').catch(() => 'loading');
}

async function submitLoginWithRetry(tab, credentials, onLog = () => {}, prefix = '') {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await send(tab, 'submit', {credentials, autoClick: true, paced: true}, 12000);
    const after = await waitForLoginResult(tab, attempt === 1 ? 5500 : 6500);
    if (after === 'orders' || after === 'signed-in') return after;
    if (after === 'challenge') throw new Error('manual-verification');
    if (attempt < maxAttempts) {
      onLog(`${prefix}第 ${attempt} 次点击登录未进入后台，等待 1.5 秒后核对账密并补点（第 ${attempt + 1}/${maxAttempts} 次）…`);
      await pause(1500);
      const beforeRetry = await send(tab, 'state').catch(() => 'loading');
      if (beforeRetry === 'orders' || beforeRetry === 'signed-in') return beforeRetry;
      if (beforeRetry === 'challenge') throw new Error('manual-verification');
      if (beforeRetry !== 'login') return beforeRetry;
    }
  }
  return await send(tab, 'state').catch(() => 'loading');
}

async function sourceState(tab, {afterLogin, requireOrders} = {}) {
  const deadline = Date.now() + 28000;
  while (Date.now() < deadline) {
    const state = await send(tab, 'state').catch(() => 'loading');
    if (state === 'challenge') throw new Error('manual-verification');
    if (state === 'orders' || (!requireOrders && state === 'signed-in') || (!afterLogin && state === 'login')) return state;
    const info = await closeAfter(chrome.tabs.get(tab), 4000, 'source-timeout');
    if (afterLogin && info.status === 'complete' && /^https?:\/\/(?:www\.)?htccustom\.com\//i.test(info.url || '') &&
      !info.url.includes('/user/login') && !info.url.includes('/admin/orders')) return 'signed-in';
    await pause();
  }
  throw new Error(afterLogin ? 'login-required' : 'source-unavailable');
}

async function findExistingSourceTab() {
  try {
    const tabs = await closeAfter(chrome.tabs.query({
      url: ['http://htccustom.com/*', 'https://htccustom.com/*', 'http://www.htccustom.com/*', 'https://www.htccustom.com/*'],
    }), 3000, 'source-timeout');
    return tabs.find(t => t.id !== undefined && t.url?.includes('/admin/')) ||
      tabs.find(t => t.id !== undefined) || null;
  } catch {
    return null;
  }
}

async function readDiagnostic(tab) {
  if (tab === undefined) return '';
  try {
    const [info, diag] = await Promise.all([
      closeAfter(chrome.tabs.get(tab), 2000, 'timeout').catch(() => null),
      send(tab, 'diagnose').catch(() => null),
    ]);
    const parts = [];
    if (info?.url) {
      try {
        const u = new URL(info.url);
        parts.push(`url=${u.origin}${u.pathname}`);
      } catch { /* ignore */ }
    }
    if (diag) {
      parts.push(`state=${diag.state}`);
      if (diag.loginFields) parts.push(`fields=${diag.loginFields}`);
      parts.push(`tiktok=${diag.hasTiktok ? (diag.tiktokChecked ? 'checked' : 'visible') : 'missing'}`);
      parts.push(`shops=[${(diag.visibleShops || []).join(',')}]`);
      parts.push(`checked=[${(diag.checkedShops || []).join(',')}]`);
      if (diag.firstRowShop) parts.push(`rowShop=${diag.firstRowShop}`);
      parts.push(`rows=${diag.tableRows}`);
      parts.push(`total=${diag.totalText}`);
      if (diag.spinning) parts.push('spinning=1');
    } else {
      parts.push('contentScript=no-reply');
    }
    return parts.join(' ');
  } catch {
    return '';
  }
}

export async function testAutoLogin(onLog = () => {}) {
  const credentials = await loadCredentials();
  if (!credentials) throw new Error('credentials-missing');
  onLog(`已读取账号（来源：${credentials.source === 'extension' ? '插件内置' : '本机凭据'}），正在打开定制后台…`);
  const page = await closeAfter(chrome.tabs.create({url: ordersUrl, active: true}), 5000, 'source-timeout');
  const tab = page.id;
  const current = await sourceState(tab);
  if (current === 'orders' || current === 'signed-in') {
    onLog('定制后台当前已处于登录状态，直接可用。');
    return {ok: true, alreadySignedIn: true};
  }
  onLog('已打开登录页，正在分步填入商户号、账号与密码并点击登录（若未跳转将自动补点）…');
  await submitLoginWithRetry(tab, credentials, onLog);
  const after = await sourceState(tab, {afterLogin: true});
  if (after === 'signed-in') {
    await closeAfter(chrome.tabs.update(tab, {url: ordersUrl}), 5000, 'source-timeout');
    await sourceState(tab, {requireOrders: true});
  }
  onLog('自动填表并登录成功，已进入订单页！');
  return {ok: true, alreadySignedIn: false};
}

async function prepareShop(shop, manual, report, diagBag, onLog) {
  let tab;
  let targetOrdersUrl = ordersUrl;
  try {
    await restoreOrders({
      open: async () => {
        report({phase: 'opening', shop});
        if (tab !== undefined) {
          onLog(`[${shop}] 跳转到订单页 ${targetOrdersUrl}`);
          await closeAfter(chrome.tabs.update(tab, {url: targetOrdersUrl}), 5000, 'source-timeout');
          await pause(800);
          return;
        }
        const existing = await findExistingSourceTab();
        if (existing?.id !== undefined && typeof chrome.tabs.duplicate === 'function') {
          try {
            if (existing.url) {
              const origin = new URL(existing.url).origin;
              targetOrdersUrl = `${origin}/admin/orders`;
            }
            onLog(`[${shop}] 复用已打开的定制后台会话标签页…`);
            const dup = await closeAfter(chrome.tabs.duplicate(existing.id), 5000, 'source-timeout');
            if (dup?.id !== undefined) {
              tab = dup.id;
              await closeAfter(chrome.tabs.update(tab, {url: targetOrdersUrl, active: false}), 5000, 'source-timeout');
              await pause(600);
              return;
            }
          } catch {
            // Fall through to fresh tab
          }
        }
        onLog(`[${shop}] 打开定制后台订单页…`);
        const page = await closeAfter(chrome.tabs.create({url: targetOrdersUrl, active: false}), 5000, 'source-timeout');
        tab = page.id;
      },
      state: options => sourceState(tab, options),
      login: async () => {
        report({phase: 'login', shop});
        if (!manual) {
          const {lastLoginAttempt = 0} = await chrome.storage.local.get('lastLoginAttempt');
          if (Date.now() - lastLoginAttempt < 180_000) throw new Error('login-backoff');
        }
        const credentials = await loadCredentials();
        if (!credentials) throw new Error('credentials-missing');
        onLog(`[${shop}] 检测到登录页，分步填入商户号/账号/密码并提交（若未跳转将自动补点）…`);
        await chrome.storage.local.set({lastLoginAttempt: Date.now()});
        await submitLoginWithRetry(tab, credentials, onLog, `[${shop}] `);
      },
    });
    const selectShopReady = async name => {
      for (let attempt = 0; attempt < 60; attempt++) {
        if (await send(tab, 'select', {shop: name})) {
          await pause(600);
          return;
        }
        await pause();
      }
      throw new Error('shop-unavailable');
    };
    return await collectShop(shop, {
      select: async name => {
        report({phase: 'selecting', shop});
        onLog(`[${shop}] 已进入订单页，切换到 tiktok / ${name}…`);
        await selectShopReady(name);
      },
      reselect: async name => {
        report({phase: 'selecting', shop});
        onLog(`[${shop}] 检测到订单列表仍为未过滤结果，正在重新切换店铺筛选…`);
        for (let attempt = 0; attempt < 40; attempt++) {
          if (await send(tab, 'deselect', {shop: name})) break;
          await pause();
        }
        await pause(500);
        await selectShopReady(name);
      },
      snapshot: () => send(tab, 'snapshot', {shop}),
      next: () => send(tab, 'next'),
      pause,
      onPage: ({page, orders, total}) => {
        report({phase: 'reading', shop, page, orders, total});
        onLog(`[${shop}] 第 ${page} 页完成，累计 ${orders}/${total} 单`);
      },
      onDiagnostic: info => {
        diagBag.parse = `shop=${info.shop} page=${info.page} total=${info.total} reason=${info.reason}`;
      },
    });
  } catch (error) {
    diagBag.shop = shop;
    diagBag.pageDiag = await readDiagnostic(tab);
    throw error;
  } finally {
    if (tab !== undefined) await closeAfter(chrome.tabs.remove(tab), 4000, 'source-timeout').catch(() => {});
  }
}

async function findErpTab() {
  try {
    const tabs = await closeAfter(chrome.tabs.query({url: erpPage + '*'}), 4000, 'erp-upload-timeout');
    return tabs.find(item => item.status === 'complete' && typeof item.url === 'string' && new URL(item.url).pathname === '/tk-sales') || null;
  } catch {
    return null;
  }
}

async function reportStatusToErp(token, payload) {
  if (!token) return;
  const tab = await findErpTab();
  if (tab?.id !== undefined) {
    try {
      await closeAfter(chrome.tabs.sendMessage(tab.id, {action: 'tk-status-on-erp', token, payload}, {frameId: 0}), 6000, 'timeout');
      return;
    } catch { /* fallback to direct */ }
  }
  await fetch('https://htcerp.app/api/tk-order-device/status', {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
    body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
  }).catch(() => {});
}

async function upload(captures, token, diagBag) {
  const tab = await findErpTab();
  if (tab?.id !== undefined) {
    let result;
    try {
      result = await closeAfter(chrome.tabs.sendMessage(tab.id, {
        action: 'tk-upload-on-erp', captures, token, extensionVersion,
      }, {frameId: 0}), 48000, 'erp-upload-timeout');
    } catch (error) {
      if (!/receiving end does not exist/i.test(error.message)) throw error;
    }
    if (result?.error) throw new Error(result.error);
    if (result) return verifiedUpload(result, diagBag);
  }

  try {
    const response = await fetch('https://htcerp.app/api/tk-order-device/orders', {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
      body: JSON.stringify({shops: captures, extensionVersion}), signal: AbortSignal.timeout(45000),
    });
    const body = await response.json().catch(() => null);
    return verifiedUpload({status: response.status, body}, diagBag);
  } catch (error) {
    if (knownErrors.has(error.message)) throw error;
    throw new Error('erp-offline');
  }
}

function verifiedUpload({status, body}, diagBag) {
  if (status === 401) throw new Error('erp-unauthorized');
  if (status !== 200 || !Number.isSafeInteger(body?.orders) || !Number.isSafeInteger(body?.syncedAt)) {
    diagBag.upload = `http=${status} code=${body?.code || 'unknown'}`;
    throw new Error('erp-rejected');
  }
  return {orders: body.orders, syncedAt: body.syncedAt};
}

export function localClock() {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts();
  const {year, month, day, hour, minute} = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {day: [year, month, day].join('-'), time: hour + ':' + minute};
}

export async function shouldRunScheduled() {
  const {token, schedule = '', scheduleEnabled, status = {}} = await closeAfter(
    chrome.storage.local.get(['token', 'schedule', 'scheduleEnabled', 'status']),
    5000,
    'source-timeout',
  ).catch(() => ({}));
  const enabled = scheduleEnabled ?? Boolean(schedule);
  const activeSchedule = enabled ? schedule : '';
  if (!token || !activeSchedule) return false;
  const clock = localClock();
  if (clock.time < activeSchedule) return false;
  if (status.successDay === clock.day) return false;
  if (status.attemptedAt && Date.now() - status.attemptedAt < scheduledCooldownMs(status)) return false;
  return true;
}

export async function synchronize(manual, report = () => {}, onLog = () => {}) {
  return navigator.locks.request('tk-orders-capture', {ifAvailable: true}, async lock => {
    if (!lock) return {state: 'busy'};
    const {token, schedule = '', scheduleEnabled, status = {}} = await closeAfter(
      chrome.storage.local.get(['token', 'schedule', 'scheduleEnabled', 'status']),
      5000,
      'source-timeout',
    );
    const clock = localClock();
    const enabled = scheduleEnabled ?? Boolean(schedule);
    const activeSchedule = enabled ? schedule : '';
    if (!manual && (!token || !activeSchedule || clock.time < activeSchedule || status.successDay === clock.day ||
      (status.attemptedAt && Date.now() - status.attemptedAt < scheduledCooldownMs(status)))) return status;
    if (!token) return {state: 'failed', code: 'erp-unpaired'};
    const attemptedAt = Date.now();
    await chrome.storage.local.set({status: {...status, attemptedAt, state: 'running', detail: ''}});
    void reportStatusToErp(token, {state: 'running', extensionVersion});
    onLog(`开始${manual ? '手动' : '定时'}采集（插件 v${extensionVersion}，香港时间 ${clock.day} ${clock.time}）`);
    const diagBag = {};
    let outcome;
    try {
      const captures = [];
      for (const name of shops) {
        let orders;
        for (let tryIndex = 0; ; tryIndex++) {
          diagBag.shop = name;
          diagBag.parse = '';
          diagBag.pageDiag = '';
          try {
            orders = await prepareShop(name, manual, report, diagBag, onLog);
            break;
          } catch (error) {
            if (tryIndex >= 1 || !transientShopErrors.has(error.message)) throw error;
            onLog(`[${name}] 采集遇到临时异常（${error.message}），等待 3 秒后打开新标签页自动重试一次…`);
            await pause(3000);
          }
        }
        captures.push({name, orders});
        report({phase: 'completed', shop: name, orders: orders.length});
        onLog(`[${name}] 读取完毕，共 ${orders.length} 单`);
      }
      report({phase: 'uploading'});
      onLog(`三店读取完毕（共 ${captures.reduce((s, c) => s + c.orders.length, 0)} 单），正在上传到海天城 ERP…`);
      const result = await upload(captures, token, diagBag);
      outcome = {
        state: 'synced',
        attemptedAt,
        successDay: clock.day,
        detail: '',
        shopCounts: captures.map(c => ({name: c.name, count: c.orders.length})),
        ...result,
      };
      onLog(`上传成功！ERP 已接收 ${result.orders} 单并自动更新报表/企微推送。`);
    } catch (error) {
      const code = knownErrors.has(error.message) ? error.message : 'sync-failed';
      const detail = [
        `v=${extensionVersion}`,
        diagBag.shop ? `shop=${diagBag.shop}` : '',
        `err=${error.message || 'unknown'}`,
        diagBag.parse || '',
        diagBag.pageDiag || '',
        diagBag.upload || '',
      ].filter(Boolean).join(' | ').slice(0, 480);
      outcome = {...status, attemptedAt, state: 'failed', code, detail};
      onLog(`采集中断：[${code}] ${detail}`);
      await reportStatusToErp(token, {state: 'failed', code, detail, extensionVersion});
    }
    await chrome.storage.local.set({status: outcome});
    return outcome;
  });
}
