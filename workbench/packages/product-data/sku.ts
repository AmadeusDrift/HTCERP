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

export function isCGroupProduct(code: string, group: string, team?: 'a' | 'b' | 'c') {
  return (
    !!code &&
    !code.startsWith('HUJM') &&
    (hasIndependentCGroupSorting(code) ||
      team === 'c' ||
      /^HUC(?:-|$)/.test(group) ||
      (!group && !team && code.startsWith('HUC')))
  )
}
