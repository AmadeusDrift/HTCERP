export const shops = ['Xizu Home', 'Zhiwe HOME', 'Hufa Home'];

const orderIdPattern = /第三方单号\s*[:：]\s*(\d{10,30})\b/;
const shopPattern = /店铺\s*[:：]\s*tiktok\s*\/\s*(Xizu Home|Zhiwe HOME|Hufa Home)(?=\s|$)/i;

export function readOrders(rows, shop) {
  const orders = [];
  for (let index = 0; index < rows.length; index++) {
    const header = rows[index];
    const id = orderIdPattern.exec(header)?.[1];
    if (!id) continue;
    if (shopPattern.exec(header)?.[1].trim().toLowerCase() !== shop.toLowerCase()) throw new Error('shop');
    const detail = rows[index + 1] || '';
    const day = /创建时间\s*[:：]\s*(\d{4}-\d{2}-\d{2})/.exec(detail)?.[1];
    const itemCount = Number(/共\s*(\d+)\s*件/.exec(detail)?.[1]);
    const matches = [...detail.matchAll(/\bsku\s*[:：]\s*([^\s，,|/]+)/gi)];
    const items = matches.map((match, position) => {
      const lineStart = detail.lastIndexOf('\n', match.index) + 1;
      const prior = detail.slice(0, lineStart).trimEnd().split('\n');
      const name = prior.at(-1)?.trim() || '';
      const region = detail.slice(match.index, matches[position + 1]?.index);
      const specification = /规格\s*[:：]\s*([^\n/]+)/.exec(region)?.[1].split(/\s+(?:未关联|序号|单价|数量)/)[0].trim() || '';
      const quantity = Number(/数量\s*[:：]\s*(\d+)/.exec(region)?.[1]);
      return {sku: match[1], name, specification, quantity};
    });
    if (!day || !items.length || items.some(item => !item.name || !Number.isSafeInteger(item.quantity) || item.quantity < 1) ||
      itemCount !== items.reduce((total, item) => total + item.quantity, 0)) throw new Error('detail');
    orders.push({id, day, items});
  }
  return orders;
}

export async function restoreOrders({open, state, login}) {
  await open();
  let current = await state();
  if (current === 'login') {
    await login();
    current = await state({afterLogin: true});
  }
  if (current === 'signed-in') {
    await open();
    current = await state({requireOrders: true});
  }
  if (current !== 'orders') throw new Error('login-required');
}

export async function collectShop(shop, {select, snapshot, next, pause, onPage = () => {}}) {
  await select(shop);
  const unique = new Map();
  let pageNumber = 1;
  let expectedTotal;
  for (;;) {
    let page;
    let orders;
    for (let attempt = 0; attempt < 36; attempt++) {
      page = await snapshot();
      orders = undefined;
      if (page?.page === pageNumber && Number.isSafeInteger(page.total)) {
        try {
          const candidate = readOrders(page.rows, shop);
          if ((page.total === 0 || candidate.length > 0) && candidate.every(order => !unique.has(order.id))) orders = candidate;
        } catch (error) {
          if (error.message !== 'shop' && error.message !== 'detail') throw error;
        }
      }
      if (orders) break;
      await pause();
    }
    if (!orders) throw new Error('page-unavailable');
    expectedTotal ??= page.total;
    if (page.total !== expectedTotal) throw new Error('order-list-changed');
    for (const order of orders) unique.set(order.id, order);
    onPage({page: pageNumber, orders: unique.size, total: expectedTotal});
    if (!page.next) {
      if (unique.size !== expectedTotal) throw new Error('incomplete');
      return [...unique.values()];
    }
    if (unique.size >= expectedTotal) throw new Error('incomplete');
    await next();
    pageNumber++;
  }
}
