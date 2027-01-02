import type { ReactNode } from 'react'

export interface ChatComposerToolbarProps {
  left: ReactNode
  right?: ReactNode
  primary: ReactNode
}

/**
 * The controls inside the composer card. Left tools stay together; the
 * primary action keeps the right edge and wraps below on very narrow panes.
 */
export function ChatComposerToolbar({ left, right, primary }: ChatComposerToolbarProps) {
  return (
    <div className="chat-composer-toolbar flex flex-wrap items-center gap-x-1 gap-y-1 pt-0.5">
      <div className="flex min-w-0 items-center gap-1">{left}</div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {right}
        {primary}
      </div>
    </div>
  )
}
