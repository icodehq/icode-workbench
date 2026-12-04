import type { ReactNode } from 'react'

export interface FieldProps {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  required?: boolean
  children: ReactNode
  className?: string
}

export function Field({
  label,
  hint,
  error,
  required = false,
  children,
  className = '',
}: FieldProps) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <div className="flex items-center gap-1 text-[10.5px] font-medium text-muted">
        <span>{label}</span>
        {required ? <span className="text-danger">*</span> : null}
      </div>
      {children}
      {error !== undefined ? (
        <p className="text-[10.5px] leading-snug text-danger">{error}</p>
      ) : hint !== undefined ? (
        <p className="text-[10.5px] leading-snug text-muted">{hint}</p>
      ) : null}
    </div>
  )
}
