import { useState, type ReactNode } from 'react'

export type AlertTone = 'error' | 'info' | 'success' | 'warning'

export interface AlertProps {
  tone?: AlertTone
  title?: ReactNode
  description?: ReactNode
  children?: ReactNode
  showIcon?: boolean
  closable?: boolean
  closeLabel?: string
  onClose?: () => void
  className?: string
}

const tones: Record<AlertTone, { box: string; icon: ReactNode }> = {
  error: {
    box: 'border-danger/40 bg-danger/10 text-danger',
    icon: <path d="M12 8v5M12 16.5h.01M10.3 3.8 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z" />,
  },
  warning: {
    box: 'border-warning/40 bg-warning/10 text-warning',
    icon: <path d="M12 8v5M12 16.5h.01M10.3 3.8 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z" />,
  },
  success: {
    box: 'border-success/40 bg-success/10 text-success',
    icon: <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.5 2.5L16 9" /></>,
  },
  info: {
    box: 'border-line bg-panel-raised text-muted',
    icon: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  },
}

function AlertIcon({ tone }: { tone: AlertTone }) {
  return (
    <svg
      className="mt-0.5 h-3.5 w-3.5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {tones[tone].icon}
    </svg>
  )
}

export function Alert({
  tone = 'info',
  title,
  description,
  children,
  showIcon = true,
  closable = false,
  closeLabel = 'Dismiss',
  onClose,
  className = '',
}: AlertProps) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null

  const body = title || description ? (
    <div className="min-w-0">
      {title ? <div className="font-medium">{title}</div> : null}
      {description ? <div className={title ? 'mt-0.5 opacity-90' : ''}>{description}</div> : null}
    </div>
  ) : (
    <div className="min-w-0">{children}</div>
  )

  return (
    <div
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
      className={`alert-enter flex items-start gap-2 rounded-md border px-2.5 py-2 text-[10.5px] leading-relaxed ${tones[tone].box} ${className}`}
    >
      {showIcon ? <AlertIcon tone={tone} /> : null}
      {body}
      {closable ? (
        <button
          type="button"
          className="ml-auto inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm opacity-70 hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-current"
          aria-label={closeLabel}
          onClick={() => {
            setDismissed(true)
            onClose?.()
          }}
        >
          <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      ) : null}
    </div>
  )
}
