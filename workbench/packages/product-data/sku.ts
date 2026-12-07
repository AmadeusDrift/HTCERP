import type { ProductTeam } from './team-prefixes'

export function isSkuInProductCode(uppercaseSku: string, code: string) {
  return (
    uppercaseSku === code ||
    uppercaseSku.startsWith(code + '-') ||
    uppercaseSku.startsWith(code + '.JA-')
  )
}

// This product's sales belong to A, with fulfillment handled by C.
export function hasIndependentCGroupSorting(code: string) {
  return isSkuInProductCode(code, 'HUWE-TH1212')
}

export function isCGroupProduct(code: string, group: string, team?: ProductTeam) {
  return (
    !!code &&
    team !== 'jimei' &&
    !code.startsWith('HUJM') &&
    !code.startsWith('H4JM') &&
    (hasIndependentCGroupSorting(code) ||
      team === 'c' ||
      /^HUC(?:-|$)/.test(group) ||
      (!group && !team && (code.startsWith('HUC') || code.startsWith('H4C'))))
  )
}
