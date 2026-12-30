import type { ReactNode } from 'react'

import type { ChatAttachment } from '@shared/client/types/chat'
import type { BotGroupMemberPresence } from '@shared/client/types/group'
import type { SessionTranslate } from '@shared/session/session-status'

export const identityComposerTranslate: SessionTranslate = (key, vars) => {
  if (vars === undefined) return key
  return key.replace(/\{(\w+)\}/gu, (match, name: string) => (
    vars[name] === undefined ? match : String(vars[name])
  ))
}

/** One room member as the shared composer needs it for `@` candidates. */
export interface ComposerRoomMember {
  id: string
  name: string
  /** Stable avatar animation seed. */
  botId: string
  avatarShape: string
  avatarColor: string
  avatarSprite?: string
  avatarAccent?: string
  hostName: string
  hostOnline: boolean
  presence: BotGroupMemberPresence
}

export interface ChatComposerRoomConfig {
  groupId: string
  roomName: string
  members: readonly ComposerRoomMember[]
  disabled: boolean
  disabledReason: string | null
  /** Optional Replies picker rendered in the hint row. */
  replies?: ReactNode
  placeholder?: string
  ariaLabel?: string
  translate?: SessionTranslate
}

export interface ChatComposerRoomTransport {
  /** Returns true when the post was accepted; the composer clears the draft then. */
  submit: (text: string, attachmentIds: string[]) => Promise<boolean>
  uploadAttachment: (file: File) => Promise<ChatAttachment>
  deleteAttachment: (attachmentId: string) => Promise<void>
  previewUrl: (attachmentId: string) => string
}

export function roomMemberOffline(member: ComposerRoomMember): boolean {
  return member.presence === 'offline' || !member.hostOnline
}
