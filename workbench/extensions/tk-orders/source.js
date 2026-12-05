(() => {
  const ordersPath = '/admin/orders';
  const loginPath = '/user/login';
  const shopNames = ['Xizu Home', 'Zhiwe HOME', 'Hufa Home'];
  if (location.origin !== 'http://htccustom.com' || self !== top) return;

  const visible = element => Boolean(element?.getClientRects().length);
  function option(name) {
    return [...document.querySelectorAll('span')].find(element =>
      element.textContent.trim() === name && visible(element) && element.className.startsWith('item__'));
  }
  const checked = element => element?.className.includes('checked__');
  const loginButton = () => document.getElementById('loginButton');

  function state() {
    if (location.pathname === loginPath && visible(loginButton())) {
      const challenge = [...document.querySelectorAll('input,iframe')].some(element =>
        visible(element) && /验证码|滑块|captcha/i.test([element.placeholder, element.title, element.id].join(' ')));
      return challenge ? 'challenge' : 'login';
    }
    if (location.pathname === ordersPath && visible(option('tiktok'))) return 'orders';
    return location.pathname.startsWith('/admin/') && location.pathname !== ordersPath ? 'signed-in' : 'loading';
  }

  function submit(credentials) {
    if (state() !== 'login' || new URLSearchParams(location.search).get('redirect') !== ordersPath) throw new Error('login-page-mismatch');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [id, value] of [
      ['merchant_name', credentials.merchant], ['username', credentials.username], ['password', credentials.password],
    ]) {
      const input = document.getElementById(id);
      if (!visible(input) || input.disabled || typeof value !== 'string' || !value) throw new Error('login-fields-mismatch');
      setValue.call(input, value);
      input.dispatchEvent(new Event('input', {bubbles: true}));
      input.dispatchEvent(new Event('change', {bubbles: true}));
    }
    if (loginButton().disabled) throw new Error('login-unavailable');
    loginButton().click();
  }

  function selectShop(shop) {
    if (!shopNames.includes(shop) || state() !== 'orders') throw new Error('invalid-shop');
    const platform = option('tiktok');
    if (!checked(platform)) {
      platform.click();
      return false;
    }
    const target = option(shop);
    if (!target) return false;
    if (!checked(target)) {
      target.click();
      return false;
    }
    const another = shopNames.map(option).find(element => element !== target && checked(element));
    if (another) {
      another.click();
      return false;
    }
    return true;
  }

  function snapshot(shop) {
    if (state() === 'login' || state() === 'challenge') throw new Error('login-required');
    if (state() !== 'orders' || !checked(option(shop)) || document.querySelector('.ant-spin-spinning')) return null;
    const text = document.body.innerText;
    const total = /总记录\s*[:：]\s*(\d+)\s*条/.exec(text)?.[1];
    const noRows = /暂无数据|暂无订单|没有数据/.test(text);
    const rows = [...document.querySelectorAll('table tr')].map(row => row.innerText);
    if (total === undefined && (!noRows || rows.some(row => row.includes('第三方单号')))) return null;
    const next = document.querySelector('li[title="下一页"] button');
    return {
      page: Number(document.querySelector('.ant-pagination-item-active')?.getAttribute('title') || 1),
      total: Number(total ?? 0),
      next: Boolean(next && !next.disabled),
      rows,
    };
  }

  chrome.runtime.onMessage.addListener((message, sender, send) => {
    const fromCollector = sender.url === chrome.runtime.getURL?.('collector.html') && Boolean(sender.url);
    const fromWorker = !sender.tab && (!sender.url || sender.url === chrome.runtime.getURL?.('background.mjs'));
    if (sender.id !== chrome.runtime.id || (!fromCollector && !fromWorker) || message?.channel !== 'tk-order-source') return;
    try {
      let result;
      if (message.action === 'state') result = state();
      else if (message.action === 'submit') submit(message.credentials);
      else if (message.action === 'select') result = selectShop(message.shop);
      else if (message.action === 'snapshot') result = snapshot(message.shop);
      else if (message.action === 'next' && state() === 'orders') {
        const next = document.querySelector('li[title="下一页"] button');
        if (!next || next.disabled) throw new Error('missing-page');
        next.click();
      } else throw new Error('invalid-action');
      send({result});
    } catch (error) {
      send({error: error.message});
    }
  });
})();
