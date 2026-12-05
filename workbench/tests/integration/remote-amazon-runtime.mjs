import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { unstable_splitSqlQuery as splitSQL } from 'wrangler'

let outbound = 0
const entry = resolve(process.env.HTC_REMOTE_TEST_BUNDLE ?? '.local/dry-remote-amazon/index.js')
const directory = dirname(entry)
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: [
      { type: 'ESModule', path: entry },
      ...readdirSync(directory)
        .filter((name) => name.endsWith('.mjs'))
        .map((name) => ({ type: 'ESModule', path: resolve(directory, name) })),
    ],
    compatibilityDate: '2026-10-01',
    bindings: { LOCAL_DEVELOPMENT: '1' },
    d1Databases: { DB: 'remote-amazon-test' },
    r2Buckets: { ARCHIVE: 'remote-amazon-test' },
    outboundService: async () => {
      outbound++
      throw Error('Network disabled for isolated Worker')
    },
  }),
)

try {
  const db = await mf.getD1Database('DB')
  for (const file of readdirSync('migrations')
    .filter((value) => value.endsWith('.sql'))
    .sort()) {
    for (const sql of splitSQL(readFileSync('migrations/' + file, 'utf8'))) await db.prepare(sql).run()
  }
  const origin = (await mf.ready).origin
  await db
    .prepare(
      "INSERT INTO captainbi_connection(singleton,nonce,ciphertext) VALUES(1,'fixture','fixture')",
    )
    .run()
  await db
    .prepare(`INSERT INTO captainbi_stores(revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
    VALUES('fixture',6535,'FIXTURESELLER',1,'U4','US','USD',1,'fixture','fixture','fixture',1)`)
    .run()
  const base = '/api/connections/remote-amazon'
  const request = async (path, body, expected = 200) => {
    const response = await fetch(
      origin + base + path,
      body === undefined
        ? undefined
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
    )
    assert.equal(response.status, expected, await response.clone().text())
    return response
  }
  const { code } = await (
    await request('/pair', { seller: 'FIXTURESELLER', marketplace: 'ATVPDKIKX0DER' })
  ).json()
  const run = (script, env = {}) =>
    promisify(execFile)(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        "$ErrorActionPreference='Stop'; . './apps/remote-amazon-win/Collector.ps1'; " + script,
      ],
      { env: { ...process.env, HTC_RUNTIME_ORIGIN: origin, ...env }, timeout: 30_000 },
    )
  const { stdout: pair } = await run(
    `
    $config = @{erp=$env:HTC_RUNTIME_ORIGIN}
    Invoke-CollectorErp $config '/pair' @{code=$env:HTC_RUNTIME_CODE;name='WIN10-FIXTURE'} | ConvertTo-Json -Compress`,
    { HTC_RUNTIME_CODE: code },
  )
  const device = JSON.parse(pair)
  assert.equal(device.seller, 'FIXTURESELLER')
  assert.equal(device.shop, 'U4')
  const { id } = await (await request('/jobs', { deviceId: device.id, kind: 'inventory' })).json()
  assert.equal((await (await request('/jobs/' + id)).json()).status, 'pending')
  const columns =
    'sku fnsku asin product-name condition your-price mfn-listing-exists mfn-fulfillable-quantity afn-listing-exists afn-warehouse-quantity afn-fulfillable-quantity afn-unsellable-quantity afn-reserved-quantity afn-total-quantity per-unit-volume afn-inbound-working-quantity afn-inbound-shipped-quantity afn-inbound-receiving-quantity afn-researching-quantity afn-reserved-future-supply afn-future-supply-buyable afn-fc-transfer-quantity afn-onhand-buyable-quantity store'.split(
      ' ',
    )
  const stockRow = (sku, store) =>
    columns.map((column) => ({ sku, store, 'afn-fulfillable-quantity': '5' })[column] ?? '').join('\t')
  const sample = [
    columns.join('\t'),
    stockRow('SKU-JIT', 'Low-Cost Store'),
    stockRow('MAIN-ONLY', 'MAIN'),
    '',
  ].join('\n')
  await run(
    `
    $config = @{erp=$env:HTC_RUNTIME_ORIGIN;token=$env:HTC_RUNTIME_TOKEN;marketplace='ATVPDKIKX0DER'}
    $job = (Invoke-CollectorErp $config '/work' @{}).job
    if ($job.id -ne $env:HTC_RUNTIME_JOB -or -not (Test-CollectorJobScope $config $job)) { throw 'Unexpected job' }
    $bytes = [Text.Encoding]::UTF8.GetBytes($env:HTC_RUNTIME_REPORT)
    Send-CollectorReport $config $job 'fixture-01' $bytes '2026-10-10T19:00:00.000Z' 'utf-8'
    Send-CollectorReport $config $job 'fixture-01' $bytes '2026-10-10T19:00:00.000Z' 'utf-8'
    if ((Invoke-CollectorErp $config '/work' @{}).job) { throw 'Job was not acknowledged' }`,
    { HTC_RUNTIME_TOKEN: device.token, HTC_RUNTIME_JOB: id, HTC_RUNTIME_REPORT: sample },
  )
  const saved = await (await request('/jobs/' + id)).json()
  assert.equal(saved.status, 'ready')
  assert.equal(saved.seller, 'FIXTURESELLER')
  assert.equal(saved.shop, 'U4')
  assert.equal(await (await request('/jobs/' + id + '/report')).text(), sample)
  await run(
    `Invoke-CollectorErp @{erp=$env:HTC_RUNTIME_ORIGIN;token=$env:HTC_RUNTIME_TOKEN} '/work' @{version=3} | Out-Null`,
    { HTC_RUNTIME_TOKEN: device.token },
  )
  const query = await (await request('/reads', { kind: 'listing', sku: 'SKU-JIT' }, 202)).json()
  const sampleRead = JSON.stringify({
    status: 200,
    body: {
      sku: 'SKU-JIT',
      issues: [
        {
          code: 'FIXTURE-一',
          severity: 'WARNING',
          attributeNames: ['item_name'],
          message: 'projected away',
        },
      ],
    },
  })
  await run(
    `
    $config = @{erp=$env:HTC_RUNTIME_ORIGIN;token=$env:HTC_RUNTIME_TOKEN;marketplace='ATVPDKIKX0DER';shop='U4';seller='FIXTURESELLER'}
    $job = (Invoke-CollectorErp $config '/reads/work' @{}).job
    if ($job.id -ne $env:HTC_RUNTIME_JOB -or -not (Get-CollectorReadUri $config $job)) { throw 'Unexpected read job' }
    if ((Send-CollectorRemoteRead $config $job $env:HTC_RUNTIME_READ) -ne 'ready') { throw 'Read was not committed' }
    if ((Send-CollectorRemoteRead $config $job $env:HTC_RUNTIME_READ) -ne 'ready') { throw 'Read was not idempotent' }`,
    { HTC_RUNTIME_TOKEN: device.token, HTC_RUNTIME_JOB: query.id, HTC_RUNTIME_READ: sampleRead },
  )
  const result = await (await request('/reads/' + query.id)).json()
  assert.deepEqual(result.result, {
    sku: 'SKU-JIT',
    issues: [{ code: 'FIXTURE-一', severity: 'WARNING', attributeNames: ['item_name'] }],
  })
  assert.equal(result.shop, 'U4')
  if (process.env.HTC_U4_RUNTIME_PROTOCOL === '4') {
    const weekly = await fetch(origin + '/api/weekly-feedback?shop=U4')
    assert.equal(weekly.status, 200, await weekly.clone().text())
    assert.equal((await weekly.json()).store.seller, 'FIXTURESELLER')
    await run(
      `Invoke-CollectorErp @{erp=$env:HTC_RUNTIME_ORIGIN;token=$env:HTC_RUNTIME_TOKEN} '/work' @{version=4} | Out-Null`,
      { HTC_RUNTIME_TOKEN: device.token },
    )
    const lookup = await (await request('/reads', { kind: 'image', asin: 'B000000001' }, 202)).json()
    const imageUrl = 'https://m.media-amazon.com/images/I/fixture.png'
    const imageData = JSON.stringify({
      status: 200,
      body: {
        asin: 'B000000001',
        images: [
          { marketplaceId: 'ATVPDKIKX0DER', images: [{ variant: 'MAIN', link: imageUrl, height: 800 }] },
        ],
      },
    })
    await run(
      `$config=@{erp=$env:HTC_RUNTIME_ORIGIN;token=$env:HTC_RUNTIME_TOKEN}; $job=(Invoke-CollectorErp $config '/reads/work' @{}).job; if ($job.id -ne $env:HTC_RUNTIME_JOB) { throw 'Missing image lookup' }; Send-CollectorRemoteRead $config $job $env:HTC_RUNTIME_READ`,
      {
        HTC_RUNTIME_TOKEN: device.token,
        HTC_RUNTIME_JOB: lookup.id,
        HTC_RUNTIME_READ: imageData,
      },
    )
    const file = await (
      await request('/reads', { kind: 'image-file', sourceRead: lookup.id }, 202)
    ).json()
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK5sAAAAASUVORK5CYII='
    await run(
      `$config=@{erp=$env:HTC_RUNTIME_ORIGIN;token=$env:HTC_RUNTIME_TOKEN;marketplace='ATVPDKIKX0DER';shop='U4';seller='FIXTURESELLER'}; $job=(Invoke-CollectorErp $config '/reads/work' @{}).job; if ($job.id -ne $env:HTC_RUNTIME_JOB -or -not (Get-CollectorArtifactUri $config $job)) { throw 'Missing bound artifact task' }; if ((Send-CollectorRemoteArtifact $config $job ([Convert]::FromBase64String($env:HTC_RUNTIME_PNG))) -ne 'ready') { throw 'File rejected' }`,
      {
        HTC_RUNTIME_TOKEN: device.token,
        HTC_RUNTIME_JOB: file.id,
        HTC_RUNTIME_PNG: png,
      },
    )
    const object = await request('/reads/' + file.id + '/file')
    assert.equal(object.headers.get('content-type'), 'image/png')
    assert.equal(Buffer.from(await object.arrayBuffer()).toString('base64'), png)
  }
  const orders = await (
    await request('/jobs', { deviceId: device.id, kind: 'orders', day: '2026-10-10' })
  ).json()
  const fixturePage = JSON.stringify({
    cursor: null,
    page: 1,
    data: {
      orders: [
        {
          orderId: 'test-order',
          programs: ['AMAZON_HAUL'],
          createdTime: '2026-10-10T20:00:00.000Z',
          lastUpdatedTime: '2026-10-10T20:00:00.000Z',
          salesChannel: { marketplaceId: 'ATVPDKIKX0DER' },
          orderItems: [
            { orderItemId: 'test-item', quantityOrdered: 2, product: { sellerSku: 'TEST-JIT' } },
          ],
        },
      ],
    },
  })
  await run(
    `
    $config = @{erp=$env:HTC_RUNTIME_ORIGIN;token=$env:HTC_RUNTIME_TOKEN;marketplace='ATVPDKIKX0DER'}
    if ((Invoke-CollectorErp $config '/work' @{}).job) { throw 'Old client received a created-window task' }
    $job = (Invoke-CollectorErp $config '/work' @{version=2}).job
    if ($job.id -ne $env:HTC_RUNTIME_JOB -or $job.kind -ne 'orders' -or $job.basis -ne 'created') { throw 'Unexpected order job' }
    if ((Send-CollectorOrdersPage $config $job $env:HTC_RUNTIME_ORDER_PAGE) -ne 'ready') { throw 'Order page not committed' }
    if ((Send-CollectorOrdersPage $config $job $env:HTC_RUNTIME_ORDER_PAGE) -ne 'ready') { throw 'Order page not idempotent' }`,
    { HTC_RUNTIME_TOKEN: device.token, HTC_RUNTIME_JOB: orders.id, HTC_RUNTIME_ORDER_PAGE: fixturePage },
  )
  assert.deepEqual(
    await db
      .prepare(`SELECT seller,order_id,item_id,quantity FROM performance_order_lines`)
      .all()
      .then((result) => result.results),
    [{ seller: 'FIXTURESELLER', order_id: 'test-order', item_id: 'test-item', quantity: 2 }],
  )
  assert.equal(outbound, 0)
  const read = async (path) => {
    const response = await fetch(origin + '/api/operations-exports/u4' + path)
    assert.equal(response.status, 200, await response.clone().text())
    return response
  }
  const status = await (await read('/status?day=2026-10-10')).json()
  assert.equal(status.shop, 'U4')
  assert.equal(status.orders.ready, true)
  assert.equal(status.inventory.createdAt, '2026-10-10T19:00:00.000Z')
  assert.match(await (await read('/orders.csv?day=2026-10-10')).text(), /test-order/)
  const csv = await (await read('/inventory.csv')).text()
  assert.match(csv, /SKU-JIT/)
  assert.doesNotMatch(csv, /MAIN-ONLY/)
  const startSync = async () => {
    const response = await fetch(origin + '/api/operations-exports/u4/performance/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(response.status, 202, await response.clone().text())
    return response.json()
  }
  const initial = await startSync()
  assert.deepEqual(await startSync(), initial)
  const u4Sync = async (path, body) => {
    const response = await fetch(origin + '/api/remote-amazon-device' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + device.token },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const initialWork = (await u4Sync('/work', { version: 3 })).job
  assert.equal(initialWork.id, initial.id)
  assert.equal(initialWork.basis, 'created')
  assert.equal((await (await read('/performance')).json()).sync.status, 'queued')
  const today = await (await read('/status')).json()
  const t = today.day + 'T20:00:00.000Z'
  const testOrder = {
    ...JSON.parse(fixturePage).data.orders[0],
    orderId: 'recent-order',
    createdTime: t,
    lastUpdatedTime: t,
  }
  const initialReceipt = await u4Sync('/jobs/' + initial.id + '/orders', {
    page: 1,
    cursor: null,
    data: { orders: [testOrder] },
  })
  assert.equal(initialReceipt.status, 'ready')
  const performance = await (await read('/performance')).json()
  assert.equal(performance.sync.status, 'complete')
  assert.equal(performance.days[0].coverage, 'synced')
  assert.equal(performance.days[0].team.units, 2)
  assert.match(await (await read('/orders.csv')).text(), /recent-order/)
  const skus = await (await read('/performance/skus?q=TEST-JIT')).json()
  assert.equal(skus.items[0].sku, 'TEST-JIT')
  const updated = await startSync()
  assert.notEqual(updated.id, initial.id)
  assert.equal((await u4Sync('/work', { version: 3 })).job.basis, 'updated')
  assert.equal(outbound, 0)
  console.log(
    'Windows PowerShell → HTCERP Worker → D1/R2 roundtrip passed. Worker outbound requests: 0.',
  )
} finally {
  await mf.dispose()
}
