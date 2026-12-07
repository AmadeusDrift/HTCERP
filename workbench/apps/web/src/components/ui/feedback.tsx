import { FileSearch, FilterX, Lock } from 'lucide-react'
import type { ReactNode } from 'react'

const SKELETON_SLOTS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 's12']

export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  const slots = SKELETON_SLOTS.slice(0, Math.min(rows, SKELETON_SLOTS.length))
  return (
    <div className="erp-skeleton-stack" role="status" aria-label="正在加载数据">
      {slots.map((slot) => (
        <div key={slot} className="erp-skeleton-bar" />
      ))}
    </div>
  )
}

export function EmptyState({
  kind = 'empty',
  title,
  description,
  action,
}: {
  kind?: 'empty' | 'filtered' | 'restricted'
  title: string
  description?: string
  action?: ReactNode
}) {
  const Icon = kind === 'filtered' ? FilterX : kind === 'restricted' ? Lock : FileSearch
  return (
    <div className="erp-empty">
      <Icon size={28} strokeWidth={1.5} aria-hidden="true" />
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {action}
    </div>
  )
}
