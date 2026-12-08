export const shops = ['Xizu Home', 'Zhiwe HOME', 'Hufa Home'];

const orderIdPattern = /第三方单号\s*[:：]\s*([A-Za-z0-9_-]{6,40})/;
const internalOrderPattern = /订单号\s*[:：]\s*([A-Za-z0-9_-]{4,40})/;
const shopPattern = /店铺\s*[:：]\s*(?:tiktok\s*\/\s*)?(Xizu Home|Zhiwe HOME|Hufa Home)(?=\s|$)/i;

const metadataLinePattern =
  /^(?:成品\s*ID|商品\s*ID|产品\s*ID|款式\s*ID|SPU|款号|商家编码|平台\s*SKU|店铺\s*SKU|sku|序号|单价|数量|规格|材质|颜色|尺寸|已取消|已完成|待发货|已发货|共\s*\d+\s*件|创建时间)(?:\s*[:：]|$)/i;

function isProductTitleLine(line) {
  return Boolean(line) && !metadataLinePattern.test(line);
}

function extractFallbackName(detail) {
  const lines = detail
    .split('\n')
    .map(line => line.trim())
    .filter(isProductTitleLine);
  return lines[0]?.slice(0, 200) || '';
}

function pickItemName(prior, detail) {
  for (let i = prior.length - 1; i >= 0; i--) {
    if (isProductTitleLine(prior[i])) return prior[i];
  }
  return extractFallbackName(detail);
}

const rowKeys = new WeakMap();

export function readOrders(rows, shop) {
  const orders = [];
  for (let index = 0; index < rows.length; index++) {
    const header = rows[index];
    const id = orderIdPattern.exec(header)?.[1];
    if (!id) continue;
    const matchedShop = shopPattern.exec(header)?.[1];
    if (!matchedShop || matchedShop.replace(/\s+/g, ' ').trim().toLowerCase() !== shop.toLowerCase()) {
      throw new Error('shop');
    }
    const detail = rows[index + 1] || '';
    const day = /创建时间\s*[:：]\s*(\d{4}-\d{2}-\d{2})/.exec(detail)?.[1];
    const countMatch = /共\s*(\d+)\s*件/.exec(detail)?.[1];
    const itemCount = countMatch !== undefined ? Number(countMatch) : null;
    const matches = [...detail.matchAll(/(?:^|[\s\n，,|/])sku\s*[:：]\s*([^\s，,|/]+)/gi)];
    const items = matches.map((match, position) => {
      const matchStart = match.index + (match[0].length - match[0].trimStart().length);
      const lineStart = detail.lastIndexOf('\n', matchStart) + 1;
      const prior = detail.slice(0, lineStart).trimEnd().split('\n').map(line => line.trim()).filter(Boolean);
      const name = pickItemName(prior, detail);
      const region = detail.slice(matchStart, matches[position + 1]?.index);
      const specification =
        /规格\s*[:：]\s*([^\n/]+)/.exec(region)?.[1].split(/\s+(?:未关联|序号|单价|数量)/)[0].trim() || '';
      const qtyRaw = /数量\s*[:：]\s*(\d+)/.exec(region)?.[1];
      const quantity = qtyRaw !== undefined ? Number(qtyRaw) : (matches.length === 1 && itemCount ? itemCount : NaN);
      return {sku: match[1].trim().slice(0, 150), name: name.slice(0, 800), specification: specification.slice(0, 250), quantity};
    });

    if (!items.length && itemCount && itemCount > 0) {
      const fallbackName = extractFallbackName(detail);
      if (fallbackName) {
        items.push({sku: 'UNMAPPED', name: fallbackName, specification: '', quantity: itemCount});
      }
    }

    const totalQty = items.reduce((total, item) => total + (Number.isSafeInteger(item.quantity) ? item.quantity : 0), 0);
    if (
      !day ||
      !items.length ||
      items.some(item => !item.name || !Number.isSafeInteger(item.quantity) || item.quantity < 1)
    ) {
      throw new Error('detail');
    }
    if (itemCount !== null && itemCount > 0 && itemCount !== totalQty) {
      if (itemCount > totalQty) {
        const fallbackName = extractFallbackName(detail);
        if (fallbackName) {
          items.push({sku: 'UNMAPPED', name: fallbackName, specification: '', quantity: itemCount - totalQty});
        } else {
          throw new Error('detail');
        }
      } else {
        throw new Error('detail');
      }
    }
    const internalId = internalOrderPattern.exec(header)?.[1]
    const rowKey = internalId ? `${internalId}|${id}` : `${id}#${index}`
    const entry = {id, day, items};
    rowKeys.set(entry, rowKey);
    orders.push(entry);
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

export async function collectShop(shop, {select, reselect, snapshot, next, pause, onPage = () => {}, onDiagnostic = () => {}}) {
  for (let pass = 0; pass < 2; pass++) {
    await select(shop);
    const unique = new Map();
    const seenRows = new Set();
    let pageNumber = 1;
    let expectedTotal;
    let restarted = false;

    for (;;) {
      let page;
      let orders;
      let lastReason = 'waiting';
      let consecutiveParseShop = 0;
      let reselects = 0;
      for (let attempt = 0; attempt < 36; attempt++) {
        page = await snapshot();
        orders = undefined;
        if (!page) {
          lastReason = 'snapshot-null';
          consecutiveParseShop = 0;
        } else if (page.page !== pageNumber) {
          lastReason = `page-mismatch:${page.page}!=${pageNumber}`;
          consecutiveParseShop = 0;
        } else if (!Number.isSafeInteger(page.total)) {
          lastReason = 'total-missing';
          consecutiveParseShop = 0;
        } else {
          try {
            const candidate = readOrders(page.rows, shop);
            if (page.total === 0) {
              orders = candidate;
            } else if (candidate.length === 0) {
              lastReason = `zero-parsed-rows:${page.rows.length}`;
              consecutiveParseShop = 0;
            } else if (candidate.every(order => !seenRows.has(rowKeys.get(order) || order.id))) {
              orders = candidate;
            } else {
              lastReason = 'waiting-page-turn';
              consecutiveParseShop = 0;
            }
          } catch (error) {
            if (error.message !== 'shop' && error.message !== 'detail') throw error;
            lastReason = `parse-${error.message}`;
            if (error.message === 'shop' && pageNumber === 1) {
              consecutiveParseShop++;
              if (typeof reselect === 'function' && consecutiveParseShop >= 6 && reselects < 2) {
                reselects++;
                consecutiveParseShop = 0;
                await reselect(shop);
                continue;
              }
            } else {
              consecutiveParseShop = 0;
            }
          }
        }
        if (orders) break;
        await pause();
      }
      if (!orders) {
        onDiagnostic({shop, page: pageNumber, total: expectedTotal ?? page?.total ?? null, reason: lastReason});
        throw new Error('page-unavailable');
      }
      expectedTotal ??= page.total;
      if (page.total !== expectedTotal) {
        if (pass === 0 && page.total > expectedTotal && page.total - expectedTotal <= 5) {
          restarted = true;
          break;
        }
        onDiagnostic({shop, page: pageNumber, total: page.total, reason: `total-changed:${expectedTotal}->${page.total}`});
        throw new Error('order-list-changed');
      }
      for (const order of orders) {
        seenRows.add(rowKeys.get(order) || order.id);
        const existing = unique.get(order.id);
        if (existing) {
          existing.items = [...existing.items, ...order.items];
        } else {
          unique.set(order.id, {id: order.id, day: order.day, items: order.items});
        }
      }
      onPage({page: pageNumber, orders: seenRows.size, total: expectedTotal});
      if (!page.next) {
        if (seenRows.size < expectedTotal) {
          onDiagnostic({shop, page: pageNumber, total: expectedTotal, reason: `incomplete:${seenRows.size}/${expectedTotal}`});
          throw new Error('incomplete');
        }
        return [...unique.values()];
      }
      if (seenRows.size >= expectedTotal) {
        onDiagnostic({shop, page: pageNumber, total: expectedTotal, reason: `extra-next:${seenRows.size}/${expectedTotal}`});
        throw new Error('incomplete');
      }
      await next();
      pageNumber++;
    }
    if (!restarted) break;
  }
  throw new Error('order-list-changed');
}
