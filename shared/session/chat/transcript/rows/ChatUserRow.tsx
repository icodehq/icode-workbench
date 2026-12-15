import { useState } from 'react'

import type { ChatRow } from '@shared/chat/projection'
import type { ChatUserAttachment } from '@shared/chat/types'
import { useT, type Translator } from '@shared/i18n'
import { Button, Dialog } from '@shared/ui'
import { ImageOff } from '@shared/ui/icons'

import { ChatCopyButton } from '../actions/ChatCopyButton'
import { ChatMessageTimestamp } from '../actions/ChatMessageTimestamp'

function isImageAttachment(
  attachment: ChatUserAttachment,
): attachment is ChatUserAttachment & { attachmentId: string; mime: string } {
  return attachment.attachmentId !== undefined && attachment.attachmentId !== ''
    && attachment.mime !== undefined && attachment.mime.startsWith('image/')
}

function UserAttachmentThumbnail({
  attachment,
  src,
  translate,
}: {
  attachment: ChatUserAttachment & { attachmentId: string; mime: string }
  src: string
  translate: Translator
}) {
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const viewLabel = `${translate('View image')}: ${attachment.name}`
  return (
    <>
      <Button
        variant="secondary"
        size="icon"
        title={attachment.name}
        aria-label={viewLabel}
        className="chat-row-attachment-image size-16 overflow-hidden rounded-md border-line bg-panel-raised p-0 text-muted pointer-coarse:size-16"
        onClick={() => setOpen(true)}
      >
        {failed ? (
          <ImageOff className="size-4" aria-hidden="true" />
        ) : (
          <img
            src={src}
            alt={attachment.name}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
            onError={() => setFailed(true)}
          />
        )}
      </Button>
      <Dialog open={open} title={attachment.name} onClose={() => setOpen(false)} className="max-w-3xl">
        {failed ? (
          <p className="py-8 text-center text-label text-muted">{translate('Preview unavailable')}</p>
        ) : (
          <img
            src={src}
            alt={attachment.name}
            className="mx-auto max-h-[70vh] w-auto max-w-full object-contain"
          />
        )}
      </Dialog>
    </>
  )
}

export function ChatUserRow({
  row,
  attachmentPreviewPath,
}: {
  row: Extract<ChatRow, { kind: 'user' }>
  attachmentPreviewPath: (attachmentId: string) => string
}) {
  const translate = useT()
  const attachments = row.attachments ?? []
  const hasText = row.text.trim() !== ''
  const showMeta = row.pending === true || hasText || row.timestamp !== undefined
  return (
    <div
      className={`chat-row chat-user ${row.pending ? 'chat-pending' : ''}`}
      data-chat-message-id={hasText ? row.id : undefined}
    >
      {attachments.length > 0 ? (
        <div className="chat-row-attachments">
          {attachments.map((attachment, index) => (
            isImageAttachment(attachment) ? (
              <UserAttachmentThumbnail
                key={`${attachment.attachmentId}:${index}`}
                attachment={attachment}
                src={attachmentPreviewPath(attachment.attachmentId)}
                translate={translate}
              />
            ) : (
              <span key={`${attachment.name}:${index}`} className="chat-row-attachment">
                {attachment.name}
              </span>
            )
          ))}
        </div>
      ) : null}
      {row.text !== '' ? <div className="chat-user-text">{row.text}</div> : null}
      {showMeta ? (
        <div
          className={`chat-user-meta${row.pending ? ' is-sending' : ' is-hover-only'}`}
          data-chat-find-skip=""
        >
          {hasText ? (
            <ChatCopyButton
              text={row.text}
              className={row.pending ? 'is-hover-only' : undefined}
            />
          ) : null}
          {row.pending ? (
            <span className="chat-user-sending">{translate('Sending…')}</span>
          ) : (
            <ChatMessageTimestamp timestamp={row.timestamp} focusable />
          )}
        </div>
      ) : null}
    </div>
  )
}
