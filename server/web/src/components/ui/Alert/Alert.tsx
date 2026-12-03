import { useState, type ReactNode } from 'react'

export type AlertType = 'success' | 'info' | 'warning' | 'error'

export interface AlertProps {
  type?: AlertType
  message?: ReactNode
  description?: ReactNode
  children?: ReactNode
  showIcon?: boolean
  closable?: boolean
  closeLabel?: string
  action?: ReactNode
  onClose?: () => void
  className?: string
}

const types: Record<AlertType, { box: string; icon: ReactNode }> = {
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

function AlertIcon({ type }: { type: AlertType }) {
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
      {types[type].icon}
    </svg>
  )
}

export function Alert({
  type = 'info',
  message,
  description,
  children,
  showIcon = true,
  closable = false,
  closeLabel = 'Dismiss',
  action,
  onClose,
  className = '',
}: AlertProps) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null

  const body = message || description ? (
    <div className="min-w-0">
      {message ? <div className="font-medium">{message}</div> : null}
      {description ? <div className={message ? 'mt-0.5 opacity-90' : ''}>{description}</div> : null}
    </div>
  ) : (
    <div className="min-w-0">{children}</div>
  )

  return (
    <div
      role={type === 'error' || type === 'warning' ? 'alert' : 'status'}
      className={`alert-enter flex items-start gap-2 rounded-md border px-2.5 py-2 text-[10.5px] leading-relaxed ${types[type].box} ${className}`}
    >
      {showIcon ? <AlertIcon type={type} /> : null}
      {body}
      {action ? <div className="ml-auto shrink-0">{action}</div> : null}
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
