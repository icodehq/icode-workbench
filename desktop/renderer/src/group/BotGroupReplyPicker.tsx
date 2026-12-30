import { useState } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import type { BotGroup, BotGroupReplyMode } from '@shared/client/types/group'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/ui'
import { ChevronDown, Users } from '@shared/ui/icons'
import { useT } from '../i18n'
import { replyModeLabel } from './form'

export interface BotGroupReplyPickerProps {
  group: BotGroup
  /** Persists the new mode; returns false when the API rejected it. */
  onChange: (mode: BotGroupReplyMode) => Promise<boolean>
}

/**
 * "Replies: Nova" control near the composer. Changes who answers posts that
 * mention nobody.
 */
export function BotGroupReplyPicker({ group, onChange }: BotGroupReplyPickerProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const mode = group.replyMode
  const label = replyModeLabel(mode, group.members, t)
  const member = mode.kind === 'bot'
    ? group.members.find((candidate) => candidate.botId === mode.botId)
    : undefined
  const selectedValue = mode.kind === 'all'
    ? 'all'
    : mode.kind === 'bot' && member !== undefined
      ? `bot:${member.botId}`
      : 'mentions'

  async function choose(next: BotGroupReplyMode): Promise<void> {
    if (saving || selectedValue === (next.kind === 'bot' ? `bot:${next.botId}` : next.kind)) {
      return
    }
    setSaving(true)
    try {
      await onChange(next)
    } finally {
      setSaving(false)
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && !saving)}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          loading={saving}
          aria-label={t('Replies: {value}', { value: label })}
          data-group-replies=""
          className="max-w-64"
        >
          <span className="text-muted">{t('Replies:')}{' '}</span>
          <span className="truncate text-ink" title={label}>{label}</span>
          {!saving ? <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" /> : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="w-64 max-w-[calc(100vw-1rem)]"
      >
        <DropdownMenuLabel>{t('Who replies by default')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={selectedValue}>
          <DropdownMenuRadioItem
            value="all"
            onSelect={() => { void choose({ kind: 'all' }) }}
          >
            <Users className="size-5 p-0.5 text-muted" aria-hidden="true" />
            {t('All bots')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem
            value="mentions"
            onSelect={() => { void choose({ kind: 'mentions' }) }}
          >
            <span aria-hidden="true" className="grid size-5 place-items-center font-mono text-[13px] text-muted">@</span>
            {t('Only when mentioned')}
          </DropdownMenuRadioItem>
          {group.members.length > 0 ? <DropdownMenuSeparator /> : null}
          {group.members.map((candidate) => (
            <DropdownMenuRadioItem
              key={candidate.id}
              value={`bot:${candidate.botId}`}
              textValue={candidate.name}
              onSelect={() => { void choose({ kind: 'bot', botId: candidate.botId }) }}
            >
              <BotAvatar
                sprite={candidate.avatarSprite}
                accent={candidate.avatarAccent}
                shape={candidate.avatarShape}
                color={candidate.avatarColor}
                name={candidate.name}
                role={candidate.role}
                seed={candidate.botId}
                variant="compact"
                className="size-5"
              />
              <span className="truncate" title={candidate.name}>{candidate.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
