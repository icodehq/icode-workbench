import type { InputHTMLAttributes } from 'react'

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  hint?: string
  error?: string
}

export function Field({ label, hint, error, id, className = '', ...props }: FieldProps) {
  const inputId = id ?? props.name
  return (
    <label className="block space-y-1.5" htmlFor={inputId}>
      <span className="block text-sm font-medium text-ink">{label}</span>
      <input
        id={inputId}
        className={`h-10 w-full rounded-md border bg-panel px-3 text-sm text-ink outline-none transition placeholder:text-muted/60 focus:border-accent ${error ? 'border-danger' : 'border-line'} ${className}`}
        aria-invalid={error ? true : undefined}
        {...props}
      />
      {hint && !error ? <span className="block text-xs text-muted">{hint}</span> : null}
      {error ? <span className="block text-xs text-danger">{error}</span> : null}
    </label>
  )
}
