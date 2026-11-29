import { cn } from '../../../lib/class-names'

const TONE = {
  /** Caution, preparation and other non-blocking states. */
  signal: 'border-signal-line bg-signal-weak text-signal',
  /** A failure the user has to resolve or acknowledge. */
  destructive: 'border-destructive/40 bg-destructive/10 text-destructive',
  info: 'border-info/30 bg-info-weak text-info'
} as const

type InlineNoticeProps = {
  tone?: keyof typeof TONE
  title?: React.ReactNode
  testId?: string
  children: React.ReactNode
  className?: string
}

/** The tinted note that carries preparation, warning and error copy inline. */
export function InlineNotice({
  tone = 'signal',
  title,
  testId,
  children,
  className
}: InlineNoticeProps): React.JSX.Element {
  return (
    <div
      role={tone === 'destructive' ? 'alert' : undefined}
      data-testid={testId}
      className={cn(
        'rounded-md border px-2.5 py-2 text-[11px] leading-relaxed',
        TONE[tone],
        className
      )}
    >
      {title !== undefined ? <span className="font-medium">{title}</span> : null}
      {/* The weight difference carries the hierarchy; dimming the tone colour
          on top of an already-muted signal would cost contrast. */}
      <span className={cn('block', title !== undefined && 'mt-0.5')}>{children}</span>
    </div>
  )
}
