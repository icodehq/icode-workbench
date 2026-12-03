import type { ButtonHTMLAttributes, ReactNode } from 'react'

export type ButtonType = 'primary' | 'default' | 'dashed' | 'text' | 'link'
export type ButtonSize = 'large' | 'middle' | 'small'

const sizes: Record<ButtonSize, string> = {
  small: 'h-8 px-2.5 text-[11px]',
  middle: 'h-11 px-3.5 text-[11.5px] sm:h-[38px]',
  large: 'h-12 px-4 text-[12px] sm:h-11',
}

function styles(type: ButtonType, danger: boolean, ghost: boolean) {
  if (danger) {
    if (type === 'primary') return 'bg-danger text-white hover:opacity-90'
    if (type === 'text' || type === 'link') return 'text-danger hover:bg-danger/10'
    return 'border border-danger/60 bg-transparent text-danger hover:bg-danger/10'
  }
  if (type === 'primary') return ghost ? 'border border-accent bg-transparent text-accent hover:bg-accent/10' : 'bg-accent text-accent-ink hover:opacity-90'
  if (type === 'text') return 'text-muted hover:bg-panel-raised hover:text-ink'
  if (type === 'link') return 'text-accent hover:underline'
  if (type === 'dashed') return 'border border-dashed border-line bg-transparent text-ink hover:border-accent hover:text-accent'
  return 'border border-line bg-transparent text-ink hover:border-line-strong hover:bg-panel-raised'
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

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  type?: ButtonType
  htmlType?: 'button' | 'submit' | 'reset'
  size?: ButtonSize
  block?: boolean
  loading?: boolean
  danger?: boolean
  ghost?: boolean
  icon?: ReactNode
  iconPlacement?: 'start' | 'end'
}

export function Button({
  type = 'default',
  htmlType = 'button',
  size = 'middle',
  block = false,
  loading = false,
  danger = false,
  ghost = false,
  icon,
  iconPlacement = 'start',
  className = '',
  disabled,
  children,
  ...props
}: ButtonProps) {
  const leadingIcon = loading ? <Spinner /> : iconPlacement === 'start' ? icon : null
  const trailingIcon = !loading && iconPlacement === 'end' ? icon : null

  return (
    <button
      type={htmlType}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-[transform,background-color,border-color,color,opacity] duration-150 ease-out active:scale-[0.985] active:duration-75 motion-reduce:transition-none motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 disabled:pointer-events-none disabled:opacity-55 ${styles(type, danger, ghost)} ${sizes[size]} ${block ? 'w-full' : ''} ${className}`}
      {...props}
    >
      {leadingIcon ? <span className="inline-flex shrink-0 items-center justify-center">{leadingIcon}</span> : null}
      {children}
      {trailingIcon ? <span className="inline-flex shrink-0 items-center justify-center">{trailingIcon}</span> : null}
    </button>
  )
}
