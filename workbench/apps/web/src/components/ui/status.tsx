import type { ReactNode } from 'react'

export type StatusTone = 'neutral' | 'info' | 'teal' | 'success' | 'warning' | 'danger'

export function StatusBadge({
  tone = 'neutral',
  dot = false,
  children,
  className = '',
}: {
  tone?: StatusTone
  dot?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <span className={`erp-status erp-status--${tone} ${className}`.trim()}>
      {dot && <span className="erp-status-dot" aria-hidden="true" />}
      {children}
    </span>
  )
}
