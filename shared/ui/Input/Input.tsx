import { forwardRef, useState, type ChangeEvent, type InputHTMLAttributes, type ReactNode } from 'react'

export type InputSize = 'large' | 'middle' | 'small' | 'compact'
export type InputStatus = 'error' | 'warning'

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix'> {
  size?: InputSize
  status?: InputStatus
  prefix?: ReactNode
  suffix?: ReactNode
  allowClear?: boolean
}

const sizes: Record<InputSize, string> = {
  compact: 'h-7 text-[11px]',
  small: 'h-9 text-[12px]',
  middle: 'h-11 text-[16px] sm:h-[38px] sm:text-[12px]',
  large: 'h-12 text-[16px] sm:h-11 sm:text-[13px]',
}

const statuses: Record<InputStatus, string> = {
  error: 'border-danger focus-within:border-danger',
  warning: 'border-warning focus-within:border-warning',
}

function baseInputClass(size: InputSize, status: InputStatus | undefined, className: string) {
  return `min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-muted/60 disabled:cursor-not-allowed disabled:opacity-55 ${sizes[size]} ${status ? statuses[status] : ''} ${className}`
}

const InputRoot = forwardRef<HTMLInputElement, InputProps>(function InputRoot({
  size = 'middle',
  status,
  prefix,
  suffix,
  allowClear = false,
  className = '',
  value,
  onChange,
  disabled,
  ...props
}, ref) {
  const hasAddon = prefix !== undefined || suffix !== undefined || allowClear
  const input = (
    <input
      ref={ref}
      className={
        hasAddon
          ? baseInputClass(size, status, className)
          : `w-full rounded-md border bg-canvas px-2.5 text-ink outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted/60 focus:border-accent focus:ring-2 focus:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-55 ${sizes[size]} ${status ? statuses[status] : 'border-line'} ${className}`
      }
      value={value}
      onChange={onChange}
      disabled={disabled}
      {...props}
    />
  )
  if (!hasAddon) return input

  function clear() {
    onChange?.({ target: { value: '' } } as ChangeEvent<HTMLInputElement>)
  }

  return (
    <span
      className={`flex w-full items-center gap-1.5 rounded-md border bg-canvas px-2.5 transition-[border-color,box-shadow] duration-150 focus-within:ring-2 focus-within:ring-accent/25 ${status ? statuses[status] : 'border-line'}`}
    >
      {prefix ? <span className="inline-flex shrink-0 text-muted">{prefix}</span> : null}
      {input}
      {allowClear && value !== undefined && value !== '' ? (
        <button
          type="button"
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          aria-label="Clear"
          onClick={clear}
        >
          <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      ) : null}
      {suffix ? <span className="inline-flex shrink-0 text-muted">{suffix}</span> : null}
    </span>
  )
})

export interface InputPasswordProps extends Omit<InputProps, 'type'> {
  visibilityToggle?: boolean
}

function InputPassword({ visibilityToggle = true, suffix, ...props }: InputPasswordProps) {
  const [visible, setVisible] = useState(false)
  return (
    <InputRoot
      {...props}
      type={visible ? 'text' : 'password'}
      suffix={
        visibilityToggle ? (
          <button
            type="button"
            className="inline-flex h-4 w-4 items-center justify-center rounded-sm text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            aria-label={visible ? 'Hide password' : 'Show password'}
            onClick={() => setVisible((value) => !value)}
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {visible ? (
                <>
                  <path d="M3 3l18 18" />
                  <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
                  <path d="M9.9 5.2A10.5 10.5 0 0 1 12 5c5 0 9 4 9 7a11 11 0 0 1-2.2 2.8M6.2 6.2C3.9 7.8 3 10 3 12c0 3 4 7 9 7 1.1 0 2.1-.2 3-.5" />
                </>
              ) : (
                <>
                  <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                  <circle cx="12" cy="12" r="2.5" />
                </>
              )}
            </svg>
          </button>
        ) : (
          suffix
        )
      }
    />
  )
}

export const Input = Object.assign(InputRoot, { Password: InputPassword })
