import { useEffect, useRef } from 'react'

export type CheckboxProps = {
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  label?: string
  ariaLabel?: string
  onChange: (checked: boolean) => void
}

export function Checkbox({
  checked,
  indeterminate = false,
  disabled = false,
  label,
  ariaLabel,
  onChange,
}: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])

  return (
    <label className="erp-checkbox">
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel ?? label}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label && <span>{label}</span>}
    </label>
  )
}
