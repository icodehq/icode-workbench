import { useId, type InputHTMLAttributes, type ReactNode } from 'react'

export interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  className?: string
  inputClassName?: string
}

export function Field({
  label,
  hint,
  error,
  id,
  className = '',
  inputClassName = '',
  required,
  ...props
}: FieldProps) {
  const generatedId = useId()
  const inputId = id ?? props.name ?? generatedId
  const hintId = hint && !error ? `${inputId}-hint` : undefined
  const errorId = error ? `${inputId}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined

  return (
    <label className={`block space-y-1.5 ${className}`} htmlFor={inputId}>
      <span className="block text-[11px] font-medium text-muted">
        {label}
        {required ? <span className="ml-0.5 text-danger" aria-hidden="true">*</span> : null}
      </span>
      <input
        id={inputId}
        required={required}
        className={`h-11 w-full rounded-md border bg-canvas px-2.5 text-[16px] text-ink outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted/60 focus:border-accent focus:ring-2 focus:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-55 sm:h-[38px] sm:text-[12px] ${error ? 'border-danger' : 'border-line'} ${inputClassName}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...props}
      />
      {hintId ? <span id={hintId} className="block text-[9.5px] leading-relaxed text-muted">{hint}</span> : null}
      {error ? <span id={errorId} className="block text-[9.5px] leading-relaxed text-danger">{error}</span> : null}
    </label>
  )
}
