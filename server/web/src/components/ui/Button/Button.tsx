import type { ButtonHTMLAttributes, ReactNode } from 'react'

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost'
export type ButtonSize = 'sm' | 'md' | 'lg'

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-ink hover:opacity-90',
  secondary: 'border border-line bg-transparent text-ink hover:bg-panel-raised',
  danger: 'bg-danger text-white hover:opacity-90',
  ghost: 'text-muted hover:bg-panel-raised hover:text-ink',
}

const sizes: Record<ButtonSize, string> = {
  sm: 'h-9 px-2.5 text-[11px]',
  md: 'h-11 px-3.5 text-[11.5px] sm:h-[38px]',
  lg: 'h-12 px-4 text-[12px] sm:h-11',
}

function Spinner() {
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

export function Button({
  variant = 'primary',
  size = 'md',
  block = false,
  loading = false,
  icon,
  iconPlacement = 'start',
  className = '',
  type = 'button',
  disabled,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: ButtonSize
  block?: boolean
  loading?: boolean
  icon?: ReactNode
  iconPlacement?: 'start' | 'end'
}) {
  const leadingIcon = loading ? <Spinner /> : iconPlacement === 'start' ? icon : null
  const trailingIcon = !loading && iconPlacement === 'end' ? icon : null

  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-[transform,background-color,border-color,color,opacity] duration-150 ease-out active:scale-[0.985] active:duration-75 motion-reduce:transition-none motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 disabled:pointer-events-none disabled:opacity-55 ${variants[variant]} ${sizes[size]} ${block ? 'w-full' : ''} ${className}`}
      {...props}
    >
      {leadingIcon ? <span className="inline-flex shrink-0 items-center justify-center">{leadingIcon}</span> : null}
      {children}
      {trailingIcon ? <span className="inline-flex shrink-0 items-center justify-center">{trailingIcon}</span> : null}
    </button>
  )
}
