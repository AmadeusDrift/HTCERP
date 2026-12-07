import { X } from 'lucide-react'
import { type ReactNode, useEffect, useRef } from 'react'
import { Button } from './button'

export function Sheet({
  open,
  title,
  subtitle,
  wide = false,
  children,
  footer,
  onClose,
}: {
  open: boolean
  title: string
  subtitle?: ReactNode
  wide?: boolean
  children: ReactNode
  footer?: ReactNode
  onClose: () => void
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    previousFocusRef.current = document.activeElement as HTMLElement | null
    const frame = requestAnimationFrame(() => panelRef.current?.focus())
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown)
      previousFocusRef.current?.focus?.()
    }
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="erp-sheet-backdrop">
      <button
        type="button"
        className="erp-sheet-backdrop-btn"
        aria-label="关闭详情抽屉遮罩"
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`erp-sheet-panel ${wide ? 'erp-sheet-panel--wide' : ''}`.trim()}
      >
        <header className="erp-sheet-head">
          <div style={{ minWidth: 0 }}>
            <h2>{title}</h2>
            {subtitle && <div className="erp-sheet-subtitle">{subtitle}</div>}
          </div>
          <Button variant="ghost" size="icon" aria-label="关闭详情抽屉" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </Button>
        </header>
        <div className="erp-sheet-body">{children}</div>
        {footer && <footer className="erp-sheet-foot">{footer}</footer>}
      </aside>
    </div>
  )
}
