import {
  type ConnectionBindings,
  credentialEditing,
  openCredential,
  sealCredential,
} from '../connections/credentials'
import { PublicError } from '../contracts/errors'
import { budgetDay, captainConnection, connectionChanged, requestBudget } from './connection'
import type { CaptainStoreContext } from './sales'

const channelScope = (revision: string, id: number) => 'captainbi/channel/' + revision + '/' + id

export async function captainStatus(env: ConnectionBindings) {
  const [connection, usage, stores] = await Promise.all([
    env.DB.prepare(
      'SELECT last_auth_at AS lastAuthAt,last_discovered_at AS lastDiscoveredAt FROM captainbi_connection WHERE singleton=1',
    ).first<{ lastAuthAt: string | null; lastDiscoveredAt: string | null }>(),
    env.DB.prepare('SELECT attempts FROM captainbi_usage WHERE day=?')
      .bind(budgetDay())
      .first<{ attempts: number }>(),
    env.DB.prepare(`SELECT s.id,s.title,s.seller,s.country,s.currency,s.active,s.automatic,
      s.auto_error AS autoError,s.last_auto_day AS lastAutoDay,
      EXISTS(SELECT 1 FROM title_audit_store a WHERE a.singleton=1 AND a.seller=s.seller AND s.country='US') AS overlap
      FROM captainbi_stores s JOIN captainbi_connection c ON c.nonce=s.revision
      ORDER BY s.active DESC,s.title,s.id`).all<{
      id: number
      title: string
      seller: string
      country: string
      currency: string
      active: number
      automatic: number
      overlap: number
      autoError: string | null
      lastAutoDay: string | null
    }>(),
  ])
  return {
    configured: !!connection,
    credentialEditing: credentialEditing(env),
    lastAuthAt: connection?.lastAuthAt ?? null,
    lastDiscoveredAt: connection?.lastDiscoveredAt ?? null,
    usedToday: usage?.attempts ?? 0,
    dailyLimit: requestBudget(env),
    stores: stores.results.map((s) => ({
      ...s,
      active: !!s.active,
      automatic: !!s.automatic,
      overlap: !!s.overlap,
    })),
  }
}

type Discovered = {
  id: number
  seller: string
  siteId: number
  title: string
  country: string
  currency: string
  active: number
  hash: string
  nonce: string
  ciphertext: string
}

// Publish only a complete directory. A new scan or a credential change fences older network responses.
export async function discoverCaptainStores(env: ConnectionBindings) {
  const { client, revision } = await captainConnection(env)
  const claim =
    await env.DB.prepare(`UPDATE captainbi_connection SET discovery_attempt=discovery_attempt+1
    WHERE nonce=? RETURNING discovery_attempt AS attempt`)
      .bind(revision)
      .first<{ attempt: number }>()
  if (!claim) throw connectionChanged()
  const { attempt } = claim
  const sites = new Map((await client.sites()).map((site) => [site.siteId, site]))
  const rows: Discovered[] = []
  const ids = new Set<number>()
  for (let page = 1; ; page++) {
    const channels = await client.channels(page)
    for (const channel of channels) {
      if (ids.has(channel.id))
        throw new PublicError(
          'CAPTAINBI_DIRECTORY_INVALID',
          '船长店铺分页出现重复，请重新发现店铺。',
          502,
          'captainbi',
        )
      ids.add(channel.id)
      const site = sites.get(channel.siteId)
      if (!site)
        throw new PublicError(
          'CAPTAINBI_DIRECTORY_INVALID',
          '船长店铺对应的站点资料不完整。',
          502,
          'captainbi',
        )
      const keyBytes = new TextEncoder().encode(channel.openChannelId)
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', keyBytes))
      const box = await sealCredential(env, channelScope(revision, channel.id), channel.openChannelId)
      rows.push({
        id: channel.id,
        seller: channel.seller,
        siteId: channel.siteId,
        title: channel.title,
        country: site.country.toUpperCase(),
        currency: site.currency.toUpperCase(),
        active: Number(channel.active),
        hash: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join(''),
        ...box,
      })
    }
    if (channels.length < 100) break
  }
  const statements: D1PreparedStatement[] = []
  for (let offset = 0; offset < rows.length; offset += 50) {
    statements.push(
      env.DB.prepare(`INSERT INTO captainbi_stores
      (revision,id,seller,site_id,title,country,currency,active,channel_hash,channel_nonce,channel_ciphertext,discovery_attempt)
      SELECT c.nonce,j.value->>'$.id',j.value->>'$.seller',j.value->>'$.siteId',j.value->>'$.title',j.value->>'$.country',
        j.value->>'$.currency',j.value->>'$.active',j.value->>'$.hash',j.value->>'$.nonce',j.value->>'$.ciphertext',c.discovery_attempt
      FROM captainbi_connection c,json_each(?) j WHERE c.nonce=? AND c.discovery_attempt=?
      ON CONFLICT(revision,id) DO UPDATE SET seller=excluded.seller,site_id=excluded.site_id,title=excluded.title,
        country=excluded.country,currency=excluded.currency,active=excluded.active,channel_hash=excluded.channel_hash,
        channel_nonce=excluded.channel_nonce,channel_ciphertext=excluded.channel_ciphertext,discovery_attempt=excluded.discovery_attempt,
        automatic=CASE WHEN excluded.active=1 AND excluded.seller=seller AND excluded.site_id=site_id
          AND excluded.channel_hash=channel_hash AND excluded.country='US' AND excluded.currency='USD' THEN automatic ELSE 0 END`).bind(
        JSON.stringify(rows.slice(offset, offset + 50)),
        revision,
        attempt,
      ),
    )
  }
  const checkedAt = new Date().toISOString()
  statements.push(
    env.DB.prepare(`UPDATE captainbi_stores SET active=0,automatic=0 WHERE revision=? AND discovery_attempt<>?
      AND EXISTS(SELECT 1 FROM captainbi_connection WHERE nonce=? AND discovery_attempt=?)`).bind(
      revision,
      attempt,
      revision,
      attempt,
    ),
    env.DB.prepare(
      'UPDATE captainbi_connection SET last_discovered_at=? WHERE nonce=? AND discovery_attempt=?',
    ).bind(checkedAt, revision, attempt),
  )
  const results = await env.DB.batch(statements)
  if (!results.at(-1)?.meta.changes) throw connectionChanged()
  return { stores: rows.length, checkedAt }
}

export async function authorizedCaptainStore(
  env: ConnectionBindings,
  id: number,
): Promise<CaptainStoreContext> {
  const row =
    await env.DB.prepare(`SELECT s.revision,s.id,s.seller,s.site_id AS siteId,s.country,s.currency,
    s.channel_nonce AS nonce,s.channel_ciphertext AS ciphertext FROM captainbi_stores s
    JOIN captainbi_connection c ON c.nonce=s.revision
    WHERE s.id=? AND s.active=1 AND s.country='US' AND s.currency='USD'`)
      .bind(id)
      .first<Omit<CaptainStoreContext, 'openChannelId'> & { nonce: string; ciphertext: string }>()
  if (!row)
    throw new PublicError(
      'CAPTAINBI_STORE_UNAVAILABLE',
      '未找到已授权的美国站美元店铺。',
      404,
      'captainbi',
    )
  const { nonce, ciphertext, ...store } = row
  return {
    ...store,
    openChannelId: await openCredential(env, channelScope(row.revision, id), { nonce, ciphertext }),
  }
}

export async function setCaptainAutomatic(env: ConnectionBindings, id: number, enabled: boolean) {
  const result =
    await env.DB.prepare(`UPDATE captainbi_stores SET automatic=?,auto_error=NULL WHERE id=? AND active=1
    AND country='US' AND currency='USD' AND revision=(SELECT nonce FROM captainbi_connection WHERE singleton=1)`)
      .bind(Number(enabled), id)
      .run()
  if (!result.meta.changes) throw connectionChanged()
}
