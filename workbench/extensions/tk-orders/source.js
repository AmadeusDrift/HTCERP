(() => {
  const ordersPath = '/admin/orders';
  const loginPath = '/user/login';
  const shopNames = ['Xizu Home', 'Zhiwe HOME', 'Hufa Home'];
  if (!/^https?:\/\/(?:www\.)?htccustom\.com$/i.test(location.origin) || self !== top) return;

  const visible = element => Boolean(element?.getClientRects?.().length);
  const isSpinning = () => Boolean(document.querySelector?.('.ant-spin-spinning'));
  const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const classText = element => (typeof element?.className === 'string' ? element.className : '');

  function findLoginElements() {
    const inputs = [...document.querySelectorAll('input')].filter(el => visible(el) && !el.disabled);
    const byId = id => {
      const el = document.getElementById(id);
      return el && visible(el) && !el.disabled ? el : null;
    };
    const matchInput = pattern => inputs.find(el =>
      pattern.test([el.id, el.name, el.placeholder, el.getAttribute?.('aria-label')].filter(Boolean).join(' ')));

    const password = byId('password') ||
      inputs.find(el => el.type === 'password') ||
      matchInput(/密码|password/i);
    const merchant = byId('merchant_name') ||
      matchInput(/商户|企业|公司|merchant|tenant/i);
    const username = byId('username') ||
      inputs.find(el => el !== password && el !== merchant &&
        /手机|用户|账号|帐号|登录名|account|user|phone|mobile/i.test([el.id, el.name, el.placeholder].filter(Boolean).join(' '))) ||
      inputs.find(el => el !== password && el !== merchant && (!el.type || el.type === 'text' || el.type === 'tel'));

    const btnById = document.getElementById('loginButton');
    const button = (btnById && visible(btnById)) ? btnById
      : [...document.querySelectorAll('button, input[type="submit"]')].find(el =>
        visible(el) && (el.type === 'submit' || /^(?:立即)?登\s*录$/i.test((el.textContent || el.value || '').trim())));

    return {merchant, username, password, button};
  }

  function hasChallenge() {
    return [...document.querySelectorAll('input,iframe')].some(element =>
      visible(element) && /验证码|滑块|captcha/i.test([element.placeholder, element.title, element.id].join(' ')));
  }

  function option(name) {
    const target = norm(name);
    const spans = [...document.querySelectorAll('span')];
    const primary = spans.find(element =>
      norm(element.textContent) === target && visible(element) && /(?:^|\s)item__/.test(classText(element)));
    if (primary) return primary;
    return [...document.querySelectorAll('span, a, button, li')].find(element =>
      norm(element.textContent) === target && visible(element) &&
      /(?:^|\s)(?:item__|checked__|ant-tag|tag|filter)/i.test(classText(element)));
  }

  const checked = element => {
    if (!element) return false;
    const cls = classText(element);
    return /(?:checked__|ant-tag-checkable-checked|is-active|selected)/i.test(cls) ||
      element.getAttribute?.('aria-checked') === 'true';
  };

  function state() {
    const {button} = findLoginElements();
    if (location.pathname === loginPath && visible(button)) {
      return hasChallenge() ? 'challenge' : 'login';
    }
    if (location.pathname === ordersPath && visible(option('tiktok'))) return 'orders';
    return location.pathname.startsWith('/admin/') && location.pathname !== ordersPath ? 'signed-in' : 'loading';
  }

  function waitMs(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function fillInput(input, value) {
    input.focus?.();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setValue.call(input, value);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
    input.dispatchEvent(new Event('blur', {bubbles: true}));
  }

  function assertLoginContext() {
    const redirect = new URLSearchParams(location.search).get('redirect');
    if (state() !== 'login' || (redirect !== null && redirect !== '' && redirect !== ordersPath)) {
      throw new Error('login-page-mismatch');
    }
    if (hasChallenge()) throw new Error('manual-verification');
  }

  function submit(credentials, {autoClick = true} = {}) {
    assertLoginContext();
    const {merchant, username, password, button} = findLoginElements();
    const pairs = [
      [merchant, credentials.merchant, true],
      [username, credentials.username, true],
      [password, credentials.password, true],
    ];
    for (const [input, value, required] of pairs) {
      if (required && (!visible(input) || input.disabled || typeof value !== 'string' || !value)) {
        throw new Error('login-fields-mismatch');
      }
      if (input && typeof value === 'string' && value) fillInput(input, value);
    }
    if (!button || button.disabled) throw new Error('login-unavailable');
    if (autoClick) button.click();
    return {filled: true, clicked: autoClick};
  }

  async function submitPaced(credentials, {autoClick = true} = {}) {
    assertLoginContext();
    const {merchant, username, password} = findLoginElements();
    const steps = [
      [merchant, credentials.merchant, 350],
      [username, credentials.username, 250],
      [password, credentials.password, 450],
    ];
    for (const [input, value, delay] of steps) {
      if (!visible(input) || input.disabled || typeof value !== 'string' || !value) {
        throw new Error('login-fields-mismatch');
      }
      if (input.value !== value) {
        fillInput(input, value);
        await waitMs(delay);
      } else {
        await waitMs(120);
      }
    }
    assertLoginContext();
    // Re-verify all three fields in case merchant/form validation reset an input
    const rechecked = findLoginElements();
    const verifyPairs = [
      [rechecked.merchant, credentials.merchant],
      [rechecked.username, credentials.username],
      [rechecked.password, credentials.password],
    ];
    let refilled = false;
    for (const [input, value] of verifyPairs) {
      if (!visible(input) || input.disabled) throw new Error('login-fields-mismatch');
      if (input.value !== value) {
        fillInput(input, value);
        refilled = true;
      }
    }
    if (refilled) await waitMs(350);
    const {button} = findLoginElements();
    if (!button || button.disabled) throw new Error('login-unavailable');
    if (autoClick) button.click();
    return {filled: true, clicked: autoClick, paced: true};
  }

  function selectShop(shop) {
    if (!shopNames.includes(shop) || state() !== 'orders') throw new Error('invalid-shop');
    if (isSpinning()) return false;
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
    const another = shopNames.map(option).find(element => element && element !== target && checked(element));
    if (another) {
      another.click();
      return false;
    }
    return true;
  }

  function deselectShop(shop) {
    if (!shopNames.includes(shop) || state() !== 'orders') throw new Error('invalid-shop');
    if (isSpinning()) return false;
    const target = option(shop);
    if (!target) return true;
    if (checked(target)) {
      target.click();
      return false;
    }
    return true;
  }

  function findNextButton() {
    const btn = document.querySelector(
      'li[title="下一页"] button, li.ant-pagination-next button, .ant-pagination-next button, button[aria-label="Next Page"]',
    );
    if (!btn) return null;
    if (btn.disabled || btn.closest('.ant-pagination-disabled')) return null;
    return btn;
  }

  function snapshot(shop) {
    if (state() === 'login' || state() === 'challenge') throw new Error('login-required');
    if (state() !== 'orders' || !checked(option(shop)) || isSpinning()) return null;
    const text = document.body.innerText;
    const total = /(?:总记录|共)\s*[:：]?\s*(\d+)\s*条/.exec(text)?.[1];
    const noRows = /暂无数据|暂无订单|没有数据|No Data/i.test(text);
    const rows = [...document.querySelectorAll('table tr')].map(row => row.innerText);
    if (total === undefined && (!noRows || rows.some(row => row.includes('第三方单号')))) return null;
    const next = findNextButton();
    return {
      page: Number(document.querySelector('.ant-pagination-item-active')?.getAttribute('title') ||
        document.querySelector('.ant-pagination-item-active')?.textContent?.trim() || 1),
      total: Number(total ?? 0),
      next: Boolean(next),
      rows,
    };
  }

  function readFirstRowShop(rows) {
    for (const row of rows) {
      const text = row?.innerText || '';
      if (!text.includes('第三方单号')) continue;
      const matched = /店铺\s*[:：]\s*([^\n\r]{1,40})/.exec(text)?.[1];
      if (!matched) return 'missing';
      return matched.split(/\s{2,}|\s+(?:收货人|买家|创建时间|下单时间)/)[0].trim() || 'empty';
    }
    return '';
  }

  function diagnose() {
    const text = document.body?.innerText || '';
    const totalMatch = /(?:总记录|共)\s*[:：]?\s*(\d+)\s*条/.exec(text)?.[0] || 'none';
    const {merchant, username, password, button} = findLoginElements();
    const rows = [...document.querySelectorAll('table tr')];
    return {
      path: location.pathname,
      state: state(),
      loginFields: [merchant ? 'm' : '-', username ? 'u' : '-', password ? 'p' : '-', button ? 'b' : '-'].join(''),
      hasTiktok: visible(option('tiktok')),
      tiktokChecked: checked(option('tiktok')),
      visibleShops: shopNames.filter(name => visible(option(name))),
      checkedShops: shopNames.filter(name => checked(option(name))),
      firstRowShop: readFirstRowShop(rows),
      tableRows: rows.length,
      totalText: totalMatch,
      spinning: isSpinning(),
    };
  }

  // Optional auto-fill when user manually visits /user/login (asks background worker for stored creds safely)
  async function tryPassiveAutofill() {
    if (location.pathname !== loginPath) return;
    if (typeof chrome?.runtime?.sendMessage !== 'function') return;
    const lockKey = 'tk_autofill_last';
    try {
      const last = Number(sessionStorage.getItem(lockKey) || 0);
      if (Date.now() - last < 15000) return;
    } catch { /* ignore */ }
    for (let attempt = 0; attempt < 20; attempt++) {
      if (state() === 'login') break;
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    if (state() !== 'login') return;
    try {
      const reply = await chrome.runtime.sendMessage({action: 'tk-request-autofill'});
      if (!reply?.credentials) return;
      try { sessionStorage.setItem(lockKey, String(Date.now())); } catch { /* ignore */ }
      await submitPaced(reply.credentials, {autoClick: Boolean(reply.autoLogin)});
      if (reply.autoLogin) {
        await waitMs(3200);
        if (location.pathname === loginPath && state() === 'login' && !hasChallenge()) {
          await submitPaced(reply.credentials, {autoClick: true});
        }
      }
    } catch {
      // Ignore if autofill disabled or no credentials configured
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, send) => {
    const collectorBase = chrome.runtime.getURL?.('collector.html') || '';
    const fromCollector = Boolean(collectorBase) && (sender.url === collectorBase || sender.url?.startsWith(collectorBase + '?'));
    const fromWorker = !sender.tab && (!sender.url || sender.url === chrome.runtime.getURL?.('background.mjs'));
    const fromPanel = sender.url === chrome.runtime.getURL?.('panel.html') && Boolean(sender.url);
    if (sender.id !== chrome.runtime.id || (!fromCollector && !fromWorker && !fromPanel) || message?.channel !== 'tk-order-source') return;
    if (message.action === 'submit' && message.paced && typeof setTimeout === 'function') {
      submitPaced(message.credentials, {autoClick: message.autoClick !== false})
        .then(result => send({result}), error => send({error: error.message}));
      return true;
    }
    try {
      let result;
      if (message.action === 'state') result = state();
      else if (message.action === 'diagnose') result = diagnose();
      else if (message.action === 'submit') result = submit(message.credentials, {autoClick: message.autoClick !== false});
      else if (message.action === 'select') result = selectShop(message.shop);
      else if (message.action === 'deselect') result = deselectShop(message.shop);
      else if (message.action === 'snapshot') result = snapshot(message.shop);
      else if (message.action === 'next' && state() === 'orders') {
        const next = findNextButton();
        if (!next) throw new Error('missing-page');
        next.click();
      } else throw new Error('invalid-action');
      send({result});
    } catch (error) {
      send({error: error.message});
    }
  });

  if (typeof window !== 'undefined' && typeof setTimeout === 'function' && location.pathname === loginPath) {
    setTimeout(() => void tryPassiveAutofill(), 400);
  }
})();
