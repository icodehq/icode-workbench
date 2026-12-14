import type { ChatAttachment } from '@shared/client/types/chat'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button } from '@shared/ui'
import { X } from '@shared/ui/icons'

export interface ChatAttachmentStripProps {
  attachments: ChatAttachment[]
  uploading: number
  error: string | null
  disabled: boolean
  onRemove: (attachmentId: string) => void
  translate: SessionTranslate
}

/** Attachment chips inside the composer card, above the editor. */
export function ChatAttachmentStrip({
  attachments,
  uploading,
  error,
  disabled,
  onRemove,
  translate,
}: ChatAttachmentStripProps) {
  if (attachments.length === 0 && uploading === 0 && error === null) return null
  return (
    <div className="mb-1 flex flex-wrap items-center gap-1.5 px-1 pt-0.5">
      {attachments.map((attachment) => (
        <span
          key={attachment.attachmentId}
          className="chat-attachment inline-flex max-w-56 items-center gap-1 rounded-md bg-panel-raised py-0.5 pl-2 pr-0.5 text-label text-ink"
        >
          <span className="chat-attachment-name truncate" title={attachment.name}>{attachment.name}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label={translate('Remove image')}
            icon={<X className="size-3" />}
            onClick={() => onRemove(attachment.attachmentId)}
          />
        </span>
      ))}
      {uploading > 0 ? (
        <span className="inline-flex items-center rounded-md bg-panel-raised px-2 py-0.5 text-label text-muted">
          {translate('Uploading image…')}
        </span>
      ) : null}
      {error !== null ? <span className="max-w-full break-words text-label text-danger">{error}</span> : null}
    </div>
  )
}
