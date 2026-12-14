import { useState } from 'react'

import type { ChatAttachment } from '@shared/client/types/chat'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button, Dialog } from '@shared/ui'
import { ImageOff, X } from '@shared/ui/icons'

export interface ChatAttachmentUpload {
  id: string
  name: string
  /** Local object URL, so the thumbnail appears before the upload settles. */
  url: string | null
}

export interface ChatAttachmentStripProps {
  attachments: ChatAttachment[]
  uploads: ChatAttachmentUpload[]
  /** Object URLs minted from the picked files, keyed by attachment id. */
  previewUrls: ReadonlyMap<string, string>
  /** Host URL for an attachment restored after a reload. */
  previewPath: (attachmentId: string) => string
  error: string | null
  disabled: boolean
  onRemove: (attachmentId: string) => void
  translate: SessionTranslate
}

function isImage(attachment: ChatAttachment): boolean {
  return attachment.mime.startsWith('image/')
}

function AttachmentThumbnail({
  attachment,
  src,
  number,
  total,
  disabled,
  onRemove,
  translate,
}: {
  attachment: ChatAttachment
  src: string
  number: number
  total: number
  disabled: boolean
  onRemove: (attachmentId: string) => void
  translate: SessionTranslate
}) {
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const viewLabel = `${translate('View image')}: ${attachment.name}`
  return (
    <>
      <div className="chat-attachment chat-attachment-image relative size-14 shrink-0">
        <Button
          variant="secondary"
          size="icon"
          title={attachment.name}
          aria-label={viewLabel}
          className="size-14 overflow-hidden rounded-md border-line bg-panel-raised p-0 text-muted pointer-coarse:size-14"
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
        {total > 1 ? (
          <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-canvas/90 px-1 text-[10px] leading-4 text-muted">
            #{number}
          </span>
        ) : null}
        <Button
          variant="secondary"
          size="icon-xs"
          disabled={disabled}
          aria-label={translate('Remove image')}
          className="absolute -right-1.5 -top-1.5 rounded-full border border-line bg-panel"
          icon={<X className="size-2.5" />}
          onClick={() => onRemove(attachment.attachmentId)}
        />
      </div>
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

function UploadingThumbnail({
  upload,
  translate,
}: {
  upload: ChatAttachmentUpload
  translate: SessionTranslate
}) {
  return (
    <div
      className="chat-attachment chat-attachment-image relative size-14 shrink-0 overflow-hidden rounded-md border border-line bg-panel-raised"
      title={upload.name}
    >
      {upload.url !== null ? (
        <img src={upload.url} alt={upload.name} className="size-full object-cover opacity-45" />
      ) : null}
      <span className="absolute inset-0 flex items-center justify-center">
        <span
          className="size-4 animate-spin rounded-full border-2 border-line border-t-ink motion-reduce:animate-none"
          aria-hidden="true"
        />
      </span>
      <span className="sr-only">{translate('Uploading image…')}</span>
    </div>
  )
}

/** Attachment chips inside the composer card, above the editor. */
export function ChatAttachmentStrip({
  attachments,
  uploads,
  previewUrls,
  previewPath,
  error,
  disabled,
  onRemove,
  translate,
}: ChatAttachmentStripProps) {
  if (attachments.length === 0 && uploads.length === 0 && error === null) return null
  const imageCount = attachments.filter(isImage).length + uploads.length
  let imageNumber = 0
  return (
    <div className="mb-1 flex flex-wrap items-center gap-2 px-1 pb-0.5 pt-1.5">
      {attachments.map((attachment) => {
        if (!isImage(attachment)) {
          return (
            <span
              key={attachment.attachmentId}
              className="chat-attachment inline-flex max-w-56 items-center gap-1 rounded-md bg-panel-raised py-0.5 pl-2 pr-0.5 text-label text-ink"
            >
              <span className="chat-attachment-name truncate" title={attachment.name}>{attachment.name}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label={translate('Remove attachment')}
                icon={<X className="size-3" />}
                onClick={() => onRemove(attachment.attachmentId)}
              />
            </span>
          )
        }
        imageNumber += 1
        return (
          <AttachmentThumbnail
            key={attachment.attachmentId}
            attachment={attachment}
            src={previewUrls.get(attachment.attachmentId) ?? previewPath(attachment.attachmentId)}
            number={imageNumber}
            total={imageCount}
            disabled={disabled}
            onRemove={onRemove}
            translate={translate}
          />
        )
      })}
      {uploads.map((upload) => (
        <UploadingThumbnail key={upload.id} upload={upload} translate={translate} />
      ))}
      {error !== null ? <span className="max-w-full break-words text-label text-danger">{error}</span> : null}
    </div>
  )
}
