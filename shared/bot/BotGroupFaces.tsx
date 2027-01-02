import type { BotGroupMemberPresence } from '@shared/client/types/group'
import { useT } from '@shared/i18n'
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
  /** Larger cluster for the room header (44px slot). */
  large?: boolean
  /** Maximum faces shown before the +N counter. */
  max?: number
  className?: string
}

interface FaceSpot {
  left: number
  top: number
  z: number
}

/** Normalized positions inside the 36px slot. */
const SPOTS: Record<1 | 2 | 3, readonly FaceSpot[]> = {
  1: [{ left: 16.667, top: 16.667, z: 1 }],
  2: [
    { left: 5.556, top: 27.778, z: 2 },
    { left: 33.333, top: 5.556, z: 1 },
  ],
  3: [
    { left: 0, top: 16.667, z: 1 },
    { left: 33.333, top: 5.556, z: 2 },
    { left: 16.667, top: 33.333, z: 3 },
  ],
}

/**
 * A room's overlapping member circles: up to `max` round 24px faces inside one
 * avatar slot, separated by a 2px cutout ring, with a small circular `+N`
 * badge for the rest. No braces and no tiny 19px sprites.
 */
export function BotGroupFaces({ members, large = false, max = 3, className = '' }: BotGroupFacesProps) {
  const t = useT()
  const limit = Math.max(0, max)
  const shown = members.slice(0, limit)
  const hidden = Math.max(0, members.length - shown.length)
  const spots = shown.length === 0 ? [] : SPOTS[shown.length as 1 | 2 | 3] ?? SPOTS[3]
  const names = shown.map((member) => member.name.trim()).filter((name) => name !== '')
  const accessibleLabel = names.length === 0
    ? t('Group chat')
    : hidden > 0
      ? `${names.join(', ')} +${hidden}`
      : names.join(', ')
  return (
    <span
      role="img"
      aria-label={accessibleLabel}
      className={`group-faces ${large ? 'group-faces-lg' : ''} ${shown.length === 0 ? 'is-empty' : ''} ${className}`.trim()}
    >
      {shown.length === 0 ? (
        <span className="group-faces-empty" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="9" cy="8" r="3" />
            <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
            <path d="M16 5.5a3 3 0 0 1 0 5.8M17.5 14.2A5.5 5.5 0 0 1 20.5 19" />
          </svg>
        </span>
      ) : null}
      {shown.map((member, index) => {
        const spot = spots[index] ?? SPOTS[3][0]!
        return (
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
            style={{
              left: `${String(spot.left)}%`,
              top: `${String(spot.top)}%`,
              zIndex: spot.z,
            }}
          />
        )
      })}
      {hidden > 0 ? (
        <span className="group-faces-more" aria-hidden="true">+{hidden}</span>
      ) : null}
    </span>
  )
}
