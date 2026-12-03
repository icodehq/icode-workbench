import type { ReactNode } from 'react'

interface AlertProps {
  tone?: 'error' | 'info' | 'success'
  children: ReactNode
}

const tones = {
  error: 'border-danger/40 bg-danger/10 text-danger',
  info: 'border-line bg-panel-raised text-muted',
  success: 'border-success/40 bg-success/10 text-success',
}

export function Alert({ tone = 'info', children }: AlertProps) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-md border px-3 py-2 text-sm ${tones[tone]}`}>
      {children}
    </div>
  )
}
