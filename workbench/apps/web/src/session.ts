import { createORPCClient, ORPCError } from '@orpc/client'
import { RPCLink } from '@orpc/client/fetch'
import type { RouterClient } from '@orpc/server'
import type { WorkbenchRpc } from '../../api/src'

const client: RouterClient<WorkbenchRpc> = createORPCClient(
  new RPCLink({ url: window.location.origin + '/api/rpc' }),
)
export function loadSession() {
  return client.session()
}

export function isSignedOut(error: unknown) {
  return error instanceof ORPCError && error.status === 401
}

export const defaultHomePath = '/home'

export function returnPath(value: string | null) {
  if (
    !value?.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    !URL.canParse(value, window.location.origin)
  )
    return defaultHomePath
  const url = new URL(value, window.location.origin)
  if (
    url.origin !== window.location.origin ||
    (url.pathname !== '/' &&
      !/^\/(?:products\/[^/]+|home|performance|download-center|potential|research|candidates|daily|tasks|settings|order-sorting|product-data|feedback|title-audit|tk-sales)\/?$/.test(
        url.pathname,
      ))
  )
    return defaultHomePath
  return url.pathname + url.search + url.hash
}

export function loginPath(expired = false) {
  const { pathname, search, hash } = window.location
  const raw = pathname + search + hash
  const next = raw === '/' ? defaultHomePath : returnPath(raw)
  const params = new URLSearchParams()
  if (next !== defaultHomePath) params.set('next', next)
  if (expired) params.set('expired', '1')
  return '/login' + (params.size ? '?' + params : '')
}
