import type { BotGroupMember } from '@shared/client/types/group'
import { BotAvatar } from './BotAvatar'
import { memberAvatarState } from './group-status'
import './group.css'

export interface BotGroupFaceMember {
  id: string
  botId: string
  name: string
  avatarShape: string
  avatarColor: string
  presence?: BotGroupMember['presence']
}

export interface BotGroupFacesProps {
  members: readonly BotGroupFaceMember[]
  /** Larger overlapping faces for the room header. */
  large?: boolean
  /** Maximum faces to show. */
  max?: number
  className?: string
}

/** Stacked member faces (up to three by default) for room rows and headers. */
export function BotGroupFaces({ members, large = false, max = 3, className = '' }: BotGroupFacesProps) {
  const shown = members.slice(0, max)
  return (
    <span
      className={`group-faces ${large ? 'group-faces-lg' : ''} ${className}`.trim()}
      aria-hidden="true"
    >
      {shown.map((member) => (
        <BotAvatar
          key={member.id}
          shape={member.avatarShape}
          color={member.avatarColor}
          state={memberAvatarState(member.presence ?? 'idle')}
          seed={member.botId}
        />
      ))}
    </span>
  )
}
