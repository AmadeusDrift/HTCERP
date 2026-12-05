import { existsSync, readFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
import { expect, it } from 'vitest'

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const executablePath = process.env.PLAYWRIGHT_BROWSER_PATH ?? (existsSync(edge) ? edge : undefined)
const dir = new URL('../../extensions/sellerflex-inventory/', import.meta.url)
const source = (name: string) =>
  existsSync(new URL(name, dir)) ? readFileSync(new URL(name, dir), 'utf8') : ''
async function setup(page: Page, mode = 'ok') {
  await page.route('https://sellerflex.amazon.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<div id="awui-transshipment-pack-page">
    <input placeholder="Search by transshipment ID" value=""><input id="datepicker-1" value="11/17/2026">
    <div role="combobox" id="select-1">Shipout Time: 4:00 PM</div>
    <span><div>Ready to pack (3)</div><input role="tab" type="radio" value="READY_TO_PACK" checked></span>
    <span><div>Packed (640)</div><input role="tab" type="radio" value="PACKED"></span>
    <button id="export" disabled>Download &amp; print all transshipments</button><button id="pack">Pack</button>
    <table><thead><tr><th><input id="select-all" type="checkbox"></th><th>Transshipment ID</th><th>SKU details</th><th>MSKU</th><th>Content</th><th>Units</th></tr></thead><tbody></tbody></table><button id="more">Load More</button></div>`,
    }),
  )
  await page.goto('https://sellerflex.amazon.com/transshipments/pack')
  await page.evaluate((mode) => {
    const test = {
      more: 0,
      moreTimes: [] as number[],
      exports: 0,
      packed: 0,
      confirmed: 0,
      messages: [] as any[],
      mode,
    }
    ;(window as any).allTest = test
    const root = document.getElementById('awui-transshipment-pack-page')!,
      tbody = root.querySelector('tbody')!
    const row = (n: number) =>
      `<tr><td><input type="checkbox" ${n === 1 ? 'checked' : ''}></td><td>TR${n}</td><td>FN${n}</td><td>SKU${n}</td><td>Product ${n}</td><td>${n}</td></tr>`
    tbody.innerHTML = row(1)
    root.addEventListener('change', () => {
      ;(document.getElementById('export') as HTMLButtonElement).disabled =
        !root.querySelector('tbody input:checked')
    })
    document.getElementById('select-all')!.addEventListener('change', (event) => {
      for (const c of root.querySelectorAll<HTMLInputElement>('tbody input'))
        c.checked = (event.target as HTMLInputElement).checked
    })
    document.getElementById('more')!.addEventListener('click', () => {
      test.more++
      test.moreTimes.push(performance.now())
      const more = document.getElementById('more') as HTMLButtonElement
      more.disabled = true
      if (mode === 'stall') return
      setTimeout(() => {
        if (mode === 'filter-change')
          (document.getElementById('datepicker-1') as HTMLInputElement).value = '11/18/2026'
        if (mode === 'count-change')
          root.querySelector('[role="tab"]')!.previousElementSibling!.textContent = 'Ready to pack (4)'
        if (test.more <= 2) tbody.insertAdjacentHTML('beforeend', row(test.more + 1))
        if (
          mode === 'partial' ||
          (test.more === 2 && mode !== 'retained-more') ||
          (mode === 'retained-more' && test.more === 4)
        )
          more.remove()
        else more.disabled = false
      }, 60)
    })
    document.getElementById('pack')!.addEventListener('click', () => {
      test.packed++
      const modal = document.createElement('div')
      modal.setAttribute('role', 'dialog')
      modal.innerHTML = '<h2>Confirm Pack</h2><button id="native-confirm">Pack</button>'
      document.body.appendChild(modal)
      modal.querySelector('button')!.addEventListener('click', () => test.confirmed++)
    })
    document.getElementById('export')!.addEventListener('click', () => {
      test.exports++
      const selected = [...root.querySelectorAll<HTMLTableRowElement>('tbody tr')].filter(
        (r) => r.querySelector<HTMLInputElement>('input')!.checked,
      )
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      dialog.innerHTML =
        '<h2>Order List</h2><button id="native-xlsx">Download order list</button><table><thead><tr><th>Product title</th><th>SKU</th><th>FNSKU</th><th>Transfer Id</th><th>Units</th></tr></thead><tbody>' +
        selected
          .map((r, i) => {
            const cells = [...r.querySelectorAll('td')].map((c) => c.textContent)
            return `<tr><td>${cells[4]}</td><td>${mode === 'wrong-dialog' && i === 0 ? 'WRONG' : cells[3]}</td><td>${cells[2]}</td><td>${cells[1]}</td><td>${cells[5]}</td></tr>`
          })
          .join('') +
        '</tbody></table>'
      root.appendChild(dialog)
      document.getElementById('native-xlsx')!.addEventListener('click', () => {
        const a = document.createElement('a')
        a.download = 'transshipment-order-list-2026-11-17.xlsx'
        a.href = 'data:application/octet-stream;base64,' + btoa('PK\x03\x04all-orders')
        a.click()
      })
    })
    ;(window as any).chrome = {
      runtime: {
        sendMessage: async (message: any) => {
          test.messages.push(message)
          if (message.operation === 'resume') return { ok: true, value: null }
          return {
            ok: true,
            value: {
              batch: {
                id: 'all-batch',
                labelSource: 'AMAZON_API',
                labelGroups: [{ group: 'Group', ready: true }],
                state: 'READY',
                totalRows: 3,
                newRows: 3,
                skippedRows: 0,
                conflicts: [],
              },
            },
          }
        },
      },
    }
  }, mode)
  for (const file of ['pack-export-main.js', 'pack-all.js', 'pack-content.js'])
    if (source(file)) await page.addScriptTag({ content: source(file) })
}
it.each(['ok', 'retained-more'])(
  'loads every native page (%s), selects all rows, validates the dialog and automatically uploads exactly once',
  async (mode) => {
    const browser = await chromium.launch({ executablePath, headless: true })
    try {
      const page = await browser.newPage()
      await setup(page, mode)
      expect(await page.locator('#sf-pack-all').count()).toBe(1)
      await page.locator('#sf-pack-all').click()
      await page.evaluate(() =>
        document
          .getElementById('sf-pack-all')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true })),
      )
      await page.waitForFunction(
        () => !(document.querySelector('#sf-pack-all') as HTMLButtonElement).disabled,
      )
      expect(await page.locator('#sf-pack-all-status').innerText()).toContain('订单 3 行')
      const state = await page.evaluate(() => ({
        ...(window as any).allTest,
        checked: [
          ...document.querySelectorAll<HTMLInputElement>(
            '#awui-transshipment-pack-page > table tbody input',
          ),
        ].every((c) => c.checked),
      }))
      expect(state.more).toBe(mode === 'retained-more' ? 4 : 2)
      expect(state.exports).toBe(1)
      expect(state.packed).toBe(0)
      expect(state.checked).toBe(true)
      for (let i = 1; i < state.moreTimes.length; i++)
        expect(state.moreTimes[i] - state.moreTimes[i - 1]).toBeLessThan(900)
      expect(await page.locator('#more').count()).toBe(0)
      const sent = state.messages.filter((m: any) => m.operation === 'enqueue')
      expect(sent).toHaveLength(1)
      expect(sent[0].input.rows.map((r: any) => [r.transferId, r.sku, r.units])).toEqual([
        ['TR1', 'SKU1', 1],
        ['TR2', 'SKU2', 2],
        ['TR3', 'SKU3', 3],
      ])
      expect(await page.locator('#sf-pack-all-status').innerText()).toContain('订单 3 行')
    } finally {
      await browser.close()
    }
  },
  20000,
)

it.each([
  {
    ids: '\ufeffTR2\r\nTR2\r\n',
    auto: false,
    preselected: false,
    checked: ['TR2'],
    packed: 0,
    status: /应选 1.*已选 1.*未匹配 0/,
  },
  {
    ids: 'TR2\nTR20',
    auto: true,
    preselected: false,
    checked: ['TR2'],
    packed: 0,
    status: /应选 2.*已选 1.*未匹配 1/,
  },
  { ids: 'TR2', auto: true, preselected: true, checked: ['TR1', 'TR2'], packed: 0, status: /额外勾选/ },
  {
    ids: 'TR2\nTR3',
    auto: true,
    preselected: false,
    checked: ['TR2', 'TR3'],
    packed: 1,
    status: /已打开弹窗，请核对后继续/,
  },
])(
  'checks exact TXT IDs and gates the native Pack action (%j)',
  async ({ ids, auto, preselected, checked, packed, status }) => {
    const browser = await chromium.launch({ executablePath, headless: true })
    try {
      const page = await browser.newPage()
      await setup(page)
      await page.evaluate((preselected) => {
        document.querySelector<HTMLInputElement>('tbody input')!.checked = preselected
      }, preselected)
      await page
        .locator('#sf-pack-by-id-file')
        .setInputFiles({ name: 'factory.txt', mimeType: 'text/plain', buffer: Buffer.from(ids) })
      if (auto) await page.locator('#sf-pack-by-id-auto').check()
      await page.locator('#sf-pack-by-id-start').click()
      await page.waitForFunction(
        () => !(document.querySelector('#sf-pack-by-id-start') as HTMLButtonElement).disabled,
      )
      expect(await page.locator('#sf-pack-by-id-status').innerText()).toMatch(status)
      const state = await page.evaluate(() => ({
        ...(window as any).allTest,
        checked: Array.from(
          document.querySelectorAll<HTMLInputElement>('tbody input:checked'),
          (box) => box.closest('tr')?.children[1].textContent,
        ),
      }))
      expect(state.checked).toEqual(checked)
      expect(state.packed).toBe(packed)
      expect(state.confirmed).toBe(0)
      expect(state.exports).toBe(0)
      expect(state.messages).toEqual([])
      if (packed) expect(await page.locator('#native-confirm').isVisible()).toBe(true)
    } finally {
      await browser.close()
    }
  },
  20_000,
)

it('lists only Packed IDs verified for the active date and shipout time', async () => {
  const browser = await chromium.launch({ executablePath, headless: true })
  try {
    const page = await browser.newPage()
    await setup(page)
    await page.evaluate(() => {
      document.getElementById('more')!.remove()
      const root = document.getElementById('awui-transshipment-pack-page')!
      const ready = root.querySelector<HTMLInputElement>('input[value="READY_TO_PACK"]')!
      const packed = root.querySelector<HTMLInputElement>('input[value="PACKED"]')!
      const tbody = root.querySelector('tbody')!
      ready.name = packed.name = 'orders'
      ready.previousElementSibling!.textContent = 'Ready to pack (1)'
      packed.previousElementSibling!.textContent = 'Packed (1)'
      const render = () => {
        tbody.innerHTML = `<tr><td><input type="checkbox"></td><td>${ready.checked ? 'TR1' : 'TR9'}</td><td>FN</td><td>SKU</td><td>Product</td><td>1</td></tr>`
      }
      ready.addEventListener('change', render)
      packed.addEventListener('change', render)
      render()
    })
    await page.locator('input[value="PACKED"]').click()
    const lookup = page.locator('#sf-pack-by-id-check-packed')
    await lookup.click()
    await page.waitForFunction(
      () => !(document.querySelector('#sf-pack-by-id-check-packed') as HTMLButtonElement).disabled,
    )
    expect(await page.locator('#sf-pack-by-id-status').innerText()).toContain('已核对 1 个 Packed 订单')
    await page.locator('input[value="READY_TO_PACK"]').click()
    await page.locator('#sf-pack-by-id-file').setInputFiles({
      name: 'factory.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('TR1\nTR9\nTR99'),
    })
    const select = async () => {
      await page.locator('#sf-pack-by-id-start').click()
      await page.waitForFunction(
        () => !(document.querySelector('#sf-pack-by-id-start') as HTMLButtonElement).disabled,
      )
      return page.locator('#sf-pack-by-id-status').innerText()
    }
    expect(await select()).toMatch(/应选 3.*已选 1.*未匹配 1\n已完成 1 · TR9\n/)
    await page.locator('#datepicker-1').fill('11/18/2026')
    expect(await select()).toMatch(/应选 3.*已选 1.*未匹配 2\n已完成 0\n/)
  } finally {
    await browser.close()
  }
}, 25_000)

it('retains a verified checkbox when another target cannot be selected', async () => {
  const browser = await chromium.launch({ executablePath, headless: true })
  try {
    const page = await browser.newPage()
    await setup(page)
    await page.evaluate(() => {
      const root = document.getElementById('awui-transshipment-pack-page')!
      root.addEventListener('click', (event) => {
        const box = event.target as HTMLInputElement
        if (box.type === 'checkbox' && box.closest('tr')?.children[1].textContent === 'TR3')
          event.preventDefault()
      })
    })
    await page
      .locator('#sf-pack-by-id-file')
      .setInputFiles({ name: 'factory.txt', mimeType: 'text/plain', buffer: Buffer.from('TR2\nTR3') })
    await page.locator('#sf-pack-by-id-auto').check()
    await page.locator('#sf-pack-by-id-start').click()
    await page.waitForFunction(
      () => !(document.querySelector('#sf-pack-by-id-start') as HTMLButtonElement).disabled,
    )
    expect(await page.locator('#sf-pack-by-id-status').innerText()).toMatch(
      /已选 1[\s\S]*已保留当前勾选/,
    )
    expect(await page.locator('tbody tr').filter({ hasText: 'TR2' }).locator('input').isChecked()).toBe(
      true,
    )
    expect(await page.evaluate(() => (window as any).allTest.packed)).toBe(0)
  } finally {
    await browser.close()
  }
}, 20_000)

it.each(['export', 'export-fallback', 'txt', 'changed'])(
  'handles 2,000 Pack rows with bounded full-table reads (%s)',
  async (mode) => {
    const browser = await chromium.launch({ executablePath, headless: true })
    try {
      const total = 2000
      const page = await browser.newPage()
      await setup(page)
      await page.evaluate(
        ({ mode, total }) => {
          const root = document.getElementById('awui-transshipment-pack-page')!
          const table = root.querySelector('table')!
          const tbody = table.tBodies[0]
          const test = (window as any).allTest
          test.scans = 0
          root.querySelector('[role="tab"]')!.previousElementSibling!.textContent =
            `Ready to pack (${total.toLocaleString('en-US')})`
          const more = document.getElementById('more') as HTMLButtonElement
          const next = more.cloneNode(true) as HTMLButtonElement
          more.replaceWith(next)
          if (mode === 'export-fallback') document.getElementById('select-all')!.remove()
          const appendPage = () => {
            const start = tbody.rows.length + 1
            tbody.insertAdjacentHTML(
              'beforeend',
              Array.from({ length: 500 }, (_, i) => {
                const id = start + i
                return `<tr><td><input type="checkbox"></td><td>TR${id}</td><td>FN${id}</td><td>SKU${id}</td><td>Product ${id}</td><td>1</td></tr>`
              }).join(''),
            )
          }
          tbody.replaceChildren()
          appendPage()
          next.addEventListener('click', () => {
            test.more++
            next.disabled = true
            setTimeout(() => {
              appendPage()
              if (tbody.rows.length === total) next.remove()
              else next.disabled = false
            }, 60)
          })
          const query = table.querySelectorAll.bind(table)
          table.querySelectorAll = ((selector: string) => {
            if (selector === 'tbody > tr' && ++test.scans > 80) throw new Error('订单表被反复全量读取')
            return query(selector)
          }) as typeof table.querySelectorAll
          if (mode === 'changed') {
            table.addEventListener('change', () => {
              if (table.querySelectorAll('tbody input:checked').length === 20)
                table.querySelector('tbody tr td:last-child')!.textContent = '2'
            })
          }
          ;(window as any).chrome.runtime.sendMessage = async (message: any) => {
            test.messages.push(message)
            return {
              ok: true,
              value:
                message.operation === 'resume'
                  ? null
                  : {
                      batch: {
                        id: 'large',
                        labelSource: 'AMAZON_API',
                        labelGroups: [],
                        state: 'NO_NEW',
                        totalRows: total,
                        newRows: 0,
                        skippedRows: total,
                        conflicts: [],
                      },
                    },
            }
          }
        },
        { mode, total },
      )
      const byId = !mode.startsWith('export')
      if (byId) {
        const ids = Array.from({ length: total }, (_, i) => `TR${i + 1}`).join('\n')
        await page
          .locator('#sf-pack-by-id-file')
          .setInputFiles({ name: 'large.txt', mimeType: 'text/plain', buffer: Buffer.from(ids) })
        await page.locator('#sf-pack-by-id-auto').check()
      }
      const start = byId ? '#sf-pack-by-id-start' : '#sf-pack-all'
      await page.locator(start).click()
      await page.waitForFunction(
        (selector) => !(document.querySelector(selector) as HTMLButtonElement).disabled,
        start,
      )
      const status = await page
        .locator(byId ? '#sf-pack-by-id-status' : '#sf-pack-all-status')
        .innerText()
      const result = await page.evaluate(() => ({
        scans: (window as any).allTest.scans,
        pagesLoaded: (window as any).allTest.more,
        selected: document.querySelectorAll('#awui-transshipment-pack-page > table tbody input:checked')
          .length,
        packed: (window as any).allTest.packed,
        uploaded: (window as any).allTest.messages.find(
          (message: any) => message.operation === 'enqueue',
        )?.input.rows.length,
      }))
      expect(status).toMatch(
        !byId ? /订单 2000 行/ : mode === 'txt' ? /已选 2000.*未匹配 0/ : /明细.*变化/,
      )
      expect(result).toMatchObject({
        pagesLoaded: 3,
        selected: mode === 'changed' ? 20 : total,
        packed: mode === 'txt' ? 1 : 0,
        uploaded: byId ? undefined : total,
      })
      expect(result.scans).toBeLessThanOrEqual(40)
    } finally {
      await browser.close()
    }
  },
  30_000,
)
it('supports already-loaded multi-SKU orders with row-spanned IDs and styled hidden native checkboxes', async () => {
  const browser = await chromium.launch({ executablePath, headless: true })
  try {
    const page = await browser.newPage()
    await setup(page)
    const result = await page.evaluate(async () => {
      const root = document.getElementById('awui-transshipment-pack-page')!
      root.querySelector('[role="tab"]')!.previousElementSibling!.textContent = 'Ready to pack (1)'
      document.getElementById('more')!.remove()
      root.querySelector('tbody')!.innerHTML =
        '<tr><td rowspan="2"><input type="checkbox" style="display:none"></td><td rowspan="2">TR1</td><td>FN1</td><td>SKU1</td><td>One</td><td>1</td></tr><tr><td>FN2</td><td>SKU2</td><td>Two</td><td>2</td></tr>'
      const loaded = await (window as any).SellerFlexPackAll.loadAndSelect(
        document.getElementById('sf-pack-all-status'),
        new AbortController().signal,
      )
      loaded.verify()
      return {
        rows: loaded.rows,
        more: (window as any).allTest.more,
        checked: root.querySelector<HTMLInputElement>('tbody input')!.checked,
      }
    })
    expect(result.rows.map((r: any) => [r.transferId, r.sku, r.units])).toEqual([
      ['TR1', 'SKU1', 1],
      ['TR1', 'SKU2', 2],
    ])
    expect(result.more).toBe(0)
    expect(result.checked).toBe(true)
  } finally {
    await browser.close()
  }
}, 20000)
it('rechecks main-page quantities after the asynchronous ERP resume before downloading or enqueueing', async () => {
  const browser = await chromium.launch({ executablePath, headless: true })
  try {
    const page = await browser.newPage()
    await setup(page)
    await page.evaluate(() => {
      ;(window as any).chrome.runtime.sendMessage = async (message: any) => {
        ;(window as any).allTest.messages.push(message)
        document.querySelector(
          '#awui-transshipment-pack-page > table tbody tr td:last-child',
        )!.textContent = '9'
        return { ok: true, value: null }
      }
    })
    await page.locator('#sf-pack-all').click()
    await page.waitForFunction(
      () => !(document.querySelector('#sf-pack-all') as HTMLButtonElement).disabled,
    )
    expect(await page.locator('#sf-pack-all-status').innerText()).toContain('变化')
    expect(
      await page.evaluate(() => (window as any).allTest.messages.map((m: any) => m.operation)),
    ).toEqual(['resume'])
  } finally {
    await browser.close()
  }
}, 20000)
it.each(['partial', 'filter-change', 'count-change', 'wrong-dialog'])(
  'stops %s instead of uploading an incomplete or changed selection',
  async (mode) => {
    const browser = await chromium.launch({ executablePath, headless: true })
    try {
      const page = await browser.newPage()
      await setup(page, mode)
      expect(await page.locator('#sf-pack-all').count()).toBe(1)
      await page.locator('#sf-pack-all').click()
      await page.waitForFunction(
        () => !(document.querySelector('#sf-pack-all') as HTMLButtonElement).disabled,
      )
      expect(await page.evaluate(() => (window as any).allTest.messages)).toEqual([])
      expect(await page.locator('#sf-pack-all-status').innerText()).toMatch(/不足|变化|不一致/)
    } finally {
      await browser.close()
    }
  },
  20000,
)
it('cancels a stalled load and never selects, opens exports or sends orders', async () => {
  const browser = await chromium.launch({ executablePath, headless: true })
  try {
    const page = await browser.newPage()
    await setup(page, 'stall')
    expect(await page.locator('#sf-pack-all').count()).toBe(1)
    await page.locator('#sf-pack-all').click()
    await page.locator('#sf-pack-all-cancel').click()
    await page.waitForFunction(
      () => !(document.querySelector('#sf-pack-all') as HTMLButtonElement).disabled,
    )
    expect(await page.locator('#sf-pack-all-status').innerText()).toContain('已取消')
    expect(await page.evaluate(() => (window as any).allTest.exports)).toBe(0)
  } finally {
    await browser.close()
  }
}, 20000)
