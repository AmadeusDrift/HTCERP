(() => {
  if (self !== top || location.origin !== 'https://htcerp.app' || location.pathname !== '/tk-sales') return;
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.action === 'tk-upload-on-erp') {
      const allowed = sender.url === chrome.runtime.getURL('collector.html') ||
        (!sender.tab && (!sender.url || sender.url === chrome.runtime.getURL('background.mjs')));
      if (!allowed || !/^[a-f0-9]{64}$/.test(message.token) || !Array.isArray(message.captures) || message.captures.length !== 3) return;
      fetch('/api/tk-order-device/orders', {
        method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + message.token},
        body: JSON.stringify({shops: message.captures}), signal: AbortSignal.timeout(25000),
      }).then(async response => ({status: response.status, body: response.ok ? await response.json() : null}))
        .then(respond, () => respond({error: 'erp-offline'}));
      return true;
    }
    if (sender.url !== chrome.runtime.getURL('panel.html') || message?.action !== 'tk-pair-on-erp' ||
      !/^[a-f0-9]{64}$/.test(message.code)) return;

    fetch('/api/tk-order-device/pair', {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({code: message.code}),
      signal: AbortSignal.timeout(8000),
    }).then(async response => {
      if (response.status !== 201) return {status: response.status};
      return {status: response.status, token: (await response.json()).token};
    }).then(respond, () => respond({error: 'pair-network'}));
    return true;
  });
})();
