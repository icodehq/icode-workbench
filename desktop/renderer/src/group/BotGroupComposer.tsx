import {
  forwardRef,
  useImperativeHandle,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

import { appendGroupMention } from '@shared/bot/group-mentions'
import { Button, Textarea, Tooltip, TooltipContent, TooltipTrigger } from '@shared/ui'
import { ArrowUp } from '@shared/ui/icons'
import { useT } from '../i18n'

export interface BotGroupComposerHandle {
  /** Append `@Name ` to the draft (used by mention chips and the member menu). */
  insertMention: (name: string) => void
  focus: () => void
}

export interface BotGroupComposerMember {
  id: string
  name: string
}

export interface BotGroupComposerProps {
  roomName: string
  members: readonly BotGroupComposerMember[]
  /** True while the room host is offline or the room has no local member. */
  disabled: boolean
  disabledReason: string | null
  /** Optional Replies picker rendered in the composer's hint row. */
  replies?: ReactNode
  onSubmit: (text: string) => Promise<boolean>
}

/**
 * Group room composer: plain-text Markdown post with mention chips that append
 * `@Name` to the draft. Posts are text-only for now; the attach action is
 * intentionally absent rather than a placeholder.
 */
export const BotGroupComposer = forwardRef<BotGroupComposerHandle, BotGroupComposerProps>(
  function BotGroupComposer({ roomName, members, disabled, disabledReason, replies, onSubmit }, ref) {
    const t = useT()
    const [draft, setDraft] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const draftRef = useRef('')
    const inputRef = useRef<HTMLTextAreaElement | null>(null)

    function updateDraft(next: string): void {
      draftRef.current = next
      setDraft(next)
    }

    function focusEditor(): void {
      const element = inputRef.current
      if (element === null) return
      element.focus()
      const end = element.value.length
      try {
        element.setSelectionRange(end, end)
      } catch {
        // Some input types do not support selection ranges.
      }
    }

    function insertMention(name: string): void {
      updateDraft(appendGroupMention(draftRef.current, name))
      window.requestAnimationFrame(focusEditor)
    }

    useImperativeHandle(ref, () => ({
      insertMention,
      focus: focusEditor,
    }))

    const trimmed = draft.trim()
    const canSend = !disabled && !submitting && trimmed !== ''

    async function submit(): Promise<void> {
      if (!canSend) return
      const text = trimmed
      setSubmitting(true)
      try {
        const sent = await onSubmit(text)
        if (sent) updateDraft('')
      } finally {
        setSubmitting(false)
        window.requestAnimationFrame(focusEditor)
      }
    }

    function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
      if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
      event.preventDefault()
      void submit()
    }

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
      event.preventDefault()
      void submit()
    }

    const sendLabel = t('Send')
    const sendDisabled = !canSend
    const sendReason = disabled
      ? disabledReason ?? t('Posting is unavailable')
      : trimmed === ''
        ? t('Type a message to send')
        : null
    const sendButton = (
      <Button
        type="submit"
        variant="primary"
        size="round"
        disabled={sendDisabled}
        aria-label={sendLabel}
        icon={<ArrowUp className="size-4" />}
      />
    )

    return (
      <>
        <div className="group-mention-hint" aria-label={t('Mention a member')}>
          <span className="group-mention-label">{t('Mention')}</span>
          {members.map((member) => (
            <button
              key={member.id}
              type="button"
              className="group-mention-chip"
              disabled={disabled}
              data-group-mention={`@${member.name}`}
              onClick={() => insertMention(member.name)}
            >
              @{member.name}
            </button>
          ))}
          <button
            type="button"
            className="group-mention-chip"
            disabled={disabled}
            data-group-mention="@everyone"
            onClick={() => insertMention('everyone')}
          >
            @everyone
          </button>
        </div>
        <form className="chat-composer" onSubmit={handleSubmit} aria-label={t('Message {name}', { name: roomName })}>
          <div className="chat-composer-card">
            <Textarea
              ref={inputRef}
              value={draft}
              autoSize={{ minRows: 1, maxRows: 10 }}
              bordered={false}
              disabled={disabled || submitting}
              placeholder={t('Message {name} — @ to mention a bot, @everyone for all', { name: roomName })}
              aria-label={t('Message {name}', { name: roomName })}
              title={disabled ? disabledReason ?? undefined : undefined}
              className="min-h-[28px] px-1.5 py-1.5 text-[12.5px] leading-relaxed"
              onChange={(event) => updateDraft(event.currentTarget.value)}
              onKeyDown={handleKeyDown}
            />
            <div className="flex flex-wrap items-center gap-x-1 gap-y-1 pt-0.5">
              <div className="flex min-w-0 items-center gap-1">
                {replies}
                <span className="group-composer-hint">{t('Bots reply under your post')}</span>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                {sendDisabled && sendReason !== null ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex">{sendButton}</span>
                    </TooltipTrigger>
                    <TooltipContent side="top" sideOffset={4}>{sendReason}</TooltipContent>
                  </Tooltip>
                ) : sendButton}
              </div>
            </div>
          </div>
        </form>
      </>
    )
  },
)
