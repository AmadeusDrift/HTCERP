import type { SelectHTMLAttributes } from 'react'

export type SelectOption = {
  value: string
  label: string
  disabled?: boolean
}

export type SelectFieldProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & {
  size?: 'sm' | 'md'
  options: readonly SelectOption[]
}

export function SelectField({ size = 'md', options, className = '', ...props }: SelectFieldProps) {
  const classes = ['erp-select', size === 'sm' ? 'erp-select--sm' : '', className]
    .filter(Boolean)
    .join(' ')

  return (
    <select {...props} className={classes}>
      {options.map((opt) => (
        <option key={opt.value} value={opt.value} disabled={opt.disabled}>
          {opt.label}
        </option>
      ))}
    </select>
  )
}
