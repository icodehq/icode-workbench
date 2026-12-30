import { useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { startFreshBotChat } from '@shared/client/api/bots'
import type { Bot } from '@shared/client/types/bot'
import type { Session } from '@shared/client/types/session'
import { homeHarnessMismatch } from '@shared/bot/bot-harness'
import { HarnessAvatar, harnessLabel } from '@shared/workbench/harness-avatar'
import { Alert, Button, Dialog } from '@shared/ui'
import { describeBotError } from './form'
import { useT } from '../i18n'

export interface BotHarnessMismatchNoticeProps {
  hostId: string
  bot: Bot
  chat: Session
  onRepaired: (session: Session) => void
  onOpenSettings?: () => void
}

/**
 * Explains that the active Home chat is still bound to a different harness
 * than the Bot setting and lets the user repair it with a fresh Home chat.
 * The repair uses Start fresh (archive old chat, launch with current Bot
 * config, roll back on failure); it never mutates the old Session.
 */
export function BotHarnessMismatchNotice({
  hostId,
  bot,
  chat,
  onRepaired,
  onOpenSettings,
}: BotHarnessMismatchNoticeProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const mismatch = homeHarnessMismatch(bot.harness, chat)
  if (mismatch === null) return null
  const chatAgent = harnessLabel(mismatch.chatHarness)
  const botAgent = harnessLabel(mismatch.botHarness)

  function close(): void {
    if (busy) return
    setOpen(false)
    setError(null)
    setErrorCode(null)
  }

  async function confirm(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    setErrorCode(null)
    try {
      const result = await startFreshBotChat(hostId, bot.id)
      setOpen(false)
      onRepaired(result.session)
    } catch (cause) {
      setErrorCode(cause instanceof ApiError ? cause.code : null)
      setError(describeBotError(cause, t('Could not start a new chat.'), t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Alert
        type="warning"
        showIcon
        message={t('This chat is still using {chatAgent}, but the Bot agent is set to {botAgent}.', { chatAgent, botAgent })}
        action={(
          <span className="flex items-center gap-2">
            <HarnessAvatar harness={mismatch.chatHarness} size={14} />
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => {
                setError(null)
                setErrorCode(null)
                setOpen(true)
              }}
            >
              {t('Start a new chat with {botAgent}', { botAgent })}
            </Button>
          </span>
        )}
      />
      <Dialog
        open={open}
        title={t('Start a new chat with {botAgent}?', { botAgent })}
        onClose={close}
        footer={(
          <>
            <Button variant="ghost" disabled={busy} onClick={close}>{t('Cancel')}</Button>
            <Button variant="primary" loading={busy} onClick={() => { void confirm() }}>
              {t('Start new chat')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <p className="text-[11.5px] leading-relaxed text-muted">
            {t('The current chat uses {chatAgent}. It will be stopped and archived, and a new chat will start with {botAgent}.', { chatAgent, botAgent })}
          </p>
          <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted">
            {t('The old transcript is kept, but the new chat does not inherit its context. Existing group chat seats keep their current agent.')}
          </div>
          {error !== null ? <Alert type="error" showIcon message={error} /> : null}
          {errorCode === 'provider_invalid' && onOpenSettings !== undefined ? (
            <div>
              <Button
                size="sm"
                variant="link"
                disabled={busy}
                onClick={() => {
                  setOpen(false)
                  setError(null)
                  setErrorCode(null)
                  onOpenSettings()
                }}
              >
                {t('Open Bot settings')}
              </Button>
            </div>
          ) : null}
        </div>
      </Dialog>
    </>
  )
}
