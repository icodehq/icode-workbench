import { forwardRef, useEffect, useMemo, useRef, type ReactNode } from 'react'

import { botGroupImagePreviewPath, deleteGroupAttachment, uploadGroupAttachment } from '@shared/client/api/groups'
import type { ChatAttachment } from '@shared/client/types/chat'
import type { BotGroupMember } from '@shared/client/types/group'
import { ChatComposer, type ChatComposerHandle } from '@shared/session/chat/composer/ChatComposer'
import type {
  ChatComposerRoomConfig,
  ChatComposerRoomTransport,
  ComposerRoomMember,
} from '@shared/session/chat/composer/room'
import { useT } from '../i18n'
import { forgetOptimisticGroupAttachment, stageOptimisticGroupAttachment } from './optimistic-attachments'

export interface RoomChatComposerOptions {
  groupId: string
  roomName: string
  members: readonly BotGroupMember[]
  /** True while the room host is offline or the room has no local member. */
  disabled: boolean
  disabledReason: string | null
  /** Optional Replies picker rendered in the composer's hint row. */
  replies?: ReactNode
  onSubmit: (text: string, attachmentIds: string[]) => Promise<boolean>
}

interface AttachmentMeta {
  name: string
  mime: string
  path: string
}

/**
 * Group room adapter for the shared chat composer: maps room members for the
 * `@` picker and builds the group transport (staged uploads, optimistic post
 * previews, delete, preview URLs) over the existing group API.
 */
export function useRoomChatComposer({
  groupId,
  roomName,
  members,
  disabled,
  disabledReason,
  replies,
  onSubmit,
}: RoomChatComposerOptions): { room: ChatComposerRoomConfig; transport: ChatComposerRoomTransport } {
  const t = useT()
  const attachmentMetaRef = useRef(new Map<string, AttachmentMeta>())
  const onSubmitRef = useRef(onSubmit)
  onSubmitRef.current = onSubmit

  useEffect(() => {
    attachmentMetaRef.current = new Map()
  }, [groupId])

  useEffect(() => () => {
    attachmentMetaRef.current.clear()
  }, [])

  const roomMembers = useMemo<ComposerRoomMember[]>(() => members.map((member) => ({
    id: member.id,
    name: member.name,
    botId: member.botId,
    avatarShape: member.avatarShape,
    avatarColor: member.avatarColor,
    avatarSprite: member.avatarSprite,
    avatarAccent: member.avatarAccent,
    hostName: member.hostName,
    hostOnline: member.hostOnline,
    presence: member.presence,
  })), [members])

  const transport = useMemo<ChatComposerRoomTransport>(() => ({
    async submit(text, attachmentIds) {
      for (const attachmentId of attachmentIds) {
        const meta = attachmentMetaRef.current.get(attachmentId)
        if (meta === undefined) continue
        stageOptimisticGroupAttachment({
          id: attachmentId,
          name: meta.name,
          mime: meta.mime,
          previewUrl: botGroupImagePreviewPath(groupId, meta.path),
        })
      }
      try {
        const sent = await onSubmitRef.current(text, attachmentIds)
        if (!sent) {
          for (const attachmentId of attachmentIds) forgetOptimisticGroupAttachment(attachmentId)
        } else {
          for (const attachmentId of attachmentIds) attachmentMetaRef.current.delete(attachmentId)
        }
        return sent
      } catch (cause) {
        for (const attachmentId of attachmentIds) forgetOptimisticGroupAttachment(attachmentId)
        throw cause
      }
    },
    async uploadAttachment(file) {
      const result = await uploadGroupAttachment(groupId, file)
      const attachment = result.attachment
      attachmentMetaRef.current.set(attachment.attachmentId, {
        name: attachment.name,
        mime: attachment.mime,
        path: attachment.path,
      })
      return {
        attachmentId: attachment.attachmentId,
        name: attachment.name,
        mime: attachment.mime,
        size: attachment.size,
        createdAt: attachment.createdAt,
      } satisfies ChatAttachment
    },
    async deleteAttachment(attachmentId) {
      await deleteGroupAttachment(groupId, attachmentId)
      attachmentMetaRef.current.delete(attachmentId)
      forgetOptimisticGroupAttachment(attachmentId)
    },
    previewUrl(attachmentId) {
      const meta = attachmentMetaRef.current.get(attachmentId)
      return meta === undefined ? '' : botGroupImagePreviewPath(groupId, meta.path)
    },
  }), [groupId])

  const room = useMemo<ChatComposerRoomConfig>(() => ({
    groupId,
    roomName,
    members: roomMembers,
    disabled,
    disabledReason,
    replies,
    placeholder: t('Message {name} — @ to mention a bot, @everyone for all', { name: roomName }),
    ariaLabel: t('Message {name}', { name: roomName }),
    translate: t,
  }), [disabled, disabledReason, groupId, replies, roomName, roomMembers, t])

  return { room, transport }
}

export interface BotGroupRoomComposerProps extends RoomChatComposerOptions {}

/** Group room composer: the shared `ChatComposer` wired to the room transport. */
export const BotGroupRoomComposer = forwardRef<ChatComposerHandle, BotGroupRoomComposerProps>(
  function BotGroupRoomComposer(props, ref) {
    const { room, transport } = useRoomChatComposer(props)
    return <ChatComposer ref={ref} room={room} transport={transport} />
  },
)
