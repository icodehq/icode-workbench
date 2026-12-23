import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react'

import { listChatCommands, stageChatFile } from '@shared/client/api/chat'
import { updateSession } from '@shared/client/api/sessions'
import type { ChatAttachment, ChatCommand } from '@shared/client/types/chat'
import type { Harness } from '@shared/client/types/harness'
import type { ChatPermissionMode, Session } from '@shared/client/types/session'
import type { ChatSessionStore } from '@shared/chat/store'
import { appendChatQuote, formatChatQuote } from '@shared/chat/quote'
import { loadFileIndex, rankPathsWithHistory, withFolderPaths } from '@shared/files/quick-open'
import { readQuickOpenHistory, recordQuickOpenHistory } from '@shared/files/quick-open-history'
import {
  buildCommandPickerItems,
  preferredCommandPickerIndex,
  skillSigilFor,
  type CommandPickerItem,
} from '../command-picker'
import { PERMISSION_MODE_LABELS } from './permission-modes'
import type { ChatAttachmentUpload } from './ChatAttachmentStrip'
import {
  copiedClipboardFileError,
  copiedClipboardFileToFile,
  copiedFilesLabelOnly,
  shellCopiedFilesReader,
  type ShellCopiedClipboardFile,
} from './clipboard-files'
import {
  deriveComposerPicker,
  formatMentionPath,
  readDraft,
  writeDraft,
  type ComposerPicker,
} from './prompt'
import type { PromptEditorHandle } from './PromptEditor'

const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export interface UseChatComposerOptions {
  hostId: string
  sessionId: string
  session: Session | null
  harness: Harness | null
  busy: boolean
  needsYou: boolean
  terminal: boolean
  /** Override the terminal composer hint (Bot chats have no restart). */
  terminalPlaceholder?: string
  visible: boolean
  attachments: ChatAttachment[]
  store: ChatSessionStore
  onSnapshotRefresh: () => void
  onRevealLatest: () => void
}

export function useChatComposer({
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
}: UseChatComposerOptions) {
  const worktreeId = session?.worktreeId ?? null
  const [mode, setMode] = useState<ChatPermissionMode>(session?.permissionMode ?? 'full-access')
  const [modeSaving, setModeSaving] = useState(false)
  const [modeError, setModeError] = useState<string | null>(null)
  const [draft, setDraft] = useState(() => readDraft(hostId, sessionId))
  const [sendError, setSendError] = useState<string | null>(null)
  const [commands, setCommands] = useState<ChatCommand[]>([])
  const [commandLoading, setCommandLoading] = useState(false)
  const [commandError, setCommandError] = useState<string | null>(null)
  const [commandLoaded, setCommandLoaded] = useState(false)
  const [picker, setPicker] = useState<ComposerPicker | null>(null)
  const [pickerActive, setPickerActive] = useState(0)
  const [dismissedPickerKey, setDismissedPickerKey] = useState<string | null>(null)
  const [mentionIndex, setMentionIndex] = useState<string[]>([])
  const [mentionIndexLoading, setMentionIndexLoading] = useState(false)
  const [mentionIndexLoaded, setMentionIndexLoaded] = useState(false)
  const [mentionIndexTruncated, setMentionIndexTruncated] = useState(false)
  const [mentionIndexError, setMentionIndexError] = useState<string | null>(null)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(0)
  const [attachmentUploads, setAttachmentUploads] = useState<ChatAttachmentUpload[]>([])
  const [attachmentPreviews, setAttachmentPreviews] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  )
  const attachmentPreviewsRef = useRef(attachmentPreviews)
  const previewObjectUrls = useRef(new Set<string>())
  const uploadSequence = useRef(0)
  const editorRef = useRef<PromptEditorHandle | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pickerListRef = useRef<HTMLDivElement | null>(null)
  const pickerSignatureRef = useRef<string | null>(null)
  const commandRequestRef = useRef(false)
  const commandItemsRef = useRef<CommandPickerItem[] | null>(null)

  useEffect(() => {
    setDraft(readDraft(hostId, sessionId))
    setSendError(null)
    setModeError(null)
    setCommands([])
    setCommandLoading(false)
    setCommandError(null)
    setCommandLoaded(false)
    setPicker(null)
    setPickerActive(0)
    setDismissedPickerKey(null)
    setMentionIndex([])
    setMentionIndexLoading(false)
    setMentionIndexLoaded(false)
    setMentionIndexTruncated(false)
    setMentionIndexError(null)
    setAttachmentError(null)
    setUploading(0)
    commandRequestRef.current = false
  }, [hostId, sessionId])

  // Drop previews for attachments that left the store (sent, deleted elsewhere),
  // and revoke every object URL still alive when the composer unmounts.
  useEffect(() => {
    const ids = new Set(attachments.map((attachment) => attachment.attachmentId))
    const current = attachmentPreviewsRef.current
    let next: Map<string, string> | null = null
    for (const [attachmentId, url] of current) {
      if (ids.has(attachmentId)) continue
      if (next === null) next = new Map(current)
      next.delete(attachmentId)
      if (previewObjectUrls.current.delete(url)) URL.revokeObjectURL(url)
    }
    if (next !== null) {
      attachmentPreviewsRef.current = next
      setAttachmentPreviews(next)
    }
  }, [attachments])

  useEffect(() => {
    const urls = previewObjectUrls.current
    return () => {
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
    }
  }, [])

  useEffect(() => {
    writeDraft(hostId, sessionId, draft)
  }, [draft, hostId, sessionId])

  useEffect(() => {
    if (session?.permissionMode !== undefined) setMode(session.permissionMode)
  }, [session?.permissionMode])

  useEffect(() => {
    if (!visible) return
    const timer = window.setTimeout(() => editorRef.current?.focus(), 30)
    return () => window.clearTimeout(timer)
  }, [visible, sessionId])

  const insertDraftText = useCallback((insertion: string) => {
    const editor = editorRef.current
    if (editor === null) {
      setDraft((value) => value + insertion)
      return
    }
    const { start, end } = editor.getSelection()
    const current = editor.getValue()
    setDraft(current.slice(0, start) + insertion + current.slice(end))
    requestAnimationFrame(() => {
      editor.focus()
      editor.setSelection(start + insertion.length, start + insertion.length)
    })
  }, [])

  const appendQuote = useCallback((text: string) => {
    setSendError(null)
    setPicker(null)
    const quote = formatChatQuote(text)
    setDraft((current) => {
      const next = appendChatQuote(current, quote)
      requestAnimationFrame(() => {
        const editor = editorRef.current
        if (editor === null) return
        editor.focus()
        editor.setSelection(next.length, next.length)
      })
      return next
    })
  }, [])

  const appendDraft = useCallback((text: string): boolean => {
    if (text === '') return false
    setSendError(null)
    setPicker(null)
    setDraft((current) => {
      const kept = current.trimEnd()
      const next = kept === '' ? text : `${kept}\n\n${text}`
      requestAnimationFrame(() => {
        const editor = editorRef.current
        if (editor === null) return
        editor.focus()
        editor.setSelection(next.length, next.length)
      })
      return next
    })
    return true
  }, [])

  const rememberAttachmentPreview = useCallback((attachmentId: string, url: string) => {
    const next = new Map(attachmentPreviewsRef.current)
    next.set(attachmentId, url)
    attachmentPreviewsRef.current = next
    setAttachmentPreviews(next)
  }, [])

  const attachFiles = useCallback(async (files: File[]) => {
    if (session === null || files.length === 0) return
    setAttachmentError(null)
    const imageSlots = Math.max(0, 8 - attachments.length)
    const images = harness?.capabilities.chatImages === true
      ? files.filter((file) => INLINE_IMAGE_TYPES.has(file.type)).slice(0, imageSlots)
      : []
    const staged = files.filter((file) => !images.includes(file))
    if (images.length > 0) {
      setUploading((count) => count + images.length)
      for (const file of images) {
        const uploadId = `upload-${++uploadSequence.current}`
        // Mint the preview before the upload so the tile shows the picked
        // image immediately; the host copy takes over after a reload.
        const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null
        if (url !== null) previewObjectUrls.current.add(url)
        setAttachmentUploads((list) => [...list, { id: uploadId, name: file.name || 'Image', url }])
        try {
          const attachment = await store.uploadAttachment(file)
          if (url !== null) rememberAttachmentPreview(attachment.attachmentId, url)
        } catch (cause) {
          if (url !== null && previewObjectUrls.current.delete(url)) URL.revokeObjectURL(url)
          setAttachmentError(cause instanceof Error ? cause.message : 'The image could not be attached.')
        } finally {
          setAttachmentUploads((list) => list.filter((upload) => upload.id !== uploadId))
          setUploading((count) => Math.max(0, count - 1))
        }
      }
    }
    if (staged.length > 0) {
      const insertions: string[] = []
      for (const file of staged) {
        try {
          const result = await stageChatFile(hostId, sessionId, file)
          insertions.push(`${formatMentionPath(result.path)} `)
        } catch (cause) {
          setAttachmentError(cause instanceof Error ? cause.message : 'The file could not be attached.')
        }
      }
      if (insertions.length > 0) insertDraftText(insertions.join(''))
    }
  }, [attachments.length, harness?.capabilities.chatImages, hostId, insertDraftText, rememberAttachmentPreview, session, sessionId, store])

  const send = useCallback(async (value: string) => {
    const text = value.trim()
    if ((text === '' && attachments.length === 0) || needsYou || terminal) return
    setSendError(null)
    const ids = attachments.map((attachment) => attachment.attachmentId)
    setDraft('')
    setPicker(null)
    onRevealLatest()
    try {
      // Send with the host's queue-if-active hint: the host decides whether a
      // running turn should hold the message. The client never queues locally.
      await store.sendPrompt(text, ids)
    } catch (cause) {
      setDraft(value)
      setSendError(cause instanceof Error ? cause.message : 'The message could not be sent.')
    }
  }, [attachments, needsYou, onRevealLatest, store, terminal])

  const steer = useCallback(async (value: string) => {
    const text = value.trim()
    if (text === '') return
    setSendError(null)
    setDraft('')
    setPicker(null)
    onRevealLatest()
    try {
      await store.steerActive(text)
    } catch (cause) {
      setDraft(value)
      setSendError(cause instanceof Error ? cause.message : 'The message could not be steered into the turn.')
    }
  }, [onRevealLatest, store])

  const stop = useCallback(() => {
    void store.cancelActive().catch(() => undefined)
  }, [store])

  const removeAttachment = useCallback(async (attachmentId: string) => {
    setAttachmentError(null)
    try {
      await store.deleteAttachment(attachmentId)
    } catch (cause) {
      setAttachmentError(cause instanceof Error ? cause.message : 'The image could not be removed.')
    }
  }, [store])

  const mentionPickerOpen = picker?.kind === 'mention'

  useEffect(() => {
    if (!mentionPickerOpen || worktreeId === null) return
    let cancelled = false
    setMentionIndexLoading(true)
    setMentionIndexError(null)
    loadFileIndex(hostId, worktreeId)
      .then((snapshot) => {
        if (cancelled) return
        setMentionIndex(snapshot.paths)
        setMentionIndexTruncated(snapshot.truncated)
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setMentionIndex([])
          setMentionIndexTruncated(false)
          setMentionIndexError(cause instanceof Error ? cause.message : 'Files could not be listed.')
        }
      })
      .finally(() => {
        if (!cancelled) {
          setMentionIndexLoading(false)
          setMentionIndexLoaded(true)
        }
      })
    return () => { cancelled = true }
  }, [hostId, mentionPickerOpen, worktreeId])

  const commandSkillSigil = skillSigilFor(harness?.id ?? session?.harness)
  const commandItems = useMemo(() => {
    if (picker?.kind !== 'command') return []
    return buildCommandPickerItems(commands, picker.query, {
      trigger: picker.trigger,
      skillSigil: commandSkillSigil,
    })
  }, [commandSkillSigil, commands, picker])
  const commandHasCommands = commandItems.some((item) => item.section === 'commands')
  const commandHasSkills = commandItems.some((item) => item.section === 'skills')

  // The catalog usually arrives after the picker opens; land on the best match
  // once it does instead of leaving a stale highlight on the first row.
  useEffect(() => {
    if (picker?.kind !== 'command') {
      commandItemsRef.current = null
      return
    }
    const previous = commandItemsRef.current
    commandItemsRef.current = commandItems
    if (previous !== null && previous.length === 0 && commandItems.length > 0) {
      setPickerActive(preferredCommandPickerIndex(commandItems, picker.query))
    }
  }, [picker, commandItems])

  const mentionItems = useMemo(() => {
    if (picker?.kind !== 'mention') return []
    const query = picker.query.trim()
    const history = readQuickOpenHistory(hostId, worktreeId ?? '')
    const candidates = query === '' ? mentionIndex : withFolderPaths(mentionIndex)
    return rankPathsWithHistory(candidates, query, history, 20).map((entry) => entry.path)
  }, [hostId, mentionIndex, picker, worktreeId])

  useEffect(() => {
    if (picker === null) return
    const element = pickerListRef.current?.querySelector<HTMLElement>(
      `[data-picker-index="${String(pickerActive)}"]`,
    )
    element?.scrollIntoView({ block: 'nearest' })
  }, [picker, pickerActive])

  const completePicker = useCallback((index: number) => {
    if (picker === null) return
    const editor = editorRef.current
    const caret = editor?.getSelection().start ?? draft.length
    const current = editor?.getValue() ?? draft
    let tokenEnd = caret
    while (tokenEnd < current.length && !/\s/u.test(current[tokenEnd] ?? '')) tokenEnd += 1
    const space = current[tokenEnd] === ' ' ? '' : ' '
    const replace = (token: string): void => {
      const next = current.slice(0, picker.tokenStart) + token + current.slice(tokenEnd)
      setDraft(next)
      requestAnimationFrame(() => {
        editor?.focus()
        editor?.setSelection(picker.tokenStart + token.length, picker.tokenStart + token.length)
      })
    }
    if (picker.kind === 'command') {
      const item = commandItems[index]
      if (item === undefined) return
      setPicker(null)
      replace(`${item.token}${space}`)
      return
    }
    const path = mentionItems[index]
    if (path === undefined) return
    if (worktreeId !== null && !path.endsWith('/')) {
      recordQuickOpenHistory(hostId, worktreeId, path)
    }
    setPicker(null)
    replace(`${formatMentionPath(path)}${space}`)
  }, [commandItems, draft, hostId, mentionItems, picker, worktreeId])

  /** Enter on a leading slash runs the command, the way Orca dispatches from its menu. */
  const dispatchPickerCommand = useCallback((item: CommandPickerItem) => {
    if (needsYou || terminal) return
    setPicker(null)
    setDismissedPickerKey(null)
    void send(item.token)
  }, [needsYou, send, terminal])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = (event.nativeEvent as unknown as { isComposing?: boolean }).isComposing
    if (!composing && picker !== null) {
      const itemCount = picker.kind === 'command' ? commandItems.length : mentionItems.length
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && itemCount > 0) {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setPickerActive((active) => (active + step + itemCount) % itemCount)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && itemCount > 0) {
        event.preventDefault()
        const index = Math.min(pickerActive, itemCount - 1)
        if (
          picker.kind === 'command' &&
          event.key === 'Enter' &&
          picker.trigger === '/' &&
          picker.tokenStart === 0
        ) {
          const item = commandItems[index]
          if (item !== undefined && item.section === 'commands') {
            dispatchPickerCommand(item)
            return
          }
        }
        completePicker(index)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedPickerKey(picker.tokenKey)
        setPicker(null)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !composing) {
      event.preventDefault()
      if (event.metaKey || event.ctrlKey) {
        // An empty composer's chord sends the head queued card now: into the
        // running turn, or as its own turn when the queue is idle/paused.
        const head = store.getSnapshot().queue[0]
        if (draft.trim() === '' && head !== undefined) {
          setSendError(null)
          const action = busy
            ? harness?.capabilities.chatSteer === true ? store.steerQueued(head.queueId) : undefined
            : store.sendQueued(head.queueId)
          if (action !== undefined) {
            onRevealLatest()
            void action.catch((cause) => setSendError(
              cause instanceof Error ? cause.message : 'The queued message could not be sent.',
            ))
            return
          }
        }
        if (busy && harness?.capabilities.chatSteer === true && draft.trim() !== '') {
          void steer(draft)
          return
        }
      }
      void send(draft)
    } else if (event.key === 'Escape' && busy) {
      event.preventDefault()
      stop()
    }
  }, [busy, commandItems, completePicker, dispatchPickerCommand, draft, harness?.capabilities.chatSteer, mentionItems.length, onRevealLatest, picker, pickerActive, send, steer, stop, store])

  const loadCommands = useCallback(async () => {
    if (commandRequestRef.current) return
    commandRequestRef.current = true
    setCommandLoading(true)
    setCommandError(null)
    try {
      const result = await listChatCommands(hostId, sessionId)
      // Provider order is meaningful (built-ins first); do not re-sort here.
      setCommands(result.commands)
    } catch (cause) {
      setCommandError(cause instanceof Error ? cause.message : 'Commands could not be loaded.')
    } finally {
      commandRequestRef.current = false
      setCommandLoading(false)
      setCommandLoaded(true)
    }
  }, [hostId, sessionId])

  const syncPicker = useCallback((value: string, caret: number) => {
    const next = deriveComposerPicker(value, caret, commandSkillSigil)
    if (next === null) {
      pickerSignatureRef.current = null
      setDismissedPickerKey(null)
      setPicker(null)
      return
    }
    if (next.kind === 'command' && harness?.capabilities.chatCommands !== true) {
      pickerSignatureRef.current = null
      setPicker(null)
      return
    }
    if (next.kind === 'mention' && worktreeId === null) {
      pickerSignatureRef.current = null
      setPicker(null)
      return
    }
    if (next.tokenKey === dismissedPickerKey) {
      pickerSignatureRef.current = null
      setPicker(null)
      return
    }
    // A caret move within the same token must not reset arrow-key navigation.
    const signature = `${next.kind}:${next.tokenKey}:${next.query}`
    if (pickerSignatureRef.current !== signature) {
      pickerSignatureRef.current = signature
      if (next.kind === 'command') {
        const items = buildCommandPickerItems(commands, next.query, {
          trigger: next.trigger,
          skillSigil: commandSkillSigil,
        })
        setPickerActive(preferredCommandPickerIndex(items, next.query))
      } else {
        setPickerActive(0)
      }
    }
    setPicker(next)
    if (next.kind === 'command' && !commandLoaded) void loadCommands()
  }, [commandLoaded, commandSkillSigil, commands, dismissedPickerKey, harness?.capabilities.chatCommands, loadCommands, worktreeId])

  const changeMode = useCallback(async (next: ChatPermissionMode) => {
    setMode(next)
    setModeSaving(true)
    setModeError(null)
    try {
      const result = await updateSession(hostId, sessionId, { permissionMode: next })
      if (result.session.permissionMode !== undefined) setMode(result.session.permissionMode)
      onSnapshotRefresh()
    } catch (cause) {
      setModeError(cause instanceof Error ? cause.message : 'The permission mode could not be changed.')
      if (session?.permissionMode !== undefined) setMode(session.permissionMode)
    } finally {
      setModeSaving(false)
    }
  }, [hostId, onSnapshotRefresh, session?.permissionMode, sessionId])

  const onEditorChange = useCallback((value: string, caret: number) => {
    setDraft(value)
    syncPicker(value, caret)
  }, [syncPicker])

  const onEditorSelect = useCallback((value: string, caret: number) => {
    syncPicker(value, caret)
  }, [syncPicker])

  const onPaste = useCallback((event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files)
    const readCopiedFiles = shellCopiedFilesReader()
    if (readCopiedFiles === null) {
      if (files.length > 0) {
        event.preventDefault()
        void attachFiles(files)
      }
      return
    }
    event.preventDefault()
    const text = event.clipboardData.getData('text/plain')
    void (async () => {
      let copied: ShellCopiedClipboardFile[] = []
      try {
        copied = await readCopiedFiles()
      } catch {
        copied = []
      }
      if (
        copied.length > 0
        && copiedFilesLabelOnly(text, copied.map((entry) => entry.name))
      ) {
        const nextFiles: File[] = []
        const localErrors: string[] = []
        for (const entry of copied) {
          const file = copiedClipboardFileToFile(entry)
          if (file !== null) nextFiles.push(file)
          else localErrors.push(copiedClipboardFileError(entry))
        }
        if (nextFiles.length > 0) await attachFiles(nextFiles)
        if (localErrors.length > 0) setAttachmentError(localErrors.join(' '))
        return
      }
      if (files.length > 0) {
        await attachFiles(files)
        return
      }
      if (text !== '') insertDraftText(text.replace(/\r\n|\r/gu, '\n'))
    })()
  }, [attachFiles, insertDraftText])

  const disabled = session === null || needsYou || terminal || session.state === 'starting'
  const hasDraft = draft.trim() !== '' || attachments.length > 0
  const stops = busy && !hasDraft
  const sendDisabled = disabled || !hasDraft
  const modes = harness?.capabilities.chatPermissionModes ?? Object.keys(PERMISSION_MODE_LABELS)
  const placeholder = needsYou
    ? 'Answer the request above to continue'
    : busy
      ? 'Queue a message for after this turn'
      : terminal
        ? (terminalPlaceholder ?? 'Resume or restart to continue')
        : 'Ask for changes, @ to mention files, / for commands'

  return {
    mode,
    modes,
    modeSaving,
    modeError,
    draft,
    sendError,
    picker,
    pickerActive,
    setPickerActive,
    closePicker: () => setPicker(null),
    pickerListRef,
    commandItems,
    mentionItems,
    commandLoading,
    commandError,
    commandLoaded,
    commandHasCommands,
    commandHasSkills,
    mentionIndexLoading,
    mentionIndexLoaded,
    mentionIndexError,
    mentionIndexTruncated,
    attachmentError,
    uploading,
    attachmentUploads,
    attachmentPreviews,
    editorRef,
    fileInputRef,
    disabled,
    hasDraft,
    stops,
    sendDisabled,
    placeholder,
    attachFiles,
    removeAttachment,
    send,
    steer,
    stop,
    appendQuote,
    appendDraft,
    changeMode,
    onEditorChange,
    onEditorSelect,
    onKeyDown,
    onPaste,
    completePicker,
    dispatchPickerCommand,
  }
}

export type ChatComposerModel = ReturnType<typeof useChatComposer>
