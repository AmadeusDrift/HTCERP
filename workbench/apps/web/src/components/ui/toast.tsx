import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from './button'

export type ToastTone = 'info' | 'success' | 'warning' | 'danger'
export type ToastItem = {
  id: string
  tone: ToastTone
  message: string
}

export function useToastList(ttlMs = 4000) {
  const [items, setItems] = useState<ToastItem[]>([])

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const push = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    setItems((prev) => [...prev.slice(-3), { id, tone, message }])
    return id
  }, [])

  useEffect(() => {
    if (!items.length) return
    const timer = window.setTimeout(() => {
      setItems((prev) => prev.slice(1))
    }, ttlMs)
    return () => window.clearTimeout(timer)
  }, [items, ttlMs])

  return { items, push, dismiss }
}

export function ToastStack({
  items,
  onDismiss,
}: {
  items: readonly ToastItem[]
  onDismiss: (id: string) => void
}) {
  if (!items.length) return null
  return (
    <div className="erp-toast-viewport" aria-live="polite" aria-atomic="false">
      {items.map((item) => (
        <div
          key={item.id}
          role={item.tone === 'danger' ? 'alert' : 'status'}
          className={`erp-toast erp-toast--${item.tone}`}
        >
          {item.tone === 'success' ? (
            <CheckCircle2 size={15} aria-hidden="true" />
          ) : item.tone === 'danger' || item.tone === 'warning' ? (
            <AlertCircle size={15} aria-hidden="true" />
          ) : (
            <Info size={15} aria-hidden="true" />
          )}
          <span className="erp-toast-text">{item.message}</span>
          <Button variant="ghost" size="icon" aria-label="关闭提示" onClick={() => onDismiss(item.id)}>
            <X size={13} aria-hidden="true" />
          </Button>
        </div>
      ))}
    </div>
  )
}
