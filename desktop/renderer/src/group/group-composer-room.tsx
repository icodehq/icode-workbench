import { forwardRef, useEffect, useMemo, useRef, type ReactNode } from 'react'

import { botGroupImagePreviewPath, deleteGroupAttachment, uploadGroupAttachment } from '@shared/client/api/groups'
import type { ChatAttachment } from '@shared/client/types/chat'
import type { BotGroupMember, BotGroupReplyMode } from '@shared/client/types/group'
import {
  groupAudienceLabel,
  resolveGroupAudiencePreview,
  type GroupAudienceMember,
} from '@shared/group/audience'
import { seatViewFor, type GroupSeatCollection } from '@shared/group/group-view-model'
import { ChatComposer, type ChatComposerHandle } from '@shared/session/chat/composer/ChatComposer'
import { permissionModeLabel } from '@shared/session/chat/composer/permission-modes'
import type {
  ChatComposerRoomAudience,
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
  /** Default responder for drafts without mentions; enables live audience preview. */
  replyMode?: BotGroupReplyMode
  /** Seat views power single-recipient context usage and model/permission meta. */
  seats?: GroupSeatCollection
  /** Persists the draft per room in localStorage. */
  draftScopeKey?: string
  /** Escape while the member picker is closed. */
  onEscape?: () => void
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
  replyMode,
  seats,
  draftScopeKey,
  onEscape,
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

  const audienceMembers = useMemo<GroupAudienceMember[]>(() => members.map((member) => ({
    id: member.id,
    name: member.name,
    botId: member.botId,
  })), [members])

  const audienceFor = useMemo<ChatComposerRoomConfig['audienceFor']>(() => {
    if (replyMode === undefined) return undefined
    return (draft: string, hasAttachments: boolean): ChatComposerRoomAudience => {
      const preview = resolveGroupAudiencePreview(draft, audienceMembers, replyMode, hasAttachments)
      const single = preview.recipients.length === 1 ? preview.recipients[0] : undefined
      const seat = single === undefined ? undefined : seatViewFor(seats, single.id)
      let text: string
      if (preview.command !== null) {
        text = preview.kind === 'mentions-only' || preview.recipients.length === 0
          ? `${t('No bot asked')} · /${preview.command.name}`
          : `/${preview.command.name} → ${groupAudienceLabel(preview, t)}`
      } else if (preview.kind === 'mentions-only') {
        text = t('Only when mentioned')
      } else if (preview.recipients.length === 0) {
        text = t('No bot asked')
      } else {
        text = t('Sends to {audience}', { audience: groupAudienceLabel(preview, t) })
      }
      const bare = preview.kind === 'mentions-only' || preview.recipients.length === 0
      const permissionMode = seat?.session?.effectivePermissionMode ?? seat?.session?.permissionMode
      const metaParts = [
        seat?.harness?.label ?? '',
        permissionMode === undefined ? '' : permissionModeLabel(permissionMode, t),
      ].filter((part) => part !== '')
      return {
        label: (
          <span
            className={`group-audience${bare ? ' is-bare' : ''}`}
            data-group-audience={preview.kind}
            data-group-audience-command={preview.command?.name}
          >
            {text}
          </span>
        ),
        contextUsage: single === undefined ? null : seat?.viewModel?.context.usage ?? null,
        recipientMeta: single === undefined ? null : (
          <span className="group-recipient-meta" data-group-recipient={single.id} title={metaParts.join(' · ')}>
            {metaParts.join(' · ')}
          </span>
        ),
      }
    }
  }, [audienceMembers, replyMode, seats, t])

  const room = useMemo<ChatComposerRoomConfig>(() => ({
    groupId,
    roomName,
    members: roomMembers,
    disabled,
    disabledReason,
    replies,
    ...(audienceFor === undefined ? {} : { audienceFor }),
    ...(draftScopeKey === undefined || draftScopeKey === '' ? {} : { draftScopeKey }),
    ...(onEscape === undefined ? {} : { onEscape }),
    placeholder: t('Message {name} — @ to mention a bot, @everyone for all', { name: roomName }),
    ariaLabel: t('Message {name}', { name: roomName }),
    translate: t,
  }), [audienceFor, disabled, disabledReason, draftScopeKey, groupId, onEscape, replies, roomName, roomMembers, t])

  return { room, transport }
}

export interface BotGroupRoomComposerProps extends RoomChatComposerOptions {
  /** False while a file tab or subagent view hides the room chat. */
  visible?: boolean
}

/** Group room composer: the shared `ChatComposer` wired to the room transport. */
export const BotGroupRoomComposer = forwardRef<ChatComposerHandle, BotGroupRoomComposerProps>(
  function BotGroupRoomComposer(props, ref) {
    const { room, transport } = useRoomChatComposer(props)
    return <ChatComposer ref={ref} room={room} transport={transport} visible={props.visible} />
  },
)
