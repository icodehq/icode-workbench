import { useId } from 'react'

import type { SessionTranslate } from '@shared/session/session-status'
import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@shared/ui'
import { ArrowUp, Square } from '@shared/ui/icons'

export interface ChatComposerPrimaryButtonProps {
  stops: boolean
  sendDisabled: boolean
  disabledReason: string | null
  onSend: () => void
  onStop: () => void
  translate: SessionTranslate
}

/** One round slot: Send while idle or with a draft, Stop while the agent works without one. */
export function ChatComposerPrimaryButton({
  stops,
  sendDisabled,
  disabledReason,
  onSend,
  onStop,
  translate,
}: ChatComposerPrimaryButtonProps) {
  const label = stops ? translate('Stop') : translate('Send')
  const disabled = stops ? false : sendDisabled
  const reasonId = useId()
  const button = (
    <Button
      variant={stops ? 'secondary' : 'primary'}
      size="round"
      className={`chat-composer-primary${stops ? ' border-line-strong bg-panel-raised hover:border-ink/35 hover:bg-line' : ''}`}
      disabled={disabled}
      aria-label={label}
      aria-describedby={disabled && disabledReason !== null ? reasonId : undefined}
      icon={stops ? <Square className="size-3 fill-current" /> : <ArrowUp className="size-4" />}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        // A double-click's second press must not cancel the turn it just started.
        if (event.detail > 1) return
        if (stops) onStop()
        else onSend()
      }}
    />
  )
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          {disabled ? <span className="inline-flex">{button}</span> : button}
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {disabled ? (disabledReason ?? label) : label}
        </TooltipContent>
      </Tooltip>
      {disabled && disabledReason !== null ? (
        <span id={reasonId} className="sr-only">{disabledReason}</span>
      ) : null}
    </>
  )
}
