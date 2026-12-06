import {extensionVersion, synchronize} from './collector.mjs';
import {shops} from './orders.mjs';

const isAuto = new URLSearchParams(location.search).get('auto') === '1';
const message = document.getElementById('capture-status');
const modeLabel = document.getElementById('capture-mode');
const versionBadge = document.getElementById('capture-version');
const progressBar = document.getElementById('capture-bar');
const note = document.getElementById('capture-note');
const detailBox = document.getElementById('capture-detail');
const logBox = document.getElementById('capture-log');
const copyDetail = document.getElementById('copy-detail');
const list = document.getElementById('capture-shops');
const retry = document.getElementById('retry');

if (versionBadge) versionBadge.textContent = `v${extensionVersion}`;
if (modeLabel && isAuto) modeLabel.textContent = '每日定时自动采集模式 · 完成后将自动关闭本页';

const shopLines = new Map(shops.map(shop => {
  const line = document.createElement('li');
  const title = document.createElement('strong');
  const state = document.createElement('span');
  title.textContent = shop;
  line.append(title, state);
  list.append(line);
  return [shop, {line, state}];
}));

const errors = {
  'erp-unpaired': '这台浏览器还没有连接 ERP。请点插件图标在第 ① 步粘贴配对码。',
  'source-unavailable': '定制后台的订单页没有加载出来。请确认定制后台能正常访问。',
  'source-timeout': '定制后台页面长时间没响应。请检查网络后重试。',
  'credentials-missing': '还没有保存定制后台账号。请点插件图标在第 ② 步填入商户号、账号和密码。',
  'manual-verification': '定制后台出现验证码。请在定制后台完成登录后点重新采集。',
  'login-required': '自动登录后没有进入订单页。请检查插件里填的商户号、账号和密码是否正确。',
  'login-backoff': '刚尝试过自动登录，请点「重新采集」手动重试。',
  'login-page-mismatch': '定制后台登录页地址或结构与预期不符。请复制下方日志排查。',
  'login-fields-mismatch': '定制后台登录输入框没有匹配到。请复制下方日志排查。',
  'login-unavailable': '定制后台登录按钮暂不可用。',
  'shop-unavailable': '定制后台没有切到目标店铺。请检查这家店铺是否仍在筛选栏中。',
  'page-unavailable': '这页订单没有读全或格式不匹配。请复制下方日志排查。',
  'order-list-changed': '翻页时订单总数有变化。请重新采集。',
  incomplete: '采集数量与订单页总数对不上。请重新采集。',
  'erp-unauthorized': 'ERP 不接受现有配对。请回插件重新配对。',
  'erp-offline': '三店已读取，上传 ERP 时网络连接失败。请检查网络后重试。',
  'erp-upload-timeout': '三店已读取，ERP 没有及时返回上传结果。请先在 ERP 检查是否已收到。',
  'erp-rejected': '三店已读取，ERP 未接受这批订单。请复制下方日志排查。',
  'sync-failed': '本次采集出现未知异常。请复制下方日志排查。',
};

let logLines = [];
let lastDiagnostic = '';
let completedShops = 0;

function nowTime() {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Hong_Kong',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(new Date());
}

function appendLog(text) {
  logLines.push(`[${nowTime()}] ${text}`);
  logBox.textContent = logLines.join('\n');
  logBox.scrollTop = logBox.scrollHeight;
}

function setProgress(pct) {
  if (progressBar) progressBar.style.width = `${Math.min(100, Math.max(5, pct))}%`;
}

function report({phase, shop, page, orders, total}) {
  if (phase === 'uploading') {
    setProgress(90);
    message.textContent = '三店已读取完毕，正在上传到海天城 ERP…';
    return;
  }
  const entry = shopLines.get(shop);
  const text = phase === 'opening' ? '正在打开订单页…'
    : phase === 'login' ? '正在自动填表登录…'
    : phase === 'selecting' ? '正在切换店铺筛选…'
    : phase === 'reading' ? `第 ${page} 页，已读 ${orders} / ${total} 单`
    : `已读完 ${orders} 单`;
  entry.state.textContent = text;
  entry.line.className = phase === 'completed' ? 'done' : 'active';
  if (phase === 'completed') completedShops++;
  const base = completedShops * 28 + 8;
  const frac = phase === 'reading' && total > 0 ? Math.round((orders / total) * 24) : 0;
  setProgress(base + frac);
  message.textContent = `${shop} · ${text}`;
}

async function run(manualMode) {
  retry.hidden = true;
  detailBox.hidden = true;
  logLines = [];
  lastDiagnostic = '';
  completedShops = 0;
  setProgress(5);
  note.textContent = `插件 v${extensionVersion} · 采集过程中请保持本页打开。`;
  message.textContent = '正在准备采集…';
  for (const {line, state} of shopLines.values()) {
    line.className = '';
    state.textContent = '等待采集';
  }
  try {
    const result = await synchronize(manualMode, report, appendLog);
    if (result.state === 'synced') {
      setProgress(100);
      message.textContent = `已上传 ${result.orders} 单，ERP 已收到并更新三店报表。`;
      note.textContent = isAuto
        ? '定时自动采集已完成（如已绑定企微群，ERP 已自动推送 4 张近 14 天表格图）。8 秒后自动关闭本页…'
        : '可以点下方链接到 ERP 查看 4 张表与企微推送状态。';
      retry.hidden = false;
      retry.textContent = '再次采集';
      if (isAuto) {
        setTimeout(() => window.close(), 8000);
      }
      return;
    }
    message.textContent = result.state === 'busy' ? '已有一次采集在运行，请查看原来的采集页。'
      : errors[result.code] || '本次采集未完成。请复制下方日志排查。';
    if (result.detail) {
      lastDiagnostic = `[${result.code || 'unknown'}] ${result.detail}`;
      detailBox.textContent = lastDiagnostic;
      detailBox.hidden = false;
    }
  } catch (error) {
    message.textContent = '采集没有启动。请重新打开插件后再试。';
    lastDiagnostic = `[boot] v=${extensionVersion} err=${error?.message || 'unknown'}`;
    appendLog(lastDiagnostic);
    detailBox.textContent = lastDiagnostic;
    detailBox.hidden = false;
  }
  note.textContent = '上面保留了完整步骤日志，诊断结果也已同步到 ERP。';
  retry.hidden = false;
  retry.textContent = '重新采集';
}

copyDetail.addEventListener('click', async () => {
  const payload = [lastDiagnostic, ...logLines].filter(Boolean).join('\n');
  if (!payload) return;
  try {
    await navigator.clipboard.writeText(payload);
    copyDetail.textContent = '已复制';
    setTimeout(() => { copyDetail.textContent = '复制日志与诊断'; }, 2000);
  } catch {
    copyDetail.textContent = '请手动选中复制';
  }
});

retry.addEventListener('click', () => void run(true));
void run(!isAuto);
