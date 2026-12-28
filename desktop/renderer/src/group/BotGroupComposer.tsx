import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

import { appendGroupMention } from '@shared/bot/group-mentions'
import { botGroupImagePreviewPath, deleteGroupAttachment, uploadGroupAttachment } from '@shared/client/api/groups'
import type { ChatAttachment } from '@shared/client/types/chat'
import {
  ChatAttachmentStrip,
  type ChatAttachmentUpload,
} from '@shared/session/chat/composer/ChatAttachmentStrip'
import {
  CHAT_IMAGE_TOO_LARGE_MESSAGE,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_IMAGES,
  TOO_MANY_CHAT_IMAGES_MESSAGE,
  UNSUPPORTED_CHAT_IMAGE_MESSAGE,
  isChatImageMime,
} from '@shared/session/chat/composer/image-attachments'
import { Button, Textarea, Tooltip, TooltipContent, TooltipTrigger } from '@shared/ui'
import { ArrowUp } from '@shared/ui/icons'
import { useT } from '../i18n'
import { forgetOptimisticGroupAttachment, stageOptimisticGroupAttachment } from './optimistic-attachments'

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
  groupId: string
  roomName: string
  members: readonly BotGroupComposerMember[]
  /** True while the room host is offline or the room has no local member. */
  disabled: boolean
  disabledReason: string | null
  /** Optional Replies picker rendered in the composer's hint row. */
  replies?: ReactNode
  onSubmit: (text: string, attachmentIds: string[]) => Promise<boolean>
}

interface GroupComposerAttachment extends ChatAttachment {
  /** Workspace-relative path used for the room preview endpoint. */
  path: string
}

/**
 * Group room composer: Markdown post with mention chips that append `@Name`
 * to the draft. Images pasted from the clipboard stage in the room's shared
 * workspace and are sent with the post; plain-text paste stays native.
 */
export const BotGroupComposer = forwardRef<BotGroupComposerHandle, BotGroupComposerProps>(
  function BotGroupComposer({ groupId, roomName, members, disabled, disabledReason, replies, onSubmit }, ref) {
    const t = useT()
    const [draft, setDraft] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const [attachments, setAttachments] = useState<GroupComposerAttachment[]>([])
    const [uploads, setUploads] = useState<ChatAttachmentUpload[]>([])
    const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(() => new Map())
    const [attachmentError, setAttachmentError] = useState<string | null>(null)
    const draftRef = useRef('')
    const inputRef = useRef<HTMLTextAreaElement | null>(null)
    const attachmentsRef = useRef<GroupComposerAttachment[]>([])
    const uploadsRef = useRef<ChatAttachmentUpload[]>([])
    const previewsRef = useRef<ReadonlyMap<string, string>>(previews)
    const objectUrlsRef = useRef(new Set<string>())
    const uploadSequenceRef = useRef(0)

    useEffect(() => () => {
      for (const url of objectUrlsRef.current) URL.revokeObjectURL(url)
      objectUrlsRef.current.clear()
    }, [])

    function updateAttachments(next: GroupComposerAttachment[]): void {
      attachmentsRef.current = next
      setAttachments(next)
    }

    function updatePreviews(next: Map<string, string>): void {
      previewsRef.current = next
      setPreviews(next)
    }

    function rememberPreview(attachmentId: string, url: string): void {
      const next = new Map(previewsRef.current)
      next.set(attachmentId, url)
      updatePreviews(next)
    }

    function dropPreview(attachmentId: string): void {
      const url = previewsRef.current.get(attachmentId)
      if (url === undefined) return
      const next = new Map(previewsRef.current)
      next.delete(attachmentId)
      updatePreviews(next)
      if (objectUrlsRef.current.delete(url)) URL.revokeObjectURL(url)
    }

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

    async function attachFiles(files: File[]): Promise<void> {
      if (files.length === 0 || disabled || submitting) return
      setAttachmentError(null)
      const supported: File[] = []
      let unsupported = false
      let tooLarge = false
      for (const file of files) {
        if (!isChatImageMime(file.type)) {
          unsupported = true
          continue
        }
        if (file.size > MAX_CHAT_IMAGE_BYTES) {
          tooLarge = true
          continue
        }
        supported.push(file)
      }
      if (supported.length === 0) {
        if (unsupported) setAttachmentError(UNSUPPORTED_CHAT_IMAGE_MESSAGE)
        else if (tooLarge) setAttachmentError(CHAT_IMAGE_TOO_LARGE_MESSAGE)
        return
      }
      const total = attachmentsRef.current.length + uploadsRef.current.length
      if (total + supported.length > MAX_CHAT_IMAGES) {
        setAttachmentError(TOO_MANY_CHAT_IMAGES_MESSAGE)
        return
      }
      if (unsupported) setAttachmentError(UNSUPPORTED_CHAT_IMAGE_MESSAGE)
      else if (tooLarge) setAttachmentError(CHAT_IMAGE_TOO_LARGE_MESSAGE)
      for (const file of supported) {
        const uploadId = `upload-${++uploadSequenceRef.current}`
        // Mint the preview before uploading so the tile shows the pasted
        // image immediately; the host copy takes over after a reload.
        const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null
        if (url !== null) objectUrlsRef.current.add(url)
        const entry: ChatAttachmentUpload = { id: uploadId, name: file.name || 'image', url }
        uploadsRef.current = [...uploadsRef.current, entry]
        setUploads(uploadsRef.current)
        try {
          const result = await uploadGroupAttachment(groupId, file)
          const attachment: GroupComposerAttachment = {
            attachmentId: result.attachment.attachmentId,
            name: result.attachment.name,
            mime: result.attachment.mime,
            size: result.attachment.size,
            createdAt: result.attachment.createdAt,
            path: result.attachment.path,
          }
          if (url !== null) rememberPreview(attachment.attachmentId, url)
          updateAttachments([...attachmentsRef.current, attachment])
        } catch (cause) {
          if (url !== null && objectUrlsRef.current.delete(url)) URL.revokeObjectURL(url)
          setAttachmentError(cause instanceof Error ? cause.message : 'The image could not be attached.')
        } finally {
          uploadsRef.current = uploadsRef.current.filter((upload) => upload.id !== uploadId)
          setUploads(uploadsRef.current)
        }
      }
    }

    function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>): void {
      const files = Array.from(event.clipboardData.files)
      if (files.length === 0) return
      event.preventDefault()
      void attachFiles(files)
    }

    async function removeAttachment(attachmentId: string): Promise<void> {
      setAttachmentError(null)
      try {
        await deleteGroupAttachment(groupId, attachmentId)
        updateAttachments(attachmentsRef.current.filter((attachment) => attachment.attachmentId !== attachmentId))
        dropPreview(attachmentId)
        forgetOptimisticGroupAttachment(attachmentId)
      } catch (cause) {
        setAttachmentError(cause instanceof Error ? cause.message : 'The image could not be removed.')
      }
    }

    const trimmed = draft.trim()
    const uploading = uploads.length > 0
    const canSend = !disabled && !submitting && !uploading && (trimmed !== '' || attachments.length > 0)

    async function submit(): Promise<void> {
      if (!canSend) return
      const text = trimmed
      const ids = attachments.map((attachment) => attachment.attachmentId)
      for (const attachment of attachments) {
        stageOptimisticGroupAttachment({
          id: attachment.attachmentId,
          name: attachment.name,
          mime: attachment.mime,
          previewUrl: previewsRef.current.get(attachment.attachmentId) ?? null,
        })
      }
      setSubmitting(true)
      try {
        let sent = false
        try {
          sent = await onSubmit(text, ids)
        } catch (cause) {
          for (const id of ids) forgetOptimisticGroupAttachment(id)
          throw cause
        }
        if (sent) {
          for (const attachment of attachments) {
            const url = previewsRef.current.get(attachment.attachmentId)
            if (url !== undefined && objectUrlsRef.current.delete(url)) URL.revokeObjectURL(url)
          }
          updateDraft('')
          updateAttachments([])
          updatePreviews(new Map())
          setAttachmentError(null)
        } else {
          for (const id of ids) forgetOptimisticGroupAttachment(id)
        }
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
      : uploading
        ? t('Wait for images to finish uploading')
        : trimmed === '' && attachments.length === 0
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
            <ChatAttachmentStrip
              attachments={attachments}
              uploads={uploads}
              previewUrls={previews}
              previewPath={(attachmentId) => {
                const attachment = attachments.find((entry) => entry.attachmentId === attachmentId)
                return attachment === undefined ? '' : botGroupImagePreviewPath(groupId, attachment.path)
              }}
              error={attachmentError}
              disabled={disabled || submitting}
              onRemove={(attachmentId) => { void removeAttachment(attachmentId) }}
              translate={t}
            />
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
              onPaste={handlePaste}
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
