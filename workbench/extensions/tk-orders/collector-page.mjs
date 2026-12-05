import {synchronize} from './collector.mjs';
import {shops} from './orders.mjs';

const message = document.getElementById('capture-status');
const note = document.getElementById('capture-note');
const list = document.getElementById('capture-shops');
const retry = document.getElementById('retry');
const shopLines = new Map(shops.map(shop => {
  const line = document.createElement('li');
  const title = document.createElement('strong');
  const state = document.createElement('span');
  title.textContent = shop;
  line.append(title, state);
  list.append(line);
  return [shop, state];
}));

const errors = {
  'erp-unpaired': '这台浏览器还没有连接 ERP。请回插件面板配对。',
  'source-unavailable': '定制后台的订单页没有加载出来。请打开定制后台，确认订单页能正常访问。',
  'source-timeout': '定制后台页面长时间没响应。请打开订单页检查连接。',
  'credentials-missing': '插件没有读到本机登录资料。请先在定制后台登录，或在插件面板配置账号。',
  'manual-verification': '定制后台出现验证码。请在定制后台完成登录后重试。',
  'login-required': '自动登录后没有进入订单页。请在定制后台完成登录后重试。',
  'login-backoff': '刚尝试过自动登录。可以先在定制后台手动登录，再重试采集。',
  'shop-unavailable': '定制后台没有切到目标店铺。请检查这家店铺是否仍可筛选。',
  'page-unavailable': '这页订单没有读全。请核对定制后台当前页是否正常。',
  'order-list-changed': '翻页时订单总数有变化。请重新采集。',
  incomplete: '采集数量与订单页总数对不上。请重新采集。',
  'erp-unauthorized': 'ERP 不接受现有配对。请回插件面板检查连接。',
  'erp-offline': '三店已读取，上传 ERP 时网络连接失败。请打开 ERP 后重试。',
  'erp-upload-timeout': '三店已读取，ERP 没有及时返回上传结果。请先在 ERP 检查是否已收到。',
  'erp-rejected': '三店已读取，ERP 未接受这批订单。请把这条提示发给我。',
};

function report({phase, shop, page, orders, total}) {
  if (phase === 'uploading') {
    message.textContent = '三店已读取，正在上传到 ERP…';
    return;
  }
  const line = shopLines.get(shop);
  const text = phase === 'opening' ? '正在打开订单页…'
    : phase === 'login' ? '正在登录定制后台…'
    : phase === 'selecting' ? '正在切换到这家店…'
    : phase === 'reading' ? `第 ${page} 页，已读 ${orders} / ${total} 单`
    : `已读完 ${orders} 单`;
  line.textContent = text;
  message.textContent = `${shop} · ${text}`;
}

async function run() {
  retry.hidden = true;
  note.textContent = '采集过程中请保持本页打开。';
  message.textContent = '正在准备采集…';
  for (const line of shopLines.values()) line.textContent = '等待采集';
  try {
    const result = await synchronize(true, report);
    if (result.state === 'synced') {
      message.textContent = `已上传 ${result.orders} 单，ERP 已收到。`;
      note.textContent = '可以到 ERP 查看各店销量。';
      return;
    }
    message.textContent = result.state === 'busy' ? '已有一次采集在运行，请查看原来的采集页。'
      : errors[result.code] || '本次采集未完成。请把列表里最后显示的店铺进度发给我。';
  } catch {
    message.textContent = '采集没有启动。请重新打开插件后再试。';
  }
  note.textContent = '列表保留了本次采集停下时的进度。';
  retry.hidden = false;
}

retry.addEventListener('click', () => void run());
void run();
