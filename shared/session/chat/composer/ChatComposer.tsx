import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react'

import type { ChatAttachment } from '@shared/client/types/chat'
import { chatAttachmentPreviewPath } from '@shared/client/api/chat'
import type { Harness } from '@shared/client/types/harness'
import type { Session } from '@shared/client/types/session'
import type { ChatSessionStore } from '@shared/chat/store'
import type { ChatContextUsageView } from '@shared/chat/view-model'
import type { SessionTranslate } from '@shared/session/session-status'
import { Button, IconButton } from '@shared/ui'
import { Plus } from '@shared/ui/icons'
import { useComposerVoice } from '@shared/voice/useComposerVoice'

import { ChatAttachmentStrip } from './ChatAttachmentStrip'
import { ChatComposerPrimaryButton } from './ChatComposerPrimaryButton'
import { ChatComposerToolbar } from './ChatComposerToolbar'
import { ChatComposerVoiceBar, ChatComposerVoiceButton } from './ChatComposerVoice'
import { ChatContextUsageRing } from './ChatContextUsageRing'
import { ChatPermissionPicker } from './ChatPermissionPicker'
import { ComposerFileInput } from './ComposerFileInput'
import { ComposerPicker } from './ComposerPicker'
import { PromptEditor } from './PromptEditor'
import { subscribeComposerText } from './composer-injection'
import type { ChatComposerRoomConfig, ChatComposerRoomTransport } from './room'
import { useRoomComposer } from './useRoomComposer'
import { useSessionChatComposer } from './useSessionChatComposer'

export interface ChatComposerHandle {
  /** Whether the editor can take appended text right now. */
  acceptsText: () => boolean
  /** Append a quoted selection as a draft, never sending it. */
  appendQuote: (text: string) => boolean
  /** Insert text at the caret/selection (voice transcripts), never sending it. */
  insertText: (text: string) => boolean
  focus: () => void
  /** Room mode: append `@Name ` to the draft (Members panel mention action). */
  insertMention?: (name: string) => void
  /** Room mode: prefix the draft with `@Name ` (turn Reply action). */
  replyTo?: (name: string) => void
}

export interface ChatComposerSessionProps {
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
  contextUsage?: ChatContextUsageView | null
  translate: SessionTranslate
  onSnapshotRefresh: () => void
  onRevealLatest: () => void
}

export interface ChatComposerRoomProps {
  room: ChatComposerRoomConfig
  transport: ChatComposerRoomTransport
  /** False while the room view is hidden behind a file tab or subagent view. */
  visible?: boolean
}

export type ChatComposerProps = ChatComposerSessionProps | ChatComposerRoomProps

const SessionChatComposer = forwardRef<ChatComposerHandle, ChatComposerSessionProps>(
  function SessionChatComposer({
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
    contextUsage = null,
    translate,
    onSnapshotRefresh,
    onRevealLatest,
  }, ref) {
    const composer = useSessionChatComposer({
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
    const insertComposerText = (text: string): boolean => {
      if (composer.disabled) return false
      composer.closePicker()
      composer.insertDraftText(text)
      return true
    }
    useImperativeHandle(ref, () => ({
      acceptsText: () => !composer.disabled,
      appendQuote: (text: string) => {
        if (composer.disabled) return false
        composer.appendQuote(text)
        return true
      },
      insertText: insertComposerText,
      focus: () => composer.editorRef.current?.focus(),
    }), [composer])
    const voice = useComposerVoice({
      disabled: composer.disabled,
      visible,
      scopeKey: `${hostId}:${session?.worktreeId ?? ''}:${sessionId}`,
      insertText: insertComposerText,
    })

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
            : voice.busy
              ? translate('Wait for voice input to finish')
              : !composer.hasDraft
                ? translate('Type a message to send')
                : null
    const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
      if (voice.busy && event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        return
      }
      composer.onKeyDown(event)
    }
    const [dropActive, setDropActive] = useState(false)
    const dragDepthRef = useRef(0)
    const hasDraggedFiles = (event: DragEvent<HTMLFormElement>): boolean => (
      Array.from(event.dataTransfer.types).includes('Files')
    )
    const pickerOpen = composer.picker !== null
    const pickerItemCount = composer.picker === null
      ? 0
      : composer.picker.kind === 'command'
        ? composer.commandItems.length
        : composer.picker.kind === 'mention'
          ? composer.mentionItems.length
          : 0
    const ariaControls = pickerOpen && pickerItemCount > 0 ? composer.pickerListId : undefined
    const ariaActiveDescendant = pickerOpen && pickerItemCount > 0
      ? composer.pickerOptionId(Math.min(composer.pickerActive, pickerItemCount - 1))
      : undefined

    return (
      <form
        className={`chat-composer${dropActive ? ' is-dropping' : ''}`}
        onSubmit={(event: FormEvent) => {
          event.preventDefault()
          if (voice.busy) return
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
            ariaExpanded={pickerOpen}
            ariaControls={ariaControls}
            ariaActiveDescendant={ariaActiveDescendant}
            onChange={composer.onEditorChange}
            onSelect={composer.onEditorSelect}
            onKeyDown={onEditorKeyDown}
            onPaste={composer.onPaste}
            onCompositionStart={composer.onCompositionStart}
            onCompositionEnd={composer.onCompositionEnd}
          />
          <ChatComposerVoiceBar voice={voice} translate={translate} />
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
            right={(
              <>
                <ChatContextUsageRing usage={contextUsage} translate={translate} />
                <ChatComposerVoiceButton voice={voice} translate={translate} />
              </>
            )}
            primary={(
              <ChatComposerPrimaryButton
                stops={false}
                sendDisabled={composer.sendDisabled || voice.busy}
                disabledReason={disabledReason}
                onSend={() => void composer.send(composer.draft)}
                onStop={() => undefined}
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
          listboxId={composer.pickerListId}
          optionId={composer.pickerOptionId}
          onActive={composer.setPickerActive}
          onChoose={composer.choosePicker}
          translate={translate}
        />
      </form>
    )
  },
)

const RoomChatComposer = forwardRef<ChatComposerHandle, ChatComposerRoomProps>(
  function RoomChatComposer({ room, transport, visible = true }, ref) {
    const composer = useRoomComposer({ room, transport })
    const translate = composer.translate
    const insertComposerText = (text: string): boolean => {
      if (room.disabled || composer.submitting) return false
      composer.closePicker()
      composer.insertDraftText(text)
      return true
    }
    useImperativeHandle(ref, () => ({
      acceptsText: () => !room.disabled && !composer.submitting,
      appendQuote: (text: string) => composer.appendQuote(text),
      insertText: insertComposerText,
      focus: () => composer.editorRef.current?.focus(),
      insertMention: composer.insertMention,
      replyTo: composer.replyTo,
    }), [composer])
    const voice = useComposerVoice({
      disabled: room.disabled || composer.submitting,
      visible,
      scopeKey: room.groupId,
      insertText: insertComposerText,
    })
    const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
      if (voice.busy && event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        return
      }
      composer.onKeyDown(event)
    }

    const liveAudience = room.audienceFor?.(composer.draft, composer.attachments.length > 0)
    const audienceNode = liveAudience?.label ?? room.audience
    const contextUsage = liveAudience !== undefined && liveAudience.contextUsage !== undefined
      ? liveAudience.contextUsage
      : room.contextUsage ?? null
    const recipientMeta = liveAudience !== undefined && liveAudience.recipientMeta !== undefined
      ? liveAudience.recipientMeta
      : room.recipientMeta
    const pickerOpen = composer.picker !== null
    const pickerItemCount = composer.picker?.kind === 'member' ? composer.memberItems.length : 0
    const ariaControls = pickerOpen && pickerItemCount > 0 ? composer.pickerListId : undefined
    const ariaActiveDescendant = pickerOpen && pickerItemCount > 0
      ? composer.pickerOptionId(Math.min(composer.pickerActive, pickerItemCount - 1))
      : undefined

    return (
      <form
        className="chat-composer"
        aria-label={composer.ariaLabel}
        onSubmit={(event: FormEvent) => {
          event.preventDefault()
          if (voice.busy) return
          void composer.submit()
        }}
        onBlur={(event) => {
          if (composer.picker === null) return
          const next = event.relatedTarget
          if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
            composer.closePicker()
          }
        }}
      >
        {composer.sendError !== null ? (
          <div className="chat-composer-notice chat-composer-error">{composer.sendError}</div>
        ) : null}
        <div className="chat-composer-card">
          <ChatAttachmentStrip
            attachments={composer.attachments}
            uploads={composer.attachmentUploads}
            previewUrls={composer.attachmentPreviews}
            previewPath={(attachmentId) => transport.previewUrl(attachmentId)}
            error={composer.attachmentError}
            disabled={composer.busy}
            onRemove={(attachmentId) => void composer.removeAttachment(attachmentId)}
            translate={translate}
          />
          <PromptEditor
            ref={composer.editorRef}
            value={composer.draft}
            disabled={composer.busy}
            placeholder={composer.placeholder}
            ariaLabel={composer.ariaLabel}
            ariaExpanded={pickerOpen}
            ariaControls={ariaControls}
            ariaActiveDescendant={ariaActiveDescendant}
            title={room.disabled ? room.disabledReason ?? undefined : undefined}
            className="min-h-[28px] px-1.5 py-1.5 text-[12.5px] leading-relaxed"
            autoSize={{ minRows: 1, maxRows: 10 }}
            onChange={composer.onEditorChange}
            onSelect={composer.onEditorSelect}
            onKeyDown={onEditorKeyDown}
            onPaste={composer.onPaste}
            onCompositionStart={composer.onCompositionStart}
            onCompositionEnd={composer.onCompositionEnd}
          />
          <ChatComposerVoiceBar voice={voice} translate={translate} />
          <ChatComposerToolbar
            left={(
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={composer.busy}
                  aria-label={translate('Mention a member')}
                  aria-haspopup="listbox"
                  aria-expanded={composer.buttonPickerOpen}
                  data-composer-mention-button=""
                  className="px-1.5 font-mono text-[12px]"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={composer.toggleMemberButtonPicker}
                >
                  @
                </Button>
                {room.replies}
                {audienceNode ?? <span className="group-composer-hint">{translate('Bots reply under your post')}</span>}
              </>
            )}
            right={(
              <>
                {recipientMeta}
                <ChatContextUsageRing usage={contextUsage} translate={translate} />
                <ChatComposerVoiceButton voice={voice} translate={translate} />
              </>
            )}
            primary={(
              <ChatComposerPrimaryButton
                stops={false}
                sendDisabled={composer.sendDisabled || voice.busy}
                disabledReason={voice.busy
                  ? translate('Wait for voice input to finish')
                  : composer.sendDisabledReason}
                onSend={() => void composer.submit()}
                onStop={() => undefined}
                translate={translate}
              />
            )}
          />
        </div>
        <ComposerPicker
          picker={composer.picker}
          active={composer.pickerActive}
          commandItems={[]}
          mentionItems={[]}
          memberItems={composer.memberItems}
          commandLoading={false}
          commandError={null}
          commandLoaded
          commandHasCommands={false}
          commandHasSkills={false}
          mentionLoading={false}
          mentionLoaded
          mentionError={null}
          mentionTruncated={false}
          listRef={composer.pickerListRef}
          listboxId={composer.pickerListId}
          optionId={composer.pickerOptionId}
          onActive={composer.setPickerActive}
          onChoose={composer.choosePicker}
          translate={translate}
        />
      </form>
    )
  },
)

export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(
  function ChatComposer(props, ref) {
    if ('room' in props) {
      return (
        <RoomChatComposer
          ref={ref}
          room={props.room}
          transport={props.transport}
          visible={props.visible}
        />
      )
    }
    return <SessionChatComposer ref={ref} {...props} />
  },
)
