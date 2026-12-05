import { Hono } from 'hono'
import { expect, it } from 'vitest'
import type { Actor } from '../../apps/api/src/access'
import type { AppEnv } from '../../apps/api/src/bindings'
import { PublicError } from '../../packages/contracts/errors'
import { monthlyCostRoutes } from '../../packages/product-data/monthly-cost-routes'
import { investigationFixture } from './assistant-run-fixture'

const row = {
  store: ' u2 ',
  month: '2026-06',
  sku: ' sku-01 ',
  productCode: 'product',
  purchasePrice: 3.123456,
  unitFreight: 0,
  currency: 'cny',
  revision: null,
  tax: 'inclusive',
  source: '登记',
}

function setup(
  role: Actor['role'] = 'admin',
  beforeImportWrite?: (db: ReturnType<typeof investigationFixture>['db']) => void,
) {
  const { db, env } = investigationFixture()
  db.exec("INSERT INTO title_audit_store(singleton,seller) VALUES(1,'SELLER-A')")
  db.exec(`INSERT INTO order_sorting_assets VALUES('attributes','a','attributes','a','a',1),('template','t','template','t','t',1);
    INSERT INTO order_sorting_config VALUES(1,1,'[[null,null,"PRODUCT","SKU-01","Product"],[null,null,"NEXT","NEXT-01","Next"]]','attributes','template',1);
    INSERT INTO product_sales_products(seller,marketplace,code,name) VALUES('SELLER-A','ATVPDKIKX0DER','PRODUCT','Product'),('SELLER-A','ATVPDKIKX0DER','NEXT','Next');
    INSERT INTO product_sales_sku_links VALUES('SELLER-A','ATVPDKIKX0DER','sku','ALIAS-1','PRODUCT')`)
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('actor', { id: 'alice', role, username: 'alice', email: '', local: false, position: null })
    await next()
  })
  app.onError((error) => {
    if (error instanceof PublicError)
      return Response.json({ code: error.code }, { status: error.status })
    throw error
  })
  app.route('/monthly-costs', monthlyCostRoutes)
  const request = (path: string, body: unknown) =>
    app.request(
      '/monthly-costs' + path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      {
        ...env,
        DB: {
          ...env.DB,
          prepare(sql: string) {
            if (
              sql.startsWith('WITH payload') &&
              sql.includes('INSERT INTO product_monthly_cost_revisions')
            )
              beforeImportWrite?.(db)
            return env.DB.prepare(sql)
          },
        },
      } as AppEnv['Bindings'],
    )
  return { db, request }
}

it('loads a registered month by exact SKU and preserves zero and missing amounts', async () => {
  const { db, request } = setup()
  try {
    const saved = await request('', row)
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({
      sku: 'SKU-01',
      productCode: 'PRODUCT',
      purchasePrice: 3.123456,
      unitFreight: 0,
      currency: 'CNY',
      revision: 1,
      source: '登记',
      tax: 'inclusive',
    })
    const lookup = (store: string, month: string) =>
      request('/lookup', { store, month, skus: ['sku-01', 'sku-02', 'SKU-01'] })
    expect(await (await lookup('U2', row.month)).json()).toMatchObject({
      rows: [
        { sku: 'SKU-01', purchasePrice: 3.123456, unitFreight: 0, revision: 1 },
        { sku: 'SKU-02', purchasePrice: null, unitFreight: null, revision: null },
      ],
    })
    for (const [store, month] of [
      ['U4', row.month],
      ['U2', '2026-07'],
    ]) {
      expect(await (await lookup(store, month)).json()).toMatchObject({
        rows: [{ revision: null }, { revision: null }],
      })
    }
    db.exec("UPDATE title_audit_store SET seller='SELLER-B'")
    expect(await (await lookup('U2', row.month)).json()).toMatchObject({
      rows: [{ revision: null }, { revision: null }],
    })
  } finally {
    db.close()
  }
})

it('rejects stale changes and discovers only the current product association', async () => {
  const { db, request } = setup()
  try {
    expect((await request('', row)).status).toBe(200)
    expect(
      (await request('', { ...row, revision: 1, productCode: 'other-product', unitFreight: null }))
        .status,
    ).toBe(200)
    expect((await request('', { ...row, revision: 1, purchasePrice: 99 })).status).toBe(409)
    expect((await request('', { ...row, sku: 'missing-sku', revision: 12 })).status).toBe(409)
    const byProduct = (productCodes: string[]) =>
      request('/by-products', { store: 'U2', month: row.month, productCodes })
    expect(await (await byProduct(['product'])).json()).toEqual({ rows: [] })
    expect(await (await byProduct(['other-product'])).json()).toMatchObject({
      rows: [{ sku: 'SKU-01', productCode: 'OTHER-PRODUCT', revision: 2, unitFreight: null }],
    })
    expect(
      db
        .prepare(
          'SELECT revision,unit_freight_micros FROM product_monthly_cost_revisions ORDER BY revision',
        )
        .all(),
    ).toEqual([
      { revision: 1, unit_freight_micros: 0 },
      { revision: 2, unit_freight_micros: null },
    ])
  } finally {
    db.close()
  }
})

it('rejects invalid months, units and unauthorized access', async () => {
  const { db, request } = setup()
  const operator = setup('operator')
  try {
    expect((await request('', { ...row, month: '2026-13' })).status).toBe(400)
    expect((await request('', { ...row, purchasePrice: -1 })).status).toBe(400)
    expect((await request('', { ...row, purchasePrice: 3.1234567 })).status).toBe(400)
    expect((await operator.request('', row)).status).toBe(403)
    expect(
      (await operator.request('/lookup', { store: 'U2', month: row.month, skus: [row.sku] })).status,
    ).toBe(403)
  } finally {
    db.close()
    operator.db.close()
  }
})

const imported = {
  row: 2,
  store: ' u2 ',
  month: '2026-06',
  sku: ' sku-01 ',
  purchasePrice: null,
  unitFreight: 0,
}
const importedAlias = { ...imported, row: 3, sku: 'alias-1', purchasePrice: 5.25, unitFreight: null }
const sheet = (rows: unknown[]) => ({ fileName: '商品管理表.xlsx', rows })

it('previews and imports an edited amount without losing the existing amount, tax basis or SKU linkage', async () => {
  const { db, request } = setup()
  try {
    expect((await request('', { ...row, unitFreight: 7 })).status).toBe(200)
    const result = await request('/import-preview', sheet([imported, importedAlias]))
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({
      rows: [
        {
          row: 2,
          store: 'U2',
          month: row.month,
          sku: 'SKU-01',
          productCode: 'PRODUCT',
          purchasePrice: 3.123456,
          unitFreight: 0,
          currency: 'CNY',
          revision: 1,
          status: 'update',
          previous: { unitFreight: 7 },
        },
        {
          row: 3,
          store: 'U2',
          month: row.month,
          sku: 'ALIAS-1',
          productCode: 'PRODUCT',
          purchasePrice: 5.25,
          unitFreight: null,
          currency: 'CNY',
          revision: null,
          status: 'create',
        },
      ],
    })
    const importRows = (first: number, second: number | null) =>
      request(
        '/import',
        sheet([
          { ...imported, revision: first },
          { ...importedAlias, revision: second },
        ]),
      )
    expect(await (await importRows(1, null)).json()).toEqual({ inserted: 1, updated: 1, unchanged: 0 })
    expect(await (await importRows(2, 1)).json()).toEqual({ inserted: 0, updated: 0, unchanged: 2 })
    expect(
      await (await request('/lookup', { store: 'U2', month: row.month, skus: ['SKU-01'] })).json(),
    ).toMatchObject({
      rows: [
        {
          purchasePrice: 3.123456,
          unitFreight: 0,
          tax: 'inclusive',
          source: '商品管理表.xlsx',
          revision: 2,
        },
      ],
    })
  } finally {
    db.close()
  }
})

it('reports duplicate normalized keys, unknown SKUs, unknown product codes and incompatible currency changes', async () => {
  const { db, request } = setup()
  try {
    expect((await request('', row)).status).toBe(200)
    const reply = await request(
      '/import-preview',
      sheet([
        importedAlias,
        { ...importedAlias, row: 4, sku: ' ALIAS-1 ' },
        { ...importedAlias, row: 5, sku: 'unmapped' },
        { ...importedAlias, row: 6, sku: 'unmapped-2', productCode: 'not-a-product' },
        { ...imported, row: 7, currency: 'USD' },
        { ...importedAlias, row: 8, sku: 'manual-sku', productCode: 'product' },
      ]),
    )
    expect(reply.status).toBe(200)
    expect(await reply.json()).toMatchObject({
      rows: [
        { row: 3, status: 'error', message: expect.stringContaining('重复') },
        { row: 4, status: 'error', message: expect.stringContaining('重复') },
        { row: 5, status: 'error', message: expect.stringContaining('SKU') },
        { row: 6, status: 'error', message: expect.stringContaining('产品代码') },
        { row: 7, status: 'error', message: expect.stringContaining('币种') },
        { row: 8, status: 'create', productCode: 'PRODUCT' },
      ],
    })
  } finally {
    db.close()
  }
})

it('rejects the whole import when one previewed revision advances', async () => {
  const { db, request } = setup()
  try {
    expect((await request('', row)).status).toBe(200)
    expect((await request('/import-preview', sheet([imported, importedAlias]))).status).toBe(200)
    expect((await request('', { ...row, revision: 1, purchasePrice: 290 })).status).toBe(200)
    const rejected = await request(
      '/import',
      sheet([
        { ...imported, revision: 1 },
        { ...importedAlias, revision: null },
      ]),
    )
    expect(rejected.status).toBe(409)
    expect(
      await (
        await request('/lookup', { store: 'U2', month: row.month, skus: ['SKU-01', 'ALIAS-1'] })
      ).json(),
    ).toMatchObject({ rows: [{ purchasePrice: 290, revision: 2 }, { revision: null }] })
  } finally {
    db.close()
  }
})

it('protects the reviewed product association and rejects explicit reassignment', async () => {
  const { db, request } = setup()
  try {
    expect((await request('', row)).status).toBe(200)
    const preview = await request(
      '/import-preview',
      sheet([
        { ...imported, productCode: 'NEXT' },
        { ...importedAlias, productCode: 'NEXT' },
      ]),
    )
    expect(await preview.json()).toMatchObject({
      rows: [
        { status: 'error', message: expect.stringContaining('不一致') },
        { status: 'error', message: expect.stringContaining('不一致') },
      ],
    })
    expect(await (await request('/import-preview', sheet([importedAlias]))).json()).toMatchObject({
      rows: [{ productCode: 'PRODUCT', status: 'create' }],
    })
    db.exec("UPDATE product_sales_sku_links SET product_code='NEXT' WHERE pattern='ALIAS-1'")
    expect(
      (
        await request(
          '/import',
          sheet([{ ...importedAlias, revision: null, expectedProductCode: 'PRODUCT' }]),
        )
      ).status,
    ).toBe(409)
    expect(
      db
        .prepare("SELECT COUNT(*) AS total FROM product_monthly_cost_revisions WHERE sku='ALIAS-1'")
        .get(),
    ).toEqual({ total: 0 })
  } finally {
    db.close()
  }
})

it('checks expected revisions again in the write statement, so a late edit aborts all rows', async () => {
  const { db, request } = setup('admin', (db) => {
    db.exec(`INSERT INTO product_monthly_cost_revisions
      SELECT seller,marketplace,store,month,sku,2,product_code,99000000,3,currency,tax_basis,source,updated_by,updated_at
      FROM product_monthly_cost_revisions WHERE sku='SKU-01' AND revision=1`)
  })
  try {
    expect((await request('', row)).status).toBe(200)
    const rejected = await request(
      '/import',
      sheet([
        { ...imported, unitFreight: 7, revision: 1 },
        { ...importedAlias, revision: null },
      ]),
    )
    expect(rejected.status).toBe(409)
    expect(
      await (
        await request('/lookup', { store: 'U2', month: row.month, skus: ['SKU-01', 'ALIAS-1'] })
      ).json(),
    ).toMatchObject({ rows: [{ purchasePrice: 99, revision: 2 }, { revision: null }] })
  } finally {
    db.close()
  }
})

it('previews and writes all 5000 rows within the upload limit', async () => {
  const { db, request } = setup()
  try {
    const input = Array.from({ length: 5000 }, (_, index) => ({
      ...importedAlias,
      row: index + 2,
      sku: `PRODUCT-BATCH-${index}`,
    }))
    const preview = await request('/import-preview', sheet(input))
    expect(preview.status).toBe(200)
    const { rows } = (await preview.json()) as {
      rows: { status: string; productCode: string; revision: number | null }[]
    }
    expect(rows).toHaveLength(5000)
    expect(
      rows.every(({ status, productCode }) => status === 'create' && productCode === 'PRODUCT'),
    ).toBe(true)
    const commit = await request(
      '/import',
      sheet(
        input.map((entry, index) => ({
          ...entry,
          revision: rows[index].revision,
          expectedProductCode: rows[index].productCode,
        })),
      ),
    )
    expect(commit.status).toBe(200)
    expect(await commit.json()).toEqual({ inserted: 5000, updated: 0, unchanged: 0 })
  } finally {
    db.close()
  }
})
