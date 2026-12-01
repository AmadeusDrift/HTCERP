/* ISOLATED-world pagination and order selection through native controls. */
(() => {
  'use strict';
  const text = node => (node?.textContent || '').replace(/\s+/g, ' ').trim();
  const visible = node => Boolean(node?.isConnected && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
  const enabled = node => node && !node.matches(':disabled') && !node.closest('[aria-disabled="true"],[aria-busy="true"],[inert]');
  const checked = node => node?.checked === true || node?.getAttribute('aria-checked') === 'true';
  const key = row => JSON.stringify([row.transferId, row.sku, row.fnsku]);
  const signature = rows => JSON.stringify(rows.map(row => [key(row), row.units]).sort((a,b) => a[0].localeCompare(b[0])));
  const pause = () => new Promise(resolve => setTimeout(resolve, 150));
  const yieldSelection = () => new Promise(resolve => setTimeout(resolve, 0));
  const selectionBatchSize = 32;
  function context() {
    if (location.pathname.replace(/\/$/, '') !== '/transshipments/pack') throw new Error('页面已变化，请回到 Pack 后重试。');
    const root = document.getElementById('awui-transshipment-pack-page');
    if (!root) throw new Error('未识别 Pack 订单区域，请刷新页面。');
    const tabs = [...root.querySelectorAll('[role="tab"]')].filter(node => visible(node.parentElement) && (node.checked || node.getAttribute('aria-selected') === 'true'));
    if (tabs.length !== 1) throw new Error('无法确认当前订单页签，请重新选择 Ready to pack 或 Packed。');
    const label = text(tabs[0].parentElement), match = /^(Ready to pack|Packed)\s*\(([\d,]+)\)$/i.exec(label);
    if (!match) throw new Error('无法确认当前页签订单总数，请刷新页面。');
    const fields = [...root.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]),select,[role="combobox"]')].filter(node => visible(node) && !node.closest('[role="dialog"],#sf-pack-by-id'));
    const search = fields.find(node => /search by transshipment/i.test(node.getAttribute('placeholder') || ''));
    if (search?.value?.trim()) throw new Error('请先清空订单搜索，再展开当前日期和时段的订单。');
    const scope = JSON.stringify([location.pathname, text(document.getElementById('awui-masthead-warehouse-dropdown-value')), fields.map(node => node.matches('input,select') ? node.value : text(node))]);
    const packedLabel = [...root.querySelectorAll('[role="tab"]')].filter(node => visible(node.parentElement)).map(node => /^Packed\s*\(([\d,]+)\)$/i.exec(text(node.parentElement))).find(Boolean);
    const packedTotal = packedLabel ? Number(packedLabel[1].replaceAll(',', '')) : null;
    return { root, tab: match[1].toLowerCase(), total: Number(match[2].replaceAll(',', '')), packedTotal, scope, fingerprint: JSON.stringify([scope, label]) };
  }
  const boxSelector = 'input[type="checkbox"],[role="checkbox"]';
  const nativeBoxes = (root, selector) => [...root.querySelectorAll(selector)].filter(node => !node.querySelector(boxSelector));
  function snapshot(root, includeBoxes = false, allowEmpty = false) {
    const tables = [...root.querySelectorAll('table')].filter(table => visible(table) && !table.closest('[role="dialog"]') && ['transshipment id','sku details','msku','content','units'].every(name => [...table.querySelectorAll('thead th')].filter(h => text(h).toLowerCase() === name).length === 1));
    if (!tables.length && allowEmpty) return { rows: [], boxes: [], boxIds: new Map(), count: 0 };
    if (tables.length !== 1) throw new Error('订单表格尚未完整显示，请稍后重试。');
    const table = tables[0], headers = [...table.querySelectorAll('thead th')].map(h => text(h).toLowerCase()), rows = [], carry = [], boxIds = new Map();
    const boxes = nativeBoxes(table, 'tbody input[type="checkbox"],tbody [role="checkbox"]');
    const cellBoxes = new Map();
    if (includeBoxes) for (const box of boxes) {
      const cell = box.closest('td');
      if (!cellBoxes.has(cell)) cellBoxes.set(cell, []);
      cellBoxes.get(cell).push(box);
    }
    // Native multi-SKU transshipments can share a row-spanned ID/checkbox.
    for (const tr of table.querySelectorAll('tbody > tr')) {
      const grid = [], cells = [...tr.querySelectorAll(':scope > td')]; let column = 0;
      if (allowEmpty && cells.length === 1 && cells[0].colSpan === headers.length) continue;
      for (let i = 0; i < headers.length; i++) if (carry[i]?.left) { grid[i] = carry[i].cell; carry[i].left--; }
      for (const cell of cells) {
        while (grid[column]) column++;
        for (let n = 0; n < (cell.colSpan || 1); n++) { grid[column] = cell; if (cell.rowSpan > 1) carry[column] = { cell, left: cell.rowSpan - 1 }; column++; }
      }
      const value = name => text(grid[headers.indexOf(name)]);
      const units = value('units').replaceAll(',', '');
      const row = { transferId: value('transshipment id'), fnsku: value('sku details'), sku: value('msku'), title: value('content'), units: Number(units) };
      if (!row.transferId || !row.sku || !row.fnsku || !/^\d+$/.test(units) || !Number.isSafeInteger(row.units) || row.units < 1) throw new Error('订单行尚未完整或结构变化，已停止。');
      rows.push(row);
      if (includeBoxes) {
        const rowBoxes = new Set(grid.flatMap(cell => cellBoxes.get(cell) || []));
        if (rowBoxes.size !== 1) throw new Error('无法唯一识别订单选择框，已停止。');
        const [box] = rowBoxes;
        if (boxIds.has(box) && boxIds.get(box) !== row.transferId) throw new Error('不同订单共用选择框，已停止。');
        boxIds.set(box, row.transferId);
      }
    }
    if (new Set(rows.map(key)).size !== rows.length) throw new Error('页面存在重复订单行，请刷新后重试，未导出。');
    return { table, rows, boxes, boxIds, count: new Set(rows.map(row => row.transferId)).size };
  }
  function watchTable(root, initial, read) {
    let current = initial, dirty = false;
    const observer = new MutationObserver(() => { dirty = true; });
    const observe = table => {
      if (table) observer.observe(table, {
        subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['colspan', 'rowspan', 'type', 'role'],
      });
    };
    observe(current.table);
    return {
      get() {
        // Checkbox state is read live. Rebuild when the table's data or controls change.
        if (observer.takeRecords().length || dirty || (current.table && !root.contains(current.table))) {
          const next = read();
          if (next.table !== current.table) { observer.disconnect(); observe(next.table); }
          current = next;
          dirty = false;
        }
        return current;
      },
      close: () => observer.disconnect(),
    };
  }
  const moreButton = root => {
    const matches = [...root.querySelectorAll('button,[role="button"]')].filter(node => visible(node) && /^load more$/i.test(text(node)));
    if (matches.length > 1) throw new Error('发现多个 Load More，无法确认加载范围。');
    return matches[0];
  };
  function operation(signal, tab) {
    const initial = context(), deadline = Date.now() + 10 * 60_000;
    if (tab && initial.tab !== tab) throw new Error(tab === 'packed' ? '请先切换到同一日期和时段的 Packed 页签。' : '请先切换到目标日期和时段的 Ready to pack 页签。');
    const guard = () => {
      if (signal.aborted) throw new Error('已取消，本次操作停止。');
      if (Date.now() > deadline) throw new Error('加载全部订单超时，请重试。');
      if (tab && activeDialog()) throw new Error('Seller Flex 弹窗已打开，已停止。');
      const now = context();
      if (now.root !== initial.root || now.fingerprint !== initial.fingerprint) throw new Error('日期、时段、店铺或订单页签/总数已变化，已停止，请重试。');
      return now;
    };
    return { initial, guard };
  }
  async function loadOrders(status, { initial, guard }) {
    let previous = new Map(), clickedAt = 0, progressedAt = Date.now(), absentAt = 0, sawBusy = false;
    for (;;) {
      const { root } = guard(), more = moreButton(root), now = Date.now();
      if (now - progressedAt > 120_000) throw new Error('Load More 长时间未完成或没有新增订单，请重试。');
      if (more) absentAt = 0;
      const busy = root.getAttribute('aria-busy') === 'true' || (more && !enabled(more));
      if (busy) {
        sawBusy = true;
      } else {
        // The count alone cannot prove completeness. Require a settled disappearance.
        absentAt = more ? 0 : absentAt || now;
        const page = snapshot(root, false, initial.total === 0), current = new Map(page.rows.map(row => [key(row), row.units]));
        for (const [id, units] of previous) if (current.get(id) !== units) throw new Error('加载期间订单内容或数量变化，已停止。');
        const advanced = current.size > previous.size;
        previous = current;
        if (advanced) progressedAt = now;
        if (page.rows.length > 10000) throw new Error('本次超过 10,000 条明细，请按时段分批处理。');
        if (page.count > initial.total) throw new Error('已加载订单数与页签总数不一致，已停止。');
        const message = `正在展开订单：${page.count} / ${initial.total} 个订单，${page.rows.length} 条商品明细…`;
        if (status.textContent !== message) status.textContent = message;
        if (!more && now - Math.max(absentAt, progressedAt) >= 1200) {
          if (page.count !== initial.total) throw new Error(`订单未展开完整：已加载 ${page.count} / ${initial.total}，数量不足。`);
          return page;
        }
        // Prefer native readiness; use the old cooldown only when the button shows no load signal.
        if (more && (!clickedAt || sawBusy || advanced || now - clickedAt >= 1000)) {
          clickedAt = now;
          sawBusy = false;
          more.click();
          sawBusy = !enabled(more);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  }
  async function loadAndSelect(status, signal) {
    const work = operation(signal), { initial, guard } = work;
    if (!initial.total) throw new Error('当前页签没有订单可导出。');
    const all = await loadOrders(status, work), frozen = signature(all.rows);
    const readSelection = () => {
      const { root } = guard(), page = snapshot(root);
      if (moreButton(root) || signature(page.rows) !== frozen || page.boxes.length !== all.boxes.length) throw new Error('全选期间订单列表变化，未导出。');
      return page;
    };
    let selected = readSelection();
    if (!selected.boxes.length) throw new Error('未找到订单选择框，未导出。');
    status.textContent = `已展开全部 ${selected.count} 个订单，正在全选并核对…`;
    // Only click unchecked native controls. A partly-selected header must never toggle rows off.
    const header = selected.table.querySelector('thead input[type="checkbox"],thead [role="checkbox"]');
    if (header && enabled(header) && !checked(header)) { header.click(); await pause(); selected = readSelection(); }
    if (selected.boxes.some(box => !checked(box))) {
      const watcher = watchTable(initial.root, selected, readSelection);
      try {
        let clicks = 0;
        for (let index = 0; index < all.boxes.length; index++) {
          const box = watcher.get().boxes[index];
          if (checked(box)) continue;
          if (!enabled(box)) throw new Error('部分订单不可选择，未导出。');
          box.click();
          if (!checked(watcher.get().boxes[index])) { await pause(); guard(); }
          else if (++clicks % selectionBatchSize === 0) { await yieldSelection(); guard(); }
        }
        await pause();
      } finally { watcher.close(); }
    }
    const verify = () => {
      const now = guard(), page = snapshot(now.root);
      if (moreButton(now.root)) throw new Error('Load More 重新出现，订单尚未加载完整，已停止导出。');
      if (signature(page.rows) !== frozen || page.boxes.length !== all.boxes.length || page.boxes.some(box => !checked(box))) throw new Error('订单内容或全选状态变化，已停止导出。');
    };
    verify();
    return { rows: all.rows, verify, matches: rows => signature(rows) === frozen };
  }

  const activeDialog = () => [...document.querySelectorAll('dialog[open],[role="dialog"],[aria-modal="true"]')].find(visible);
  let packed;
  async function checkPacked(status, signal) {
    if (activeDialog()) throw new Error('请先关闭 Seller Flex 弹窗。');
    const work = operation(signal, 'packed');
    const { rows, count } = await loadOrders(status, work);
    packed = { scope: work.initial.scope, count, ids: new Set(rows.map(row => row.transferId)) };
    return count;
  }
  async function selectIds(file, autoPack, status, report, signal) {
    if (activeDialog()) throw new Error('请先关闭 Seller Flex 弹窗。');
    const work = operation(signal, 'ready to pack'), { initial, guard } = work;
    if (!file || !/\.txt$/i.test(file.name) || file.size > 1024 * 1024) throw new Error('请选择 1 MB 以内的 TXT 文件。');
    const lines = (await file.text()).replace(/^\uFEFF/, '').split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
    if (!lines.length || lines.some(line => /[\s\x00-\x1f\x7f\uFFFD]/.test(line))) throw new Error('请使用 UTF-8 TXT，每行填写一个完整的 Transshipment ID。');
    const ids = new Set(lines);
    const counts = { requested: ids.size, selected: 0, missing: null, completed: [] };
    report(counts, '正在核对当前日期和时段。');
    if (ids.size > 10000) throw new Error('TXT 超过 10,000 个 ID，请分批处理。');
    const all = await loadOrders(status, work), frozen = signature(all.rows);
    const completedInScope = packed && packed.scope === initial.scope && packed.count === guard().packedTotal ? packed.ids : new Set();
    const readyIds = new Set(all.rows.map(row => row.transferId));
    const wanted = new Set([...ids].filter(id => readyIds.has(id)));
    counts.completed = [...ids].filter(id => !readyIds.has(id) && completedInScope.has(id));
    counts.missing = ids.size - wanted.size - counts.completed.length;
    report(counts, '正在勾选并核对…');

    const readSelection = () => {
      const now = guard();
      const page = snapshot(now.root, true, initial.total === 0);
      if (moreButton(now.root) || signature(page.rows) !== frozen || page.boxIds.size !== page.boxes.length) throw new Error('订单明细或选择框已变化，已停止。');
      const groups = new Map();
      for (const [box, id] of page.boxIds) {
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(box);
      }
      return { ...page, groups };
    };
    const updateSelected = ({ groups }) => {
      counts.selected = [...wanted].filter(id => groups.get(id)?.every(checked)).length;
    };
    let verified = readSelection();
    const watcher = watchTable(initial.root, verified, readSelection);
    try {
      let clicks = 0;
      for (const id of wanted) {
        verified = watcher.get();
        const size = verified.groups.get(id)?.length;
        if (!size) throw new Error('无法识别目标订单的选择框，已停止。');
        for (let index = 0; index < size; index++) {
          const box = verified.groups.get(id)[index];
          if (checked(box)) continue;
          if (!enabled(box)) throw new Error('部分目标订单不可勾选，已保留当前勾选。');
          box.click();
          const current = watcher.get().groups.get(id);
          if (!checked(current?.[index])) { await pause(); guard(); }
          else if (++clicks % selectionBatchSize === 0) { await yieldSelection(); guard(); }
          verified = watcher.get();
          if (verified.groups.get(id)?.length !== size || !checked(verified.groups.get(id)[index])) throw new Error('部分目标订单勾选未生效，已保留当前勾选。');
        }
      }
      // Native selection state may be reset by a delayed rerender.
      await pause();
      verified = readSelection();
    } finally { watcher.close(); updateSelected(verified); }
    if (counts.selected !== wanted.size) throw new Error('目标订单的勾选状态已变化，已保留当前勾选。');
    const extra = [...verified.boxIds].some(([box, id]) => checked(box) && !wanted.has(id));
    const finish = message => report(counts, message);
    if (extra) return finish('存在 TXT 之外的额外勾选，请人工核对。');
    if (!autoPack || !wanted.size || counts.missing || counts.completed.length) return finish('勾选完成，请核对结果。');

    const native = [...guard().root.querySelectorAll('button,[role="button"]')].filter(node => visible(node) && !node.closest('[role="dialog"],#sf-pack-by-id') && text(node) === 'Pack');
    if (native.length !== 1 || !enabled(native[0])) throw new Error('未找到唯一可用的原生 Pack 按钮，已保留当前勾选。');
    native[0].click();
    finish('已点击 Seller Flex 的 Pack，请查看页面。');
    for (let index = 0; index < 12; index++) {
      if (activeDialog()) return finish('Seller Flex 已打开弹窗，请核对后继续。');
      await pause();
    }
  }
  globalThis.SellerFlexPackAll = Object.freeze({ loadAndSelect, checkPacked, selectIds });
})();
