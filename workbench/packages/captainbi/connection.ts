import { z } from 'zod'
import type { Actor } from '../../apps/api/src/access'
import { type ConnectionBindings, openCredential, sealCredential } from '../connections/credentials'
import { PublicError } from '../contracts/errors'
import { CaptainClient } from './client'

const credentialText = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[!-~]+$/)
const credentialsSchema = z.strictObject({
  CAPTAINBI_APP_ID: credentialText,
  CAPTAINBI_APP_SECRET: credentialText,
})

export function connectionChanged() {
  return new PublicError('CONFLICT', '船长连接或店铺授权已变更，请刷新后重试。', 409, 'captainbi')
}

function blankVault() {
  return new PublicError(
    'CREDENTIAL_STORE_UNAVAILABLE',
    '无法解密船长连接，请检查工作台凭据配置。',
    503,
    'captainbi',
  )
}

export function requestBudget(env: ConnectionBindings) {
  const limit = Number(env.CAPTAINBI_DAILY_LIMIT ?? 100)
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : 100
}

export function budgetDay(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10)
}

async function reserveRequest(env: ConnectionBindings, revision: string) {
  const limit = requestBudget(env)
  const result = await env.DB.prepare(`
    INSERT INTO captainbi_usage(day,attempts)
    SELECT ?,1 WHERE ?>0 AND EXISTS(SELECT 1 FROM captainbi_connection WHERE nonce=?)
    ON CONFLICT(day) DO UPDATE SET attempts=attempts+1 WHERE attempts<?`)
    .bind(budgetDay(), limit, revision, limit)
    .run()
  if (result.meta.changes) return
  const current = await env.DB.prepare(
    'SELECT nonce FROM captainbi_connection WHERE singleton=1',
  ).first<{ nonce: string }>()
  if (current?.nonce !== revision) throw connectionChanged()
  const reset = Date.parse(budgetDay() + 'T16:00:00Z')
  throw new PublicError(
    'CAPTAINBI_DAILY_LIMIT',
    '已达到工作台设置的船长每日请求上限。',
    429,
    'captainbi',
    true,
    Math.max(1, Math.ceil((reset - Date.now()) / 1000)),
  )
}

export async function saveCaptainCredentials(env: ConnectionBindings, body: unknown, actor: Actor) {
  const parsed = z.strictObject({ credentials: credentialsSchema }).safeParse(body)
  if (!parsed.success) throw new PublicError('INVALID_INPUT', '请完整填写船长 AppID 和密钥。', 400)
  // The revision is the vault nonce. Rotating a key retires the token, authorization list and automatic reads together.
  const { nonce, ciphertext } = await sealCredential(
    env,
    'captainbi',
    JSON.stringify(parsed.data.credentials),
  )
  const result = await env.DB.prepare(`
    INSERT OR REPLACE INTO captainbi_connection(singleton,nonce,ciphertext)
    SELECT 1,?,? WHERE EXISTS(SELECT 1 FROM accounts WHERE id=? AND role='admin' AND active=1)
      OR (?=1 AND NOT EXISTS(SELECT 1 FROM accounts))`)
    .bind(nonce, ciphertext, actor.id, Number(actor.local))
    .run()
  if (!result.meta.changes) throw new PublicError('FORBIDDEN', '仅管理员可配置船长连接。', 403)
}

function tokenCache(env: ConnectionBindings, revision: string) {
  const scope = 'captainbi/token/' + revision
  type Saved = { nonce: string; ciphertext: string; expiresAt: number }
  const saved = () =>
    env.DB.prepare(`SELECT token_nonce AS nonce,token_ciphertext AS ciphertext,
      token_expires AS expiresAt FROM captainbi_connection WHERE nonce=? AND token_nonce IS NOT NULL`)
      .bind(revision)
      .first<Saved>()
  return {
    async load() {
      const row = await saved()
      if (!row || row.expiresAt <= Date.now()) return null
      return { value: await openCredential(env, scope, row), expiresAt: row.expiresAt }
    },
    async save(token: { value: string; expiresAt: number }) {
      const box = await sealCredential(env, scope, token.value)
      const result =
        await env.DB.prepare(`UPDATE captainbi_connection SET token_nonce=?,token_ciphertext=?,token_expires=?
        WHERE nonce=?`)
          .bind(box.nonce, box.ciphertext, token.expiresAt, revision)
          .run()
      if (!result.meta.changes) throw connectionChanged()
    },
    async remove(value: string) {
      const row = await saved()
      if (!row || (await openCredential(env, scope, row)) !== value) return
      await env.DB.prepare(`UPDATE captainbi_connection SET token_nonce=NULL,token_ciphertext=NULL,token_expires=NULL
        WHERE nonce=? AND token_nonce=?`)
        .bind(revision, row.nonce)
        .run()
    },
  }
}

export async function captainConnection(env: ConnectionBindings) {
  const row = await env.DB.prepare(
    'SELECT nonce,ciphertext FROM captainbi_connection WHERE singleton=1',
  ).first<{ nonce: string; ciphertext: string }>()
  if (!row)
    throw new PublicError('CAPTAINBI_UNCONFIGURED', '请先保存船长 AppID 和密钥。', 409, 'captainbi')
  let credentials: z.infer<typeof credentialsSchema>
  try {
    credentials = credentialsSchema.parse(JSON.parse(await openCredential(env, 'captainbi', row)))
  } catch {
    throw blankVault()
  }
  const client = new CaptainClient(
    credentials,
    () => reserveRequest(env, row.nonce),
    fetch,
    tokenCache(env, row.nonce),
  )
  return { revision: row.nonce, client }
}

export async function authenticateCaptain(env: ConnectionBindings) {
  const { revision, client } = await captainConnection(env)
  await client.authenticate(true)
  const checkedAt = new Date().toISOString()
  const result = await env.DB.prepare('UPDATE captainbi_connection SET last_auth_at=? WHERE nonce=?')
    .bind(checkedAt, revision)
    .run()
  if (!result.meta.changes) throw connectionChanged()
  return { authenticated: true, checkedAt }
}
