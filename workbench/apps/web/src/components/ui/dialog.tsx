import { X } from 'lucide-react'
import { type ReactNode, useEffect, useRef } from 'react'
import { Button } from './button'

export function DialogModal({
  title,
  subtitle,
  children,
  footer,
  onClose,
  className = '',
}: {
  title: string
  subtitle?: string
  children: ReactNode
  footer?: ReactNode
  onClose: () => void
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (!el.open) el.showModal()
    return () => {
      if (el.open) el.close()
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className={`erp-dialog ${className}`.trim()}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      closedby="any"
    >
      <div className="erp-dialog-inner">
        <header className="erp-dialog-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <div className="erp-sheet-subtitle">{subtitle}</div>}
          </div>
          <Button variant="ghost" size="icon" aria-label="关闭弹窗" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </Button>
        </header>
        <div className="erp-dialog-body">{children}</div>
        {footer && <footer className="erp-dialog-foot">{footer}</footer>}
      </div>
    </dialog>
  )
}
