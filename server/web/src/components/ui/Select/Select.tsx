import type { ComponentProps } from 'react'

export type SelectSize = 'small' | 'middle'

export interface SelectProps extends Omit<ComponentProps<'select'>, 'size'> {
  size?: SelectSize
  status?: 'error' | 'warning'
}

const sizes: Record<SelectSize, string> = {
  small: 'h-9 text-[12px]',
  middle: 'h-11 text-[16px] sm:h-[38px] sm:text-[12px]',
}

export function Select({
  size = 'middle',
  status,
  className = '',
  children,
  ...props
}: SelectProps) {
  const border = status === 'error'
    ? 'border-danger focus:border-danger'
    : status === 'warning'
      ? 'border-warning focus:border-warning'
      : 'border-line focus:border-accent'
  return (
    <span className="relative flex w-full items-center">
      <select
        {...props}
        className={`w-full appearance-none rounded-md border bg-canvas py-0 pl-2.5 pr-8 text-ink outline-none transition-[border-color,box-shadow] duration-150 focus:ring-2 focus:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-55 ${sizes[size]} ${border} ${className}`}
      >
        {children}
      </select>
      <svg
        className="pointer-events-none absolute right-2.5 h-3 w-3 text-muted"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </span>
  )
}
