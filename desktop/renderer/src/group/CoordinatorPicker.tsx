import { BotAvatar } from '@shared/bot/BotAvatar'
import type { BotGroupReplyMode } from '@shared/client/types/group'
import { cn } from '@shared/ui'
import { Users } from '@shared/ui/icons'
import { useT } from '../i18n'

export interface CoordinatorOption {
  key: string
  botId: string
  name: string
  role: string
  avatarShape: string
  avatarColor: string
  avatarSprite?: string
  avatarAccent?: string
}

export interface CoordinatorPickerProps {
  /** Selected members, in selection order. */
  options: readonly CoordinatorOption[]
  value: BotGroupReplyMode
  onChange: (mode: BotGroupReplyMode) => void
  disabled?: boolean
}

/**
 * Flat radio pills for who answers unaddressed posts: a selected member (the
 * Coordinator / 总管), all bots, or only when mentioned.
 */
export function CoordinatorPicker({ options, value, onChange, disabled = false }: CoordinatorPickerProps) {
  const t = useT()
  if (options.length === 0) {
    return (
      <p className="text-[11px] leading-snug text-muted">
        {t('Pick members first to choose a coordinator.')}
      </p>
    )
  }
  const pill = (checked: boolean) => cn(
    'inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-[11px] transition-colors',
    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50',
    checked
      ? 'border-accent bg-panel-raised text-ink'
      : 'border-line text-muted hover:bg-panel-raised hover:text-ink',
  )
  return (
    <div
      role="radiogroup"
      aria-label={t('Coordinator')}
      className="flex flex-wrap gap-1.5"
    >
      {options.map((option) => {
        const checked = value.kind === 'bot' && value.botId === option.botId
        return (
          <button
            key={option.key}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={option.name}
            title={option.role !== '' ? option.role : option.name}
            disabled={disabled}
            data-coordinator-bot={option.botId}
            className={pill(checked)}
            onClick={() => onChange({ kind: 'bot', botId: option.botId })}
          >
            <BotAvatar
              sprite={option.avatarSprite}
              accent={option.avatarAccent}
              shape={option.avatarShape}
              color={option.avatarColor}
              name={option.name}
              role={option.role}
              seed={option.botId}
              variant="compact"
              className="h-4 w-4 shrink-0"
            />
            <span className="truncate">{option.name}</span>
          </button>
        )
      })}
      <button
        type="button"
        role="radio"
        aria-checked={value.kind === 'all'}
        disabled={disabled}
        data-coordinator-bot="all"
        className={pill(value.kind === 'all')}
        onClick={() => onChange({ kind: 'all' })}
      >
        <Users className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t('All bots')}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value.kind === 'mentions'}
        disabled={disabled}
        data-coordinator-bot="mentions"
        className={pill(value.kind === 'mentions')}
        onClick={() => onChange({ kind: 'mentions' })}
      >
        <span aria-hidden="true" className="font-mono text-[11px]">@</span>
        {t('Only when mentioned')}
      </button>
    </div>
  )
}
