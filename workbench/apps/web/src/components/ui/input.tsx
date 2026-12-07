import { X } from 'lucide-react'
import type { InputHTMLAttributes, ReactNode } from 'react'

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  size?: 'sm' | 'md'
  icon?: ReactNode
  error?: boolean
  onClear?: () => void
  clearLabel?: string
}

export function Input({
  size = 'md',
  icon,
  error = false,
  onClear,
  clearLabel = '清空输入',
  className = '',
  value,
  ...props
}: InputProps) {
  const showClear = Boolean(onClear && typeof value === 'string' && value.length > 0)
  const classes = [
    'erp-input',
    size === 'sm' ? 'erp-input--sm' : '',
    icon ? 'erp-input--has-icon' : '',
    showClear ? 'erp-input--has-clear' : '',
    error ? 'erp-input--error' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span className="erp-input-wrap">
      {icon && (
        <span className="erp-input-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <input {...props} value={value} className={classes} />
      {showClear && (
        <button type="button" className="erp-input-clear" aria-label={clearLabel} onClick={onClear}>
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </span>
  )
}
