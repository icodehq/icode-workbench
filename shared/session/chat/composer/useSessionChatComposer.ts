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
import { useComposerAttachments } from './useComposerAttachments'
import { useComposerCore, type ComposerPickerSource } from './useComposerCore'

export interface UseSessionChatComposerOptions {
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

/**
 * Session/bot Chat surface adapter for the shared chat composer: session store
 * send/steer/stop, harness capability gates, command/skill/file pickers,
 * permission mode and draft persistence stay exactly as they were.
 */
export function useSessionChatComposer({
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
}: UseSessionChatComposerOptions) {
  const worktreeId = session?.worktreeId ?? null
  const [mode, setMode] = useState<ChatPermissionMode>(session?.permissionMode ?? 'full-access')
  const [modeSaving, setModeSaving] = useState(false)
  const [modeError, setModeError] = useState<string | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  const [commands, setCommands] = useState<ChatCommand[]>([])
  const [commandLoading, setCommandLoading] = useState(false)
  const [commandError, setCommandError] = useState<string | null>(null)
  const [commandLoaded, setCommandLoaded] = useState(false)
  const [mentionIndex, setMentionIndex] = useState<string[]>([])
  const [mentionIndexLoading, setMentionIndexLoading] = useState(false)
  const [mentionIndexLoaded, setMentionIndexLoaded] = useState(false)
  const [mentionIndexTruncated, setMentionIndexTruncated] = useState(false)
  const [mentionIndexError, setMentionIndexError] = useState<string | null>(null)
  const commandRequestRef = useRef(false)
  const commandItemsRef = useRef<CommandPickerItem[] | null>(null)
  const pickerItemsRef = useRef<{ commandItems: CommandPickerItem[]; mentionItems: string[] }>({
    commandItems: [],
    mentionItems: [],
  })
  const chooseRef = useRef<
    (picker: ComposerPicker, index: number, source: ComposerPickerSource) => void
  >(() => {})
  const enterRef = useRef<(event: KeyboardEvent<HTMLTextAreaElement>) => void>(() => {})
  const escapeRef = useRef<(event: KeyboardEvent<HTMLTextAreaElement>) => void>(() => {})
  const commandSkillSigil = skillSigilFor(harness?.id ?? session?.harness)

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

  const core = useComposerCore({
    initialDraft: () => readDraft(hostId, sessionId),
    picker: {
      derive: (value, caret) => deriveComposerPicker(value, caret, commandSkillSigil),
      available: (next) => {
        if (next.kind === 'command' && harness?.capabilities.chatCommands !== true) return false
        if (next.kind === 'mention' && worktreeId === null) return false
        return true
      },
      initialActive: (next) => {
        if (next.kind !== 'command') return 0
        const items = buildCommandPickerItems(commands, next.query, {
          trigger: next.trigger,
          skillSigil: commandSkillSigil,
        })
        return preferredCommandPickerIndex(items, next.query)
      },
      onSync: (next) => {
        if (next.kind === 'command' && !commandLoaded) void loadCommands()
      },
      itemCount: (next) => next.kind === 'command'
        ? pickerItemsRef.current.commandItems.length
        : next.kind === 'mention' ? pickerItemsRef.current.mentionItems.length : 0,
      choose: (next, index, source) => chooseRef.current(next, index, source),
    },
    onEnter: (event) => { enterRef.current(event) },
    onEscape: (event) => { escapeRef.current(event) },
  })
  const {
    draft,
    picker,
    pickerActive,
    setPickerActive,
    closePicker,
    clearDismissed,
    resetPicker,
    queueSelection,
    choosePicker,
    pickerListRef,
    pickerListId,
    pickerOptionId,
    editorRef,
    fileInputRef,
    replaceDraftRange,
    insertDraftText,
    setDraft,
    onEditorChange,
    onEditorSelect,
    onKeyDown,
    onCompositionStart,
    onCompositionEnd,
  } = core

  const uploadAttachment = useCallback((file: File) => store.uploadAttachment(file), [store])
  const deleteAttachment = useCallback((attachmentId: string) => store.deleteAttachment(attachmentId), [store])
  const stageFile = useCallback(async (file: File) => {
    const result = await stageChatFile(hostId, sessionId, file)
    return `${formatMentionPath(result.path)} `
  }, [hostId, sessionId])
  const attachmentsCore = useComposerAttachments({
    attachments,
    canAttach: session !== null,
    imagesOnly: false,
    canInlineImages: harness?.capabilities.chatImages === true,
    upload: uploadAttachment,
    remove: deleteAttachment,
    stageFile,
    insertText: insertDraftText,
  })
  const {
    attachmentError,
    uploading,
    attachmentUploads,
    attachmentPreviews,
    attachFiles,
    removeAttachment,
    reset: resetAttachments,
    setAttachmentError,
  } = attachmentsCore

  useEffect(() => {
    setDraft(readDraft(hostId, sessionId))
    setSendError(null)
    setModeError(null)
    setCommands([])
    setCommandLoading(false)
    setCommandError(null)
    setCommandLoaded(false)
    resetPicker()
    setMentionIndex([])
    setMentionIndexLoading(false)
    setMentionIndexLoaded(false)
    setMentionIndexTruncated(false)
    setMentionIndexError(null)
    resetAttachments()
    commandRequestRef.current = false
  }, [hostId, resetAttachments, resetPicker, sessionId, setDraft])

  useEffect(() => {
    writeDraft(hostId, sessionId, draft)
  }, [draft, hostId, sessionId])

  useEffect(() => {
    if (session?.permissionMode !== undefined) setMode(session.permissionMode)
  }, [session?.permissionMode])

  useEffect(() => {
    if (!visible) return
    const timer = window.setTimeout(() => {
      const active = document.activeElement
      // Never steal focus from a control the user (or another pane) focused
      // during the initial autofocus delay, e.g. Escape returning focus to the
      // background-task dock toggle.
      if (active !== null && active !== document.body && active !== document.documentElement) return
      editorRef.current?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [editorRef, visible, sessionId])

  const appendQuote = useCallback((text: string) => {
    setSendError(null)
    closePicker()
    const quote = formatChatQuote(text)
    setDraft((current) => {
      const next = appendChatQuote(current, quote)
      queueSelection(next, next.length, next.length)
      return next
    })
  }, [closePicker, queueSelection, setDraft])

  const appendDraft = useCallback((text: string): boolean => {
    if (text === '') return false
    setSendError(null)
    closePicker()
    setDraft((current) => {
      const kept = current.trimEnd()
      const next = kept === '' ? text : `${kept}\n\n${text}`
      queueSelection(next, next.length, next.length)
      return next
    })
    return true
  }, [closePicker, queueSelection, setDraft])

  const send = useCallback(async (value: string) => {
    const text = value.trim()
    if ((text === '' && attachments.length === 0) || needsYou || terminal) return
    setSendError(null)
    const ids = attachments.map((attachment) => attachment.attachmentId)
    setDraft('')
    closePicker()
    onRevealLatest()
    try {
      // Send with the host's queue-if-active hint: the host decides whether a
      // running turn should hold the message. The client never queues locally.
      await store.sendPrompt(text, ids)
    } catch (cause) {
      setDraft(value)
      setSendError(cause instanceof Error ? cause.message : 'The message could not be sent.')
    }
  }, [attachments, closePicker, needsYou, onRevealLatest, setDraft, store, terminal])

  const steer = useCallback(async (value: string) => {
    const text = value.trim()
    if (text === '') return
    setSendError(null)
    setDraft('')
    closePicker()
    onRevealLatest()
    try {
      await store.steerActive(text)
    } catch (cause) {
      setDraft(value)
      setSendError(cause instanceof Error ? cause.message : 'The message could not be steered into the turn.')
    }
  }, [closePicker, onRevealLatest, setDraft, store])

  const stop = useCallback(() => {
    void store.cancelActive().catch(() => undefined)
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
  }, [picker, commandItems, setPickerActive])

  const mentionItems = useMemo(() => {
    if (picker?.kind !== 'mention') return []
    const query = picker.query.trim()
    const history = readQuickOpenHistory(hostId, worktreeId ?? '')
    const candidates = query === '' ? mentionIndex : withFolderPaths(mentionIndex)
    return rankPathsWithHistory(candidates, query, history, 20).map((entry) => entry.path)
  }, [hostId, mentionIndex, picker, worktreeId])
  pickerItemsRef.current = { commandItems, mentionItems }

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
  }, [attachFiles, insertDraftText, setAttachmentError])

  chooseRef.current = (current, index, source) => {
    const editor = editorRef.current
    const caret = editor?.getSelection().start ?? draft.length
    const currentValue = editor?.getValue() ?? draft
    let tokenEnd = caret
    while (tokenEnd < currentValue.length && !/\s/u.test(currentValue[tokenEnd] ?? '')) tokenEnd += 1
    const space = currentValue[tokenEnd] === ' ' ? '' : ' '
    const replaceToken = (token: string): void => {
      closePicker()
      replaceDraftRange(current.tokenStart, tokenEnd, token + space)
    }
    if (current.kind === 'command') {
      const item = commandItems[index]
      if (item === undefined) return
      if (
        source === 'enter'
        && current.trigger === '/'
        && current.tokenStart === 0
        && item.section === 'commands'
      ) {
        if (needsYou || terminal) return
        closePicker()
        clearDismissed()
        void send(item.token)
        return
      }
      replaceToken(item.token)
      return
    }
    if (current.kind === 'mention') {
      const path = mentionItems[index]
      if (path === undefined) return
      if (worktreeId !== null && !path.endsWith('/')) {
        recordQuickOpenHistory(hostId, worktreeId, path)
      }
      replaceToken(formatMentionPath(path))
    }
  }

  enterRef.current = (event) => {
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
  }

  escapeRef.current = (event) => {
    if (busy) {
      event.preventDefault()
      stop()
    }
  }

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
    closePicker,
    pickerListRef,
    pickerListId,
    pickerOptionId,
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
    insertDraftText,
    changeMode,
    onEditorChange,
    onEditorSelect,
    onKeyDown,
    onCompositionStart,
    onCompositionEnd,
    onPaste,
    choosePicker,
  }
}

export type SessionChatComposerModel = ReturnType<typeof useSessionChatComposer>
