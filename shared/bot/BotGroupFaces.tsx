import type { BotGroupMemberPresence } from '@shared/client/types/group'
import { BotAvatar } from './BotAvatar'
import './group.css'

export interface BotGroupFaceMember {
  id: string
  botId: string
  name: string
  role?: string
  avatarSprite?: string
  avatarAccent?: string
  avatarShape: string
  avatarColor: string
  /** Kept for call-site compatibility; presence never changes the sprite. */
  presence?: BotGroupMemberPresence
}

export interface BotGroupFacesProps {
  members: readonly BotGroupFaceMember[]
  /** Larger faces for the room header (22px art). */
  large?: boolean
  /** Maximum faces shown between the braces before the +N counter. */
  max?: number
  className?: string
}

function GroupBrace({ open }: { open: boolean }) {
  const path = open
    ? 'M6.3 1.2H5.2C3.4 1.2 2.8 2.5 2.8 4.2V9.4C2.8 11.4 2.1 12 0.6 12C2.1 12 2.8 12.6 2.8 14.6V19.8C2.8 21.5 3.4 22.8 5.2 22.8H6.3'
    : 'M1.7 1.2H2.8C4.6 1.2 5.2 2.5 5.2 4.2V9.4C5.2 11.4 5.9 12 7.4 12C5.9 12 5.2 12.6 5.2 14.6V19.8C5.2 21.5 4.6 22.8 2.8 22.8H1.7'
  return (
    <svg className="group-faces-brace" viewBox="0 0 8 24" aria-hidden="true" focusable="false">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Prompt Sprite group mark: `{` + up to `max` compact member sprites + `}` +
 * a mono `+N` counter for the rest. Works for 0, 1, 2, 3 and 5+ members; the
 * braces keep the row from collapsing when a room has no members yet.
 */
export function BotGroupFaces({ members, large = false, max = 3, className = '' }: BotGroupFacesProps) {
  const shown = members.slice(0, Math.max(0, max))
  const hidden = Math.max(0, members.length - shown.length)
  return (
    <span
      className={`group-faces ${large ? 'group-faces-lg' : ''} ${shown.length === 0 ? 'is-empty' : ''} ${className}`.trim()}
      aria-hidden="true"
    >
      <GroupBrace open />
      {shown.map((member) => (
        <BotAvatar
          key={member.id}
          sprite={member.avatarSprite}
          accent={member.avatarAccent}
          shape={member.avatarShape}
          color={member.avatarColor}
          name={member.name}
          role={member.role}
          seed={member.botId}
          variant="compact"
          className="group-faces-avatar"
        />
      ))}
      <GroupBrace open={false} />
      {hidden > 0 ? <span className="group-faces-more">+{hidden}</span> : null}
    </span>
  )
}
