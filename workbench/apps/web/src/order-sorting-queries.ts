import type { QueryClient } from '@tanstack/react-query'

export const packPath = '/order-sorting/pack'

export function invalidatePackClassification(client: QueryClient) {
  return client.invalidateQueries({
    predicate: ({ queryKey }) =>
      typeof queryKey[0] === 'string' &&
      queryKey[0].startsWith(packPath + '/days/') &&
      queryKey[0].endsWith('/dispatch'),
  })
}
