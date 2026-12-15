import { useCallback, useEffect, useRef, useState } from 'react'

import { writeClipboardText } from '@shared/clipboard/text'
import { useT } from '@shared/i18n'
import { Check, Copy } from '@shared/ui/icons'

export interface ChatCopyButtonProps {
  text: string
  /** What this button copies when it is not the whole message. */
  label?: string
  platformLineEndings?: boolean
  className?: string
}

/** Copies inline; the icon becomes a check for 1.5s without a toast. */
export function ChatCopyButton({
  text,
  label: copyLabel,
  platformLineEndings = false,
  className,
}: ChatCopyButtonProps) {
  const translate = useT()
  const [copied, setCopied] = useState(false)
  const resetTimerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
  }, [])

  const handleCopy = useCallback(async () => {
    try {
      await writeClipboardText(text, { code: platformLineEndings })
      setCopied(true)
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null
        setCopied(false)
      }, 1500)
    } catch {
      // Clipboard writes are best-effort when the window is unfocused.
    }
  }, [platformLineEndings, text])

  const accessible = copied
    ? translate('Copied')
    : (copyLabel ?? translate('Copy message'))

  return (
    <button
      type="button"
      className={`chat-action-button chat-copy-button${copied ? ' is-copied' : ''}${className === undefined ? '' : ' ' + className}`}
      aria-label={accessible}
      title={accessible}
      onClick={() => void handleCopy()}
    >
      {copied
        ? <Check className="size-3.5" aria-hidden="true" />
        : <Copy className="size-3.5" aria-hidden="true" />}
    </button>
  )
}
