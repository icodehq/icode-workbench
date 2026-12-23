import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type DragEvent, type FormEvent } from 'react'

import type { ChatAttachment } from '@shared/client/types/chat'
import { chatAttachmentPreviewPath } from '@shared/client/api/chat'
import type { Harness } from '@shared/client/types/harness'
import type { Session } from '@shared/client/types/session'
import type { ChatSessionStore } from '@shared/chat/store'
import type { SessionTranslate } from '@shared/session/session-status'
import { IconButton } from '@shared/ui'
import { Plus } from '@shared/ui/icons'

import { ChatAttachmentStrip } from './ChatAttachmentStrip'
import { ChatComposerPrimaryButton } from './ChatComposerPrimaryButton'
import { ChatComposerToolbar } from './ChatComposerToolbar'
import { ChatPermissionPicker } from './ChatPermissionPicker'
import { ComposerFileInput } from './ComposerFileInput'
import { ComposerPicker } from './ComposerPicker'
import { PromptEditor } from './PromptEditor'
import { subscribeComposerText } from './composer-injection'
import { useChatComposer } from './useChatComposer'

export interface ChatComposerHandle {
  /** Whether the editor can take appended text right now. */
  acceptsText: () => boolean
  /** Append a quoted selection as a draft, never sending it. */
  appendQuote: (text: string) => boolean
  focus: () => void
}

export interface ChatComposerProps {
  hostId: string
  sessionId: string
  session: Session | null
  harness: Harness | null
  busy: boolean
  needsYou: boolean
  terminal: boolean
  /** Override the terminal hint when this surface has no restart action. */
  terminalPlaceholder?: string
  visible: boolean
  attachments: ChatAttachment[]
  store: ChatSessionStore
  translate: SessionTranslate
  onSnapshotRefresh: () => void
  onRevealLatest: () => void
}

export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer({
  hostId,
  sessionId,
  session,
  harness,
  busy,
  needsYou,
  terminal,
  terminalPlaceholder,
  visible,
  attachments,
  store,
  translate,
  onSnapshotRefresh,
  onRevealLatest,
}, ref) {
  const composer = useChatComposer({
    hostId,
    sessionId,
    session,
    harness,
    busy,
    needsYou,
    terminal,
    terminalPlaceholder,
    visible,
    attachments,
    store,
    onSnapshotRefresh,
    onRevealLatest,
  })
  useImperativeHandle(ref, () => ({
    acceptsText: () => !composer.disabled,
    appendQuote: (text: string) => {
      if (composer.disabled) return false
      composer.appendQuote(text)
      return true
    },
    focus: () => composer.editorRef.current?.focus(),
  }), [composer])

  useEffect(
    () => subscribeComposerText(hostId, sessionId, (text) => {
      if (composer.disabled) return false
      return composer.appendDraft(text)
    }),
    [composer.appendDraft, composer.disabled, hostId, sessionId],
  )

  const disabledReason = needsYou
    ? translate('Answer the request above to continue')
    : terminal
      ? translate(composer.placeholder)
      : session === null
        ? translate('Start a session to send a message')
        : session.state === 'starting'
          ? translate('The session is starting')
          : !composer.hasDraft
            ? translate('Type a message to send')
            : null
  const [dropActive, setDropActive] = useState(false)
  const dragDepthRef = useRef(0)
  const hasDraggedFiles = (event: DragEvent<HTMLFormElement>): boolean => (
    Array.from(event.dataTransfer.types).includes('Files')
  )

  return (
    <form
      className={`chat-composer${dropActive ? ' is-dropping' : ''}`}
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        if (!composer.stops) void composer.send(composer.draft)
      }}
      onBlur={(event) => {
        if (composer.picker === null) return
        const next = event.relatedTarget
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
          composer.closePicker()
        }
      }}
      onDragEnter={(event) => {
        if (!hasDraggedFiles(event)) return
        event.preventDefault()
        dragDepthRef.current += 1
        setDropActive(true)
      }}
      onDragOver={(event) => {
        if (Array.from(event.dataTransfer.items).some((item) => item.kind === 'file')) {
          event.preventDefault()
          setDropActive(true)
        }
      }}
      onDragLeave={(event) => {
        if (!hasDraggedFiles(event)) return
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDropActive(false)
      }}
      onDrop={(event) => {
        dragDepthRef.current = 0
        setDropActive(false)
        const files = Array.from(event.dataTransfer.files)
        if (files.length > 0) {
          event.preventDefault()
          void composer.attachFiles(files)
        }
      }}
    >
      {composer.modeError !== null ? (
        <div className="chat-composer-notice chat-composer-error">{composer.modeError}</div>
      ) : null}
      {composer.sendError !== null ? (
        <div className="chat-composer-notice chat-composer-error">{composer.sendError}</div>
      ) : null}
      <div className="chat-composer-card">
        <ChatAttachmentStrip
          attachments={attachments}
          uploads={composer.attachmentUploads}
          previewUrls={composer.attachmentPreviews}
          previewPath={(attachmentId) => chatAttachmentPreviewPath(hostId, sessionId, attachmentId)}
          error={composer.attachmentError}
          disabled={composer.disabled}
          onRemove={(attachmentId) => void composer.removeAttachment(attachmentId)}
          translate={translate}
        />
        <PromptEditor
          ref={composer.editorRef}
          value={composer.draft}
          disabled={composer.disabled}
          placeholder={translate(composer.placeholder)}
          ariaLabel={translate('Message')}
          onChange={composer.onEditorChange}
          onSelect={composer.onEditorSelect}
          onKeyDown={composer.onKeyDown}
          onPaste={composer.onPaste}
        />
        <ChatComposerToolbar
          left={(
            <>
              <IconButton
                label={translate('Attach a file')}
                icon={<Plus className="size-4" />}
                disabled={composer.disabled || composer.uploading > 0}
                onClick={() => composer.fileInputRef.current?.click()}
              />
              <ChatPermissionPicker
                mode={composer.mode}
                modes={composer.modes}
                saving={composer.modeSaving}
                disabled={composer.disabled}
                translate={translate}
                onSelect={(mode) => void composer.changeMode(mode)}
              />
            </>
          )}
          primary={(
            <ChatComposerPrimaryButton
              stops={composer.stops}
              sendDisabled={composer.sendDisabled}
              disabledReason={disabledReason}
              onSend={() => void composer.send(composer.draft)}
              onStop={composer.stop}
              translate={translate}
            />
          )}
        />
      </div>
      <ComposerFileInput
        inputRef={composer.fileInputRef}
        onFiles={(files) => void composer.attachFiles(files)}
      />
      <ComposerPicker
        picker={composer.picker}
        active={composer.pickerActive}
        commandItems={composer.commandItems}
        mentionItems={composer.mentionItems}
        commandLoading={composer.commandLoading}
        commandError={composer.commandError}
        commandLoaded={composer.commandLoaded}
        commandHasCommands={composer.commandHasCommands}
        commandHasSkills={composer.commandHasSkills}
        mentionLoading={composer.mentionIndexLoading}
        mentionLoaded={composer.mentionIndexLoaded}
        mentionError={composer.mentionIndexError}
        mentionTruncated={composer.mentionIndexTruncated}
        listRef={composer.pickerListRef}
        onActive={composer.setPickerActive}
        onChoose={composer.completePicker}
        translate={translate}
      />
    </form>
  )
})
