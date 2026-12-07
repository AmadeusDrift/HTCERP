import type { ReactNode } from 'react'

export type TabItem<T extends string = string> = {
  id: T
  label: string
  count?: number | string
  icon?: ReactNode
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  className = '',
}: {
  items: readonly TabItem<T>[]
  value: T
  onChange: (next: T) => void
  ariaLabel: string
  className?: string
}) {
  return (
    <fieldset className={`erp-tabs ${className}`.trim()} aria-label={ariaLabel}>
      {items.map((item) => {
        const active = item.id === value
        return (
          <button
            key={item.id}
            type="button"
            className="erp-tab"
            aria-pressed={active}
            onClick={() => onChange(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.count !== undefined && <span className="erp-tab-count">{item.count}</span>}
          </button>
        )
      })}
    </fieldset>
  )
}
