import type { ReactNode } from 'react'

export function Tooltip({ content, children }: { content: string; children: ReactNode }) {
  return (
    <span className="erp-tooltip-wrap">
      {children}
      <span className="erp-tooltip-bubble" role="tooltip">
        {content}
      </span>
    </span>
  )
}
