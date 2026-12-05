import type { AttributeRow } from '../order-sorting/rules'

export const productFactories = ['高璐工厂', '王总工厂', '石狮工厂'] as const
export type ProductFactory = (typeof productFactories)[number]
export const productFactoryColumn = 17

export function productFactory(value: AttributeRow[number] | undefined): ProductFactory | undefined {
  return productFactories.find((factory) => factory === value)
}

export function resolvedProductFactory(
  row: AttributeRow,
  rule?: { code: string; factory: ProductFactory | null },
) {
  const stored = productFactory(row[productFactoryColumn])
  const code = String(row[2] ?? '')
    .trim()
    .toUpperCase()
  return rule?.code === code ? (rule.factory ?? stored) : (stored ?? rule?.factory)
}
