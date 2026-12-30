import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
} from 'react'

import { appendGroupMention } from '@shared/bot/group-mentions'
import {
  deriveGroupMentionTrigger,
  filterGroupMentionCandidates,
  insertGroupMentionAtSelection,
  insertGroupMentionAtToken,
  type GroupMentionCandidate,
} from '@shared/bot/group-mention-picker'
import type { ChatAttachment } from '@shared/client/types/chat'
import { appendChatQuote, formatChatQuote } from '@shared/chat/quote'

import type { ComposerPicker } from './prompt'
import {
  identityComposerTranslate,
  type ChatComposerRoomConfig,
  type ChatComposerRoomTransport,
  type ComposerRoomMember,
} from './room'
import { useComposerAttachments } from './useComposerAttachments'
import { useComposerCore, type ComposerPickerSource } from './useComposerCore'
import { readDraft, writeDraft } from './prompt'

export interface UseRoomComposerOptions {
  room: ChatComposerRoomConfig
  transport: ChatComposerRoomTransport
}

/**
 * Room surface adapter for the shared chat composer: member mention provider,
 * images-only attachment intake, group transport submit/clear semantics and
 * the `insertMention` handle used by the Members panel.
 */
export function useRoomComposer({ room, transport }: UseRoomComposerOptions) {
  const translate = room.translate ?? identityComposerTranslate
  const transportRef = useRef(transport)
  transportRef.current = transport
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const attachmentsRef = useRef(attachments)
  attachmentsRef.current = attachments
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const memberItemsRef = useRef<GroupMentionCandidate<ComposerRoomMember>[]>([])
  const chooseRef = useRef<(picker: ComposerPicker, index: number, source: ComposerPickerSource) => void>(() => {})
  const submitRef = useRef<() => Promise<void>>(async () => {})
  const draftScopeKey = room.draftScopeKey ?? ''
  const draftStoreKey = draftScopeKey === '' ? room.groupId : draftScopeKey

  const core = useComposerCore({
    initialDraft: () => (draftScopeKey === '' ? '' : readDraft('room', draftStoreKey)),
    picker: {
      derive: (value, caret) => {
        const trigger = deriveGroupMentionTrigger(value, caret, room.members, { everyone: true })
        if (trigger === null) return null
        return {
          kind: 'member',
          query: trigger.query,
          tokenStart: trigger.tokenStart,
          tokenKey: trigger.tokenKey,
          source: 'typed',
        }
      },
      initialActive: () => 0,
      keepOnSelect: (next) => next.kind === 'member' && next.source === 'button',
      itemCount: (next) => next.kind === 'member' ? memberItemsRef.current.length : 0,
      choose: (next, index, source) => chooseRef.current(next, index, source),
      swallowEmptyEnter: true,
    },
    onEnter: () => { void submitRef.current() },
    ...(room.onEscape === undefined ? {} : { onEscape: () => room.onEscape?.() }),
  })
  const {
    draft,
    picker,
    editorRef,
    setDraft,
    closePicker,
    clearDismissed,
    openPicker,
    replaceDraftRange,
    queueSelection,
  } = core

  useEffect(() => {
    if (draftScopeKey === '') return
    setDraft(readDraft('room', draftStoreKey))
    closePicker()
    clearDismissed()
  }, [clearDismissed, closePicker, draftScopeKey, draftStoreKey])

  useEffect(() => {
    if (draftScopeKey === '') return
    writeDraft('room', draftStoreKey, draft)
  }, [draft, draftScopeKey, draftStoreKey])

  const memberQuery = picker?.kind === 'member' ? picker.query : null
  const memberItems = useMemo(
    () => memberQuery === null
      ? []
      : filterGroupMentionCandidates(room.members, memberQuery, { everyone: true }),
    [memberQuery, room.members],
  )
  memberItemsRef.current = memberItems

  const uploadAttachment = useCallback(
    (file: File): Promise<ChatAttachment> => transportRef.current.uploadAttachment(file),
    [],
  )
  const deleteAttachment = useCallback(async (attachmentId: string) => {
    await transportRef.current.deleteAttachment(attachmentId)
    setAttachments((list) => list.filter((attachment) => attachment.attachmentId !== attachmentId))
  }, [])
  const handleUploaded = useCallback((attachment: ChatAttachment) => {
    setAttachments((list) => (
      list.some((entry) => entry.attachmentId === attachment.attachmentId) ? list : [...list, attachment]
    ))
  }, [])
  const attachmentsCore = useComposerAttachments({
    attachments,
    canAttach: !room.disabled && !submitting,
    imagesOnly: true,
    upload: uploadAttachment,
    remove: deleteAttachment,
    onUploaded: handleUploaded,
  })

  chooseRef.current = (current, index, _source) => {
    if (current.kind !== 'member') return
    const candidate = memberItemsRef.current[index]
    if (candidate === undefined) return
    const editor = editorRef.current
    const currentValue = editor?.getValue() ?? draft
    const selection = editor?.getSelection() ?? { start: currentValue.length, end: currentValue.length }
    if (current.source === 'button') {
      const start = Math.min(selection.start, currentValue.length)
      const end = Math.min(selection.end, currentValue.length)
      const inserted = insertGroupMentionAtSelection(currentValue, start, end, candidate.name)
      if (inserted === null) return
      const insertion = inserted.value.slice(start, inserted.caret)
      closePicker()
      replaceDraftRange(start, end, insertion)
      return
    }
    const tokenStart = Math.min(current.tokenStart, currentValue.length)
    const caret = Math.max(tokenStart, Math.min(selection.start, currentValue.length))
    const inserted = insertGroupMentionAtToken(currentValue, tokenStart, caret, candidate.name)
    if (inserted === null) return
    const insertion = inserted.value.slice(tokenStart, inserted.caret)
    closePicker()
    replaceDraftRange(tokenStart, caret, insertion)
  }

  const submit = useCallback(async () => {
    if (room.disabled || submittingRef.current) return
    if (attachmentsCore.uploading > 0) return
    const editor = editorRef.current
    const currentDraft = editor?.getValue() ?? draft
    const text = currentDraft.trim()
    const currentAttachments = attachmentsRef.current
    if (text === '' && currentAttachments.length === 0) return
    setSendError(null)
    submittingRef.current = true
    setSubmitting(true)
    const ids = currentAttachments.map((attachment) => attachment.attachmentId)
    try {
      const sent = await transportRef.current.submit(text, ids)
      if (sent) {
        setDraft('')
        setAttachments([])
        attachmentsCore.clearError()
        closePicker()
        clearDismissed()
      }
    } catch (cause) {
      setSendError(cause instanceof Error ? cause.message : 'The message could not be sent.')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
      requestAnimationFrame(() => editorRef.current?.focus())
    }
  }, [attachmentsCore, clearDismissed, closePicker, draft, editorRef, room.disabled, setDraft])
  submitRef.current = submit

  const insertMention = useCallback((name: string) => {
    const editor = editorRef.current
    const current = editor?.getValue() ?? draft
    const next = appendGroupMention(current, name)
    if (next === current) return
    queueSelection(next, next.length, next.length)
    setDraft(next)
    closePicker()
  }, [closePicker, draft, editorRef, queueSelection, setDraft])

  // Functional updates keep replyTo + appendQuote composable in one tick: the
  // quote action addresses the quoted member and appends the quote together.
  const replyTo = useCallback((name: string) => {
    const editor = editorRef.current
    const next = setDraft((current) => (
      `@${name.trim().replace(/^@+/, '')} ${current.replace(/^@[^\s]+(?:\s+|$)/u, '')}`
    ))
    queueSelection(next, next.length, next.length)
    closePicker()
    editor?.focus()
  }, [closePicker, editorRef, queueSelection, setDraft])

  const appendQuote = useCallback((text: string): boolean => {
    if (room.disabled || submittingRef.current || text.trim() === '') return false
    const editor = editorRef.current
    const next = setDraft((current) => appendChatQuote(current, formatChatQuote(text)))
    setSendError(null)
    closePicker()
    queueSelection(next, next.length, next.length)
    editor?.focus()
    return true
  }, [closePicker, editorRef, queueSelection, room.disabled, setDraft])

  const toggleMemberButtonPicker = useCallback(() => {
    const current = picker
    if (current?.kind === 'member' && current.source === 'button') {
      closePicker()
      return
    }
    const editor = editorRef.current
    const selection = editor?.getSelection() ?? { start: draft.length, end: draft.length }
    openPicker({
      kind: 'member',
      query: '',
      tokenStart: selection.start,
      tokenKey: '@button',
      source: 'button',
    })
    editor?.focus()
  }, [closePicker, draft.length, editorRef, openPicker, picker])

  const onPaste = useCallback((event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files)
    if (files.length === 0) return
    event.preventDefault()
    void attachmentsCore.attachFiles(files)
  }, [attachmentsCore])

  const buttonPickerOpen = picker?.kind === 'member' && picker.source === 'button'
  useEffect(() => {
    if (!buttonPickerOpen) return
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[data-composer-picker]') !== null) return
      if (target.closest('[data-composer-mention-button]') !== null) return
      closePicker()
    }
    document.addEventListener('mousedown', onMouseDown, true)
    return () => document.removeEventListener('mousedown', onMouseDown, true)
  }, [buttonPickerOpen, closePicker])

  const busy = room.disabled || submitting
  const trimmed = draft.trim()
  const uploading = attachmentsCore.uploading > 0
  const hasDraft = trimmed !== '' || attachments.length > 0
  const sendDisabled = busy || uploading || !hasDraft
  const sendDisabledReason = room.disabled
    ? room.disabledReason ?? translate('Posting is unavailable')
    : uploading
      ? translate('Wait for images to finish uploading')
      : trimmed === '' && attachments.length === 0
        ? translate('Type a message to send')
        : null
  const placeholder = room.placeholder ?? `Message ${room.roomName} — @ to mention a bot, @everyone for all`
  const ariaLabel = room.ariaLabel ?? `Message ${room.roomName}`

  return {
    ...core,
    memberItems,
    attachments,
    attachmentError: attachmentsCore.attachmentError,
    uploading: attachmentsCore.uploading,
    attachmentUploads: attachmentsCore.attachmentUploads,
    attachmentPreviews: attachmentsCore.attachmentPreviews,
    attachFiles: attachmentsCore.attachFiles,
    removeAttachment: attachmentsCore.removeAttachment,
    submitting,
    busy,
    sendError,
    sendDisabled,
    sendDisabledReason,
    placeholder,
    ariaLabel,
    translate,
    submit,
    insertMention,
    replyTo,
    appendQuote,
    toggleMemberButtonPicker,
    buttonPickerOpen,
    onPaste,
  }
}
