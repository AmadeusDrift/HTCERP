import {closeAfter, pairFromPanel} from './pairing.mjs';
import {credentialHost, erpPage} from './collector.mjs';

const byId = id => document.getElementById(id);
const status = byId('status');
const time = byId('time');
const sync = byId('sync');
const pairButton = byId('pair-button');
const codeField = byId('code');
const configure = byId('configure');
const loginStatus = byId('login-status');
const errors = {
  'erp-unpaired': '请先在 ERP 生成配对码。',
  'erp-unauthorized': 'ERP 连接已失效，请使用新的配对码。',
  'erp-rejected': 'ERP 没有接受本次请求，请检查连接状态。',
  'erp-offline': '连不上 ERP，请检查网络后重试。',
  'pair-expired': '配对码无效或已过期，请到 ERP 重新生成。',
  'pair-timeout': '10 秒内没有收到 ERP 的配对结果。请刷新「TK 销量汇总」，再试一次。',
  'pair-network': '配对请求没有完成。请在同一个浏览器打开「TK 销量汇总」，刷新后重试。',
  'pair-tab-closed': 'ERP 页面在配对时关闭或刷新了，请先确认 ERP 是否显示已配对。',
  'pair-save-timeout': 'ERP 已接受配对，插件保存超时。请重新打开插件确认连接状态。',
  'credentials-missing': '请在采集电脑上配置定制后台登录资料。',
  'manual-verification': '后台需要人工完成验证。',
  'login-required': '定制后台没有进入订单页，请检查账号和登录状态。',
  'login-backoff': '刚尝试过登录，请检查账号或稍后再试。',
  'order-list-changed': '采集期间订单列表发生变化，系统会重试。',
};
let actionActive = false;

function draw(result, loadTime = false) {
  if (result.error) throw new Error(result.error);
  if (loadTime) time.value = result.schedule || '';
  const report = result.status;
  sync.disabled = !result.paired;
  status.textContent = !result.paired ? '等待连接 ERP。'
    : report?.state === 'running' ? '正在采集三家店铺…'
    : report?.state === 'synced' ? `上次同步了 ${report.orders} 条订单。`
    : report?.state === 'failed' ? errors[report.code] || '本次采集未完成，请稍后重试。'
    : '已连接 ERP，可以开始采集。';
}

async function readState(loadTime = false) {
  const {token, schedule, status} = await closeAfter(chrome.storage.local.get(['token', 'schedule', 'status']), 5000, 'addon-timeout');
  if (!actionActive) draw({paired: Boolean(token), schedule, status}, loadTime);
}

async function relayPair(code) {
  const tabs = await chrome.tabs.query({url: erpPage + '*'});
  const tab = tabs.find(item => item.status === 'complete' && typeof item.url === 'string' &&
    new URL(item.url).pathname === '/tk-sales');
  if (tab?.id === undefined) return null;
  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, {action: 'tk-pair-on-erp', code}, {frameId: 0});
  } catch (error) {
    if (/receiving end does not exist/i.test(error.message)) return null;
    throw new Error('pair-tab-closed');
  }
  if (result?.error) throw new Error(result.error);
  if (!result) throw new Error('pair-tab-closed');
  return result;
}

async function directPair(code) {
  try {
    const response = await fetch('https://htcerp.app/api/tk-order-device/pair', {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({code}), signal: AbortSignal.timeout(8000),
    });
    return {status: response.status, ...(response.status === 201 ? {token: (await response.json()).token} : {})};
  } catch {
    throw new Error('pair-network');
  }
}

async function pair(code) {
  actionActive = true;
  pairButton.disabled = true;
  status.textContent = '正在连接 ERP…';
  try {
    await pairFromPanel(code, {relay: relayPair, direct: directPair, save: async token => {
      status.textContent = 'ERP 已接受配对，正在保存…';
      await chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
      await chrome.storage.local.set({token, status: {}});
    }});
    codeField.value = '';
    draw({paired: true});
  } catch (error) {
    status.textContent = errors[error.message] || '配对未完成，请重新打开插件再试。';
  } finally {
    pairButton.disabled = false;
    actionActive = false;
  }
}
byId('pair').addEventListener('submit', event => {
  event.preventDefault();
  if (actionActive) return;
  const code = codeField.value.replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(code)) {
    codeField.setAttribute('aria-invalid', 'true');
    status.textContent = '请从 ERP 复制完整的配对码，再点「连接 ERP」。';
    codeField.focus();
    return;
  }
  codeField.removeAttribute('aria-invalid');
  void pair(code);
});
byId('schedule').addEventListener('submit', async event => {
  event.preventDefault();
  if (actionActive) return;
  actionActive = true;
  try {
    await closeAfter(chrome.storage.local.set({schedule: time.value}), 5000, 'addon-timeout');
    if (!await chrome.alarms.get('tk-order-sync')) await chrome.alarms.create('tk-order-sync', {periodInMinutes: 1});
    status.textContent = time.value ? '已保存每日采集时间。' : '已暂停定时采集。';
  } catch {
    status.textContent = '采集时间没有保存，请重试。';
  } finally {
    actionActive = false;
  }
});
sync.addEventListener('click', async () => {
  if (actionActive) return;
  actionActive = true;
  status.textContent = '正在打开采集进度页…';
  try {
    await closeAfter(chrome.tabs.create({url: chrome.runtime.getURL('collector.html'), active: true}), 5000, 'addon-timeout');
  } catch {
    status.textContent = '采集进度页没打开，请重试。';
  } finally {
    actionActive = false;
  }
});
configure.addEventListener('click', async () => {
  configure.disabled = true;
  loginStatus.textContent = '正在打开本机登录设置…';
  try {
    const result = await closeAfter(chrome.runtime.sendNativeMessage(credentialHost, {action: 'configure'}), 5000, 'addon-timeout').catch(() => null);
    loginStatus.textContent = result?.opened === 'true'
      ? '已打开本机窗口，请在窗口里填写并保存。'
      : '请先运行安装包里的 Install-Login.cmd，然后再点这里。';
  } catch {
    loginStatus.textContent = '无法打开本机窗口。请重新加载插件，或运行安装包里的 Install-Login.cmd。';
  } finally {
    configure.disabled = false;
  }
});
void readState(true).catch(() => {
  if (!actionActive) status.textContent = '暂时无法读取本机的 ERP 连接状态。';
});
chrome.storage.onChanged.addListener(changes => {
  if (!actionActive && (changes.status || changes.token)) void readState().catch(() => {});
});
