import type { ReactNode } from 'react'

export type BadgeStatus = 'success' | 'processing' | 'warning' | 'error' | 'default'

export interface BadgeProps {
  status?: BadgeStatus
  text?: ReactNode
  title?: string
  color?: string
  className?: string
}

const statusColors: Record<BadgeStatus, string> = {
  success: 'bg-brand',
  processing: 'bg-brand',
  warning: 'bg-warning',
  error: 'bg-danger',
  default: 'bg-line-strong',
}

export function Badge({ status = 'default', text, title, color, className = '' }: BadgeProps) {
  const accessible = !text && title ? { role: 'img', 'aria-label': title } : !text ? { 'aria-hidden': true } : {}

  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${className}`} title={title} {...accessible}>
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusColors[status]} ${status === 'processing' ? 'animate-pulse motion-reduce:animate-none' : ''}`}
        style={color ? { background: color } : undefined}
        aria-hidden="true"
      />
      {text ? <span className="min-w-0 truncate text-[10px] text-muted">{text}</span> : null}
    </span>
  )
}
