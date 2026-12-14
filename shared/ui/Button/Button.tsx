import { cva } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

import { cn } from '../cn'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'link'
export type ButtonTone = 'neutral' | 'danger'
export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon' | 'icon-sm' | 'icon-xs' | 'round' | 'round-sm'

const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium',
    'transition-[color,background-color,border-color,opacity,transform] duration-150 ease-standard',
    'active:scale-[0.985] active:duration-75 motion-reduce:transition-none motion-reduce:active:scale-100',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35',
    'disabled:pointer-events-none disabled:opacity-55',
  ],
  {
    variants: {
      variant: {
        primary: '',
        secondary: 'border bg-transparent',
        ghost: '',
        link: 'bg-transparent underline-offset-4 hover:underline',
      },
      tone: {
        neutral: '',
        danger: '',
      },
      size: {
        xs: 'h-6 px-2 text-label',
        sm: 'h-8 px-2.5 text-label',
        md: 'h-11 px-3.5 text-[11.5px] sm:h-[38px]',
        icon: 'size-9 p-0 pointer-coarse:size-11',
        'icon-sm': 'size-7 p-0 pointer-coarse:size-10',
        'icon-xs': 'size-5 p-0',
        round: 'size-8 rounded-full p-0 pointer-coarse:size-10',
        'round-sm': 'size-7 rounded-full p-0 pointer-coarse:size-9',
      },
    },
    compoundVariants: [
      { variant: 'primary', tone: 'neutral', class: 'bg-accent text-accent-ink hover:opacity-90' },
      { variant: 'primary', tone: 'danger', class: 'bg-danger text-white hover:opacity-90' },
      {
        variant: 'secondary',
        tone: 'neutral',
        class: 'border-line text-ink hover:border-line-strong hover:bg-panel-raised',
      },
      {
        variant: 'secondary',
        tone: 'danger',
        class: 'border-danger/60 text-danger hover:bg-danger/10',
      },
      { variant: 'ghost', tone: 'neutral', class: 'text-muted hover:bg-panel-raised hover:text-ink' },
      { variant: 'ghost', tone: 'danger', class: 'text-danger hover:bg-danger/10' },
      { variant: 'link', tone: 'neutral', class: 'text-accent' },
      { variant: 'link', tone: 'danger', class: 'text-danger' },
    ],
    defaultVariants: {
      variant: 'secondary',
      tone: 'neutral',
      size: 'md',
    },
  },
)

function Spinner() {
  return (
    <svg
      className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  tone?: ButtonTone
  size?: ButtonSize
  block?: boolean
  loading?: boolean
  icon?: ReactNode
  iconPlacement?: 'start' | 'end'
  /** Render the single child as the button, merging classes and props. */
  asChild?: boolean
}

/** The workbench's action primitive. Visual style is `variant` + `tone`; `type` is the native form type. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    tone = 'neutral',
    size = 'md',
    block = false,
    loading = false,
    icon,
    iconPlacement = 'start',
    asChild = false,
    className,
    disabled,
    children,
    type = 'button',
    ...props
  },
  ref,
) {
  const classes = cn(buttonVariants({ variant, tone, size }), block && 'w-full', className)

  if (asChild) {
    return (
      <Slot.Root ref={ref} className={classes} {...props}>
        {children}
      </Slot.Root>
    )
  }

  const leadingIcon = loading ? <Spinner /> : iconPlacement === 'start' ? icon : null
  const trailingIcon = !loading && iconPlacement === 'end' ? icon : null

  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
      className={classes}
      {...props}
    >
      {leadingIcon ? <span className="inline-flex shrink-0 items-center justify-center">{leadingIcon}</span> : null}
      {children}
      {trailingIcon ? <span className="inline-flex shrink-0 items-center justify-center">{trailingIcon}</span> : null}
    </button>
  )
})
