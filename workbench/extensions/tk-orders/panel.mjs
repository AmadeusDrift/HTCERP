import {closeAfter, pairFromPanel} from './pairing.mjs';
import {
  erpPage,
  extensionVersion,
  loadCredentials,
  localClock,
  saveCredentials,
  testAutoLogin,
} from './collector.mjs';

const byId = id => document.getElementById(id);
const status = byId('status');
const detailEl = byId('detail');
const time = byId('time');
const scheduleEnabled = byId('schedule-enabled');
const scheduleStatus = byId('schedule-status');
const sync = byId('sync');
const pairButton = byId('pair-button');
const codeField = byId('code');
const merchantField = byId('merchant');
const usernameField = byId('username');
const passwordField = byId('password');
const togglePassword = byId('toggle-password');
const autoFillLogin = byId('auto-fill-login');
const saveLoginBtn = byId('save-login');
const testLoginBtn = byId('test-login');
const loginStatus = byId('login-status');
const badgeErp = byId('badge-erp');
const badgeLogin = byId('badge-login');
const badgeSchedule = byId('badge-schedule');
const stepPair = byId('step-pair');
const stepLogin = byId('step-login');
const lastSummary = byId('last-summary');
const lastShops = byId('last-shops');
const versionLabel = byId('version');
if (versionLabel) versionLabel.textContent = `v${extensionVersion}`;

const errors = {
  'erp-unpaired': '请先在第 ① 步粘贴 ERP 配对码完成连接。',
  'erp-unauthorized': 'ERP 连接已失效，请到 ERP 重新生成配对码连接。',
  'erp-rejected': 'ERP 没有接受本次请求，请检查连接状态。',
  'erp-offline': '连不上 ERP，请检查网络后重试。',
  'erp-upload-timeout': '三店已读取，上传 ERP 超时，请在 ERP 核对。',
  'pair-expired': '配对码无效或已过期，请到 ERP 重新生成。',
  'pair-timeout': '10 秒内没有收到 ERP 的配对结果。请刷新「TK 销量汇总」，再试一次。',
  'pair-network': '配对请求没有完成。请在同一个浏览器打开「TK 销量汇总」，刷新后重试。',
  'pair-tab-closed': 'ERP 页面在配对时关闭或刷新了，请先确认 ERP 是否显示已配对。',
  'pair-save-timeout': 'ERP 已接受配对，插件保存超时。请重新打开插件确认连接状态。',
  'source-unavailable': '定制后台订单页未加载，请检查网络或先测试自动登录。',
  'source-timeout': '定制后台页面长时间未响应。',
  'credentials-missing': '还没有填写定制后台账号，请先在第 ② 步填好商户号、账号和密码并保存。',
  'manual-verification': '定制后台弹出验证码，请在打开的登录页完成验证后重试。',
  'login-required': '自动登录后未进入订单页，请检查商户号/账号/密码是否正确。',
  'login-backoff': '刚尝试过自动登录，请点「立即采集」手动重试或检查账号。',
  'login-page-mismatch': '定制后台登录页地址不符，请点「测试自动登录」查看页面。',
  'login-fields-mismatch': '定制后台登录输入框未匹配到，请复制诊断信息排查。',
  'login-unavailable': '定制后台登录按钮暂不可用。',
  'shop-unavailable': '没有切到目标店铺，请打开采集进度页查看详细日志。',
  'page-unavailable': '订单页读取未完成，请打开采集进度页查看详细日志。',
  'order-list-changed': '采集期间订单列表发生变化，请重试。',
  incomplete: '读取条数与列表总数不一致，请重试。',
};

let actionActive = false;

function setBadge(el, text, tone) {
  if (!el) return;
  el.textContent = text;
  el.className = `badge ${tone}`;
}

function nextRunDescription(enabled, scheduleTime, successDay) {
  if (!enabled || !scheduleTime) return '未开启每日定时采集。勾选上方开关并保存时间即可自动运行。';
  const clock = localClock();
  const alreadyDoneToday = successDay === clock.day;
  const isToday = !alreadyDoneToday && clock.time < scheduleTime;
  const label = isToday ? `今天 ${scheduleTime}` : `明天 ${scheduleTime}`;
  return `已开启 · 下次预计自动采集：${label}（香港时间）。浏览器开启时会自动弹后台页完成采集并关闭。`;
}

function draw(result, loadInputs = false) {
  if (result.error) throw new Error(result.error);
  const report = result.status || {};
  const enabled = result.scheduleEnabled ?? Boolean(result.schedule);
  const scheduleTime = result.schedule || '09:00';

  if (loadInputs) {
    time.value = scheduleTime;
    scheduleEnabled.checked = enabled;
    autoFillLogin.checked = result.autoFillLogin !== false;
    if (result.loginCredentials) {
      merchantField.value = result.loginCredentials.merchant || '';
      usernameField.value = result.loginCredentials.username || '';
      passwordField.value = result.loginCredentials.password || '';
    }
    if (!result.paired) stepPair.open = true;
    if (result.hasCredentials) stepLogin.open = false;
  }

  setBadge(badgeErp, result.paired ? '已连接' : '未配对', result.paired ? 'ok' : 'warn');
  setBadge(
    badgeLogin,
    result.hasCredentials ? (result.credSource === 'native' ? '本机已配' : '已保存') : '未填写',
    result.hasCredentials ? 'ok' : 'warn',
  );
  setBadge(
    badgeSchedule,
    enabled && result.schedule ? `每日 ${result.schedule}` : '未开启',
    enabled && result.schedule ? 'ok' : 'neutral',
  );

  scheduleStatus.textContent = nextRunDescription(enabled, result.schedule, report.successDay);
  sync.disabled = !result.paired;
  testLoginBtn.disabled = !result.hasCredentials;

  const lastTime = report.syncedAt
    ? new Date(report.syncedAt).toLocaleString('zh-CN', {timeZone: 'Asia/Hong_Kong'})
    : '';
  status.textContent = !result.paired
    ? '第 ① 步：请先从 ERP 生成配对码并在下方连接 ERP。'
    : !result.hasCredentials
      ? '已连接 ERP。请在第 ② 步填好定制后台的商户号、账号和密码，即可自动登录采集。'
      : report.state === 'running'
        ? '正在采集中，请查看采集进度页…'
        : report.state === 'synced'
          ? `上次同步成功：共 ${report.orders} 单（${lastTime}）。`
          : report.state === 'failed'
            ? errors[report.code] || `上次采集未完成（${report.code || 'unknown'}）。`
            : '一切就绪：可以点下方「立即采集」，或等待每日定时自动运行。';

  if (detailEl) {
    if (report.state === 'failed' && report.detail) {
      detailEl.textContent = report.detail;
      detailEl.hidden = false;
    } else {
      detailEl.textContent = '';
      detailEl.hidden = true;
    }
  }

  if (Array.isArray(report.shopCounts) && report.shopCounts.length) {
    lastSummary.hidden = false;
    lastShops.replaceChildren(
      ...report.shopCounts.map(item => {
        const li = document.createElement('li');
        li.textContent = `${item.name}：${item.count} 单`;
        return li;
      }),
    );
  } else {
    lastSummary.hidden = true;
  }
}

async function readState(loadInputs = false) {
  const stored = await closeAfter(
    chrome.storage.local.get(['token', 'schedule', 'scheduleEnabled', 'autoFillLogin', 'loginCredentials', 'status']),
    5000,
    'addon-timeout',
  );
  const creds = await loadCredentials();
  if (!actionActive) {
    draw({
      paired: Boolean(stored.token),
      schedule: stored.schedule || '',
      scheduleEnabled: stored.scheduleEnabled,
      autoFillLogin: stored.autoFillLogin,
      loginCredentials: stored.loginCredentials || null,
      hasCredentials: Boolean(creds),
      credSource: creds?.source || null,
      status: stored.status,
    }, loadInputs);
  }
}

async function relayPair(code) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({url: erpPage + '*'});
  } catch {
    return null;
  }
  const tab = tabs.find(item => item.status === 'complete' && typeof item.url === 'string' &&
    new URL(item.url).pathname === '/tk-sales');
  if (tab?.id === undefined) return null;
  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, {action: 'tk-pair-on-erp', code}, {frameId: 0});
  } catch (error) {
    if (/receiving end does not exist/i.test(error?.message || '')) return null;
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
      await chrome.storage.local.set({token, status: {}});
      await Promise.resolve()
        .then(() => chrome.storage.local.setAccessLevel?.({accessLevel: 'TRUSTED_CONTEXTS'}))
        .catch(() => {});
    }});
    codeField.value = '';
    stepPair.open = false;
    setBadge(badgeErp, '已连接', 'ok');
    sync.disabled = false;
    status.textContent = '已连接 ERP，请继续填写第 ② 步定制后台账号或直接采集。';
    actionActive = false;
    await readState(false).catch(() => {});
  } catch (error) {
    status.textContent =
      errors[error?.message] || `配对未完成（${error?.message || 'unknown'}），请重新打开插件再试。`;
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
    status.textContent = '请从 ERP 复制完整的 64 位配对码，再点「连接 ERP」。';
    codeField.focus();
    return;
  }
  codeField.removeAttribute('aria-invalid');
  void pair(code);
});

togglePassword.addEventListener('click', () => {
  const show = passwordField.type === 'password';
  passwordField.type = show ? 'text' : 'password';
  togglePassword.textContent = show ? '隐藏' : '显示';
});

byId('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (actionActive) return;
  const merchant = merchantField.value.trim();
  const username = usernameField.value.trim();
  const password = passwordField.value;
  if (!merchant || !username || !password) {
    loginStatus.textContent = '请把商户号、账号和密码三项都填完整再保存。';
    return;
  }
  actionActive = true;
  saveLoginBtn.disabled = true;
  try {
    await saveCredentials({merchant, username, password});
    await chrome.storage.local.set({autoFillLogin: autoFillLogin.checked});
    loginStatus.textContent = '已保存账号密码。你可以点「测试自动登录」验证填表登录。';
    actionActive = false;
    await readState(false);
  } catch {
    loginStatus.textContent = '保存失败，请重试。';
  } finally {
    saveLoginBtn.disabled = false;
    actionActive = false;
  }
});

autoFillLogin.addEventListener('change', async () => {
  await chrome.storage.local.set({autoFillLogin: autoFillLogin.checked}).catch(() => {});
});

testLoginBtn.addEventListener('click', async () => {
  if (actionActive) return;
  actionActive = true;
  testLoginBtn.disabled = true;
  loginStatus.textContent = '正在打开定制后台测试自动填表登录…';
  try {
    await testAutoLogin(msg => { loginStatus.textContent = msg; });
  } catch (error) {
    loginStatus.textContent = errors[error.message] || `自动登录未完成（${error.message}），请检查账密或手动验证。`;
  } finally {
    testLoginBtn.disabled = false;
    actionActive = false;
  }
});

for (const chip of document.querySelectorAll('.btn-chip[data-time]')) {
  chip.addEventListener('click', () => {
    time.value = chip.dataset.time;
    scheduleEnabled.checked = true;
  });
}

byId('schedule').addEventListener('submit', async event => {
  event.preventDefault();
  if (actionActive) return;
  actionActive = true;
  try {
    const enabled = scheduleEnabled.checked && Boolean(time.value);
    await closeAfter(
      chrome.storage.local.set({schedule: time.value, scheduleEnabled: enabled}),
      5000,
      'addon-timeout',
    );
    if (!await chrome.alarms.get('tk-order-sync')) {
      await chrome.alarms.create('tk-order-sync', {periodInMinutes: 1});
    }
    actionActive = false;
    await readState(false);
  } catch {
    scheduleStatus.textContent = '定时设置保存失败，请重试。';
  } finally {
    actionActive = false;
  }
});

sync.addEventListener('click', async () => {
  if (actionActive) return;
  actionActive = true;
  status.textContent = '正在打开详细采集进度页…';
  try {
    await closeAfter(chrome.tabs.create({url: chrome.runtime.getURL('collector.html'), active: true}), 5000, 'addon-timeout');
  } catch {
    status.textContent = '采集进度页没打开，请重试。';
  } finally {
    actionActive = false;
  }
});

void readState(true).catch(() => {
  if (!actionActive) status.textContent = '暂时无法读取本机的 ERP 连接状态。';
});
chrome.storage.onChanged.addListener(changes => {
  if (!actionActive && (changes.status || changes.token || changes.loginCredentials || changes.schedule || changes.scheduleEnabled)) {
    void readState(false).catch(() => {});
  }
});
