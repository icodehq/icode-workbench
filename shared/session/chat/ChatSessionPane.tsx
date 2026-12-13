import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import ReactMarkdown from 'react-markdown'

import { handoffChatToTerminal, listChatCommands } from '@shared/client/api/chat'
import { listFiles } from '@shared/client/api/files'
import { listHarnesses } from '@shared/client/api/harnesses'
import { listSessions, updateSession } from '@shared/client/api/sessions'
import type { ChatPermissionMode, Session } from '@shared/client/types/session'
import type { FileEntry } from '@shared/client/types/files'
import type { Harness } from '@shared/client/types/harness'
import { markdownRehypePlugins, markdownRemarkPlugins } from '@shared/markdown/markdown-plugins'
import {
  SessionActionButtons,
  type SessionStatusAction,
  type SessionStatusLabels,
} from '@shared/session/SessionStatusView'
import type { SessionActionKind, SessionTranslate } from '@shared/session/session-status'
import { useSessionSnapshot } from '@shared/session/use-session-snapshot'
import { Button } from '@shared/ui'
import { useChatSession } from '@shared/chat/use-chat-session'
import { projectChat, type ChatRow, type ChatToolRow } from '@shared/chat/projection'
import type { ChatCommand, ChatQueueItem, ChatRequest } from '@shared/client/types/chat'
import './chat.css'

const RENDER_WINDOW = 120
const RENDER_STEP = 120

const MODE_LABELS: Record<string, string> = {
  ask: 'Ask every time',
  'accept-edits': 'Accept edits',
  auto: 'Auto',
  'full-access': 'Full access',
}

const LEADING_COMMAND_TRIGGER = /^\/(\S*)$/u
const MID_COMMAND_TRIGGER = /\s\/(\S*)$/u
const MENTION_TRIGGER = /(?:^|\s)@(\S*)$/u

type ComposerPicker =
  | { kind: 'mention'; query: string; tokenStart: number; tokenKey: string }
  | { kind: 'command'; query: string; tokenStart: number; tokenKey: string }

/** The `/` or `@` token the caret sits in, the way Orca opens its pickers from typed text. */
function deriveComposerPicker(value: string, caret: number): ComposerPicker | null {
  const before = value.slice(0, caret)
  const command = before.match(LEADING_COMMAND_TRIGGER) ?? before.match(MID_COMMAND_TRIGGER)
  if (command !== null) {
    const query = command[1] ?? ''
    const tokenStart = before.length - query.length - 1
    return { kind: 'command', query, tokenStart, tokenKey: `/:${String(tokenStart)}` }
  }
  const mention = before.match(MENTION_TRIGGER)
  if (mention !== null) {
    const query = mention[1] ?? ''
    const tokenStart = before.length - query.length - 1
    return { kind: 'mention', query, tokenStart, tokenKey: `@:${String(tokenStart)}` }
  }
  return null
}

/** `@src/ma` lists `src` and filters on `ma`. */
function splitMentionQuery(query: string): { directory: string; filter: string } {
  const slash = query.lastIndexOf('/')
  return slash === -1
    ? { directory: '', filter: query }
    : { directory: query.slice(0, slash), filter: query.slice(slash + 1) }
}

export interface ChatSessionPaneProps {
  hostId: string
  sessionId: string
  title: string
  visible: boolean
  isAdmin: boolean
  pendingAction?: SessionActionKind | 'close' | null
  labels: SessionStatusLabels
  translate: SessionTranslate
  onSessionSnapshot?: (session: Session) => void
  onOpenSession?: (session: Session) => void
  onAction: (action: SessionStatusAction) => void
}

function draftKey(hostId: string, sessionId: string): string {
  return `icode.chat.draft.${hostId}.${sessionId}`
}

function readDraft(hostId: string, sessionId: string): string {
  try {
    return localStorage.getItem(draftKey(hostId, sessionId)) ?? ''
  } catch {
    return ''
  }
}

function writeDraft(hostId: string, sessionId: string, value: string): void {
  try {
    if (value === '') localStorage.removeItem(draftKey(hostId, sessionId))
    else localStorage.setItem(draftKey(hostId, sessionId), value)
  } catch {
    // Storage can be unavailable; the draft still lives in the pane.
  }
}

function requestPayload(request: ChatRequest): Record<string, any> {
  const value = request.payload
  return value !== null && typeof value === 'object' ? value as Record<string, any> : {}
}

function requestOptions(payload: Record<string, any>): Array<{ label: string; description?: string }> {
  if (!Array.isArray(payload.options)) return []
  return payload.options.map((option: any) => typeof option === 'string'
    ? { label: option }
    : { label: String(option.label ?? ''), description: option.description })
    .filter((option) => option.label !== '')
}

function statusLabel(session: Session | null, active: boolean, needsYou: boolean): string {
  if (needsYou) return 'Needs you'
  if (active) return 'Working'
  if (session === null) return 'Loading'
  if (session.state === 'starting') return 'Starting'
  if (session.state === 'live') return 'Ready'
  if (session.state === 'failed') return 'Failed'
  if (session.state === 'unavailable') return 'Unavailable'
  if (session.state === 'exited') return 'Stopped'
  return session.state
}

export function ChatSessionPane({
  hostId,
  sessionId,
  title,
  visible,
  isAdmin,
  pendingAction = null,
  labels,
  translate,
  onSessionSnapshot,
  onOpenSession,
  onAction,
}: ChatSessionPaneProps) {
  const { store, state } = useChatSession(hostId, sessionId)
  const [snapshotNonce, setSnapshotNonce] = useState(0)
  const snapshot = useSessionSnapshot(hostId, sessionId, {
    enabled: true,
    refreshKey: snapshotNonce,
  })
  const session = snapshot.session
  const [harness, setHarness] = useState<Harness | null>(null)
  const [mode, setMode] = useState<ChatPermissionMode>('full-access')
  const [modeSaving, setModeSaving] = useState(false)
  const [modeError, setModeError] = useState<string | null>(null)
  const [draft, setDraft] = useState(() => readDraft(hostId, sessionId))
  const [sendError, setSendError] = useState<string | null>(null)
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionPath, setMentionPath] = useState('')
  const [mentionFilter, setMentionFilter] = useState('')
  const [mentionEntries, setMentionEntries] = useState<FileEntry[]>([])
  const [mentionLoading, setMentionLoading] = useState(false)
  const [mentionError, setMentionError] = useState<string | null>(null)
  const [commandOpen, setCommandOpen] = useState(false)
  const [commandFilter, setCommandFilter] = useState('')
  const [commands, setCommands] = useState<ChatCommand[]>([])
  const [commandLoading, setCommandLoading] = useState(false)
  const [commandError, setCommandError] = useState<string | null>(null)
  const [commandLoaded, setCommandLoaded] = useState(false)
  const [picker, setPicker] = useState<ComposerPicker | null>(null)
  const [pickerActive, setPickerActive] = useState(0)
  const [dismissedPickerKey, setDismissedPickerKey] = useState<string | null>(null)
  const [typedMentionEntries, setTypedMentionEntries] = useState<FileEntry[]>([])
  const [typedMentionLoading, setTypedMentionLoading] = useState(false)
  const [typedMentionError, setTypedMentionError] = useState<string | null>(null)
  const [handoffPending, setHandoffPending] = useState(false)
  const [handoffError, setHandoffError] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historySessions, setHistorySessions] = useState<Session[]>([])
  const [pinned, setPinned] = useState(true)
  const [renderLimit, setRenderLimit] = useState(RENDER_WINDOW)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pickerListRef = useRef<HTMLDivElement | null>(null)
  const pickerSignatureRef = useRef<string | null>(null)
  const commandRequestRef = useRef(false)

  const projection = useMemo(() => projectChat(state), [state])
  const activeTurn = store.activeTurn()
  const needsYou = projection.pendingRequests.length > 0
  const busy = activeTurn !== null
  const terminal = session !== null && (session.state === 'failed' || session.state === 'unavailable' || session.state === 'exited')
  const worktreeId = session?.worktreeId ?? null

  useEffect(() => {
    setDraft(readDraft(hostId, sessionId))
    setSendError(null)
    setModeError(null)
    setRenderLimit(RENDER_WINDOW)
    setCommands([])
    setCommandLoaded(false)
    setPicker(null)
    setDismissedPickerKey(null)
  }, [hostId, sessionId])

  useEffect(() => {
    writeDraft(hostId, sessionId, draft)
  }, [draft, hostId, sessionId])

  useEffect(() => {
    if (session === null) return
    if (session.permissionMode !== undefined) setMode(session.permissionMode)
    onSessionSnapshot?.(session)
  }, [session, onSessionSnapshot])

  useEffect(() => {
    let cancelled = false
    listHarnesses(hostId)
      .then((result) => {
        if (cancelled) return
        setHarness(result.harnesses.find((entry) => entry.id === session?.harness) ?? null)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [hostId, session?.harness])

  useEffect(() => {
    if (!visible) return
    const timer = window.setInterval(() => setSnapshotNonce((value) => value + 1), 5000)
    return () => window.clearInterval(timer)
  }, [visible])

  useEffect(() => {
    if (!pinned) return
    const element = scrollRef.current
    if (element === null) return
    element.scrollTop = element.scrollHeight
  }, [projection.rows.length, pinned, state.streaming])

  useEffect(() => {
    if (!visible) return
    const element = inputRef.current
    if (element === null) return
    const timer = window.setTimeout(() => element.focus(), 30)
    return () => window.clearTimeout(timer)
  }, [visible, sessionId])

  const onScroll = useCallback(() => {
    const element = scrollRef.current
    if (element === null) return
    setPinned(element.scrollHeight - element.scrollTop - element.clientHeight < 90)
  }, [])

  const uploadFiles = useCallback(async (files: File[]) => {
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (images.length === 0) return
    setAttachmentError(null)
    setUploading((count) => count + images.length)
    for (const file of images) {
      try {
        await store.uploadAttachment(file)
      } catch (cause) {
        setAttachmentError(cause instanceof Error ? cause.message : 'The image could not be attached.')
      } finally {
        setUploading((count) => Math.max(0, count - 1))
      }
    }
  }, [store])

  const send = useCallback(async (value: string) => {
    const text = value.trim()
    if ((text === '' && state.attachments.length === 0) || needsYou || terminal) return
    setSendError(null)
    const ids = state.attachments.map((attachment) => attachment.attachmentId)
    setDraft('')
    setPicker(null)
    try {
      if (busy) await store.enqueuePrompt(text, ids)
      else await store.sendPrompt(text, ids)
    } catch (cause) {
      setDraft(value)
      setSendError(cause instanceof Error ? cause.message : 'The message could not be sent.')
    }
  }, [busy, needsYou, state.attachments, store, terminal])

  const typedMentionParts = useMemo(
    () => (picker?.kind === 'mention' ? splitMentionQuery(picker.query) : null),
    [picker],
  )
  const typedMentionDirectory = typedMentionParts?.directory ?? null

  useEffect(() => {
    if (worktreeId === null || typedMentionDirectory === null) return
    let cancelled = false
    setTypedMentionLoading(true)
    setTypedMentionError(null)
    setTypedMentionEntries([])
    listFiles(hostId, worktreeId, typedMentionDirectory)
      .then((listing) => {
        if (cancelled) return
        setTypedMentionEntries(listing.entries.slice().sort((a, b) => {
          if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
          return a.name.localeCompare(b.name)
        }))
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setTypedMentionEntries([])
        setTypedMentionError(cause instanceof Error ? cause.message : 'Files could not be listed.')
      })
      .finally(() => {
        if (!cancelled) setTypedMentionLoading(false)
      })
    return () => { cancelled = true }
  }, [hostId, typedMentionDirectory, worktreeId])

  const pickerCommandItems = useMemo(() => {
    if (picker?.kind !== 'command') return []
    const query = picker.query.toLowerCase()
    return commands
      .filter((command) => query === '' || command.name.toLowerCase().includes(query))
      .slice(0, 40)
  }, [commands, picker])

  const pickerMentionItems = useMemo(() => {
    if (picker?.kind !== 'mention') return []
    const filter = typedMentionParts?.filter.toLowerCase() ?? ''
    return typedMentionEntries
      .filter((entry) => filter === '' || entry.name.toLowerCase().includes(filter))
      .slice(0, 40)
  }, [picker?.kind, typedMentionEntries, typedMentionParts?.filter])

  useEffect(() => {
    if (picker === null) return
    const element = pickerListRef.current?.querySelector<HTMLElement>(
      `[data-picker-index="${String(pickerActive)}"]`,
    )
    element?.scrollIntoView({ block: 'nearest' })
  }, [picker, pickerActive])

  const acceptPicker = useCallback((index: number) => {
    if (picker === null) return
    const element = inputRef.current
    const caret = element?.selectionStart ?? draft.length
    let tokenEnd = caret
    while (tokenEnd < draft.length && !/\s/u.test(draft[tokenEnd] ?? '')) tokenEnd += 1
    const space = draft[tokenEnd] === ' ' ? '' : ' '
    const replace = (token: string): void => {
      const next = draft.slice(0, picker.tokenStart) + token + draft.slice(tokenEnd)
      setDraft(next)
      requestAnimationFrame(() => {
        element?.focus()
        const position = picker.tokenStart + token.length
        element?.setSelectionRange(position, position)
      })
    }
    if (picker.kind === 'command') {
      const item = pickerCommandItems[index]
      if (item === undefined) return
      setPicker(null)
      replace(`${item.kind === 'skill' ? '$' : '/'}${item.name}${space}`)
      return
    }
    const entry = pickerMentionItems[index]
    if (entry === undefined) return
    if (entry.kind === 'directory') {
      pickerSignatureRef.current = `mention:${picker.tokenKey}:${entry.path}/`
      setPickerActive(0)
      setPicker({
        kind: 'mention',
        query: `${entry.path}/`,
        tokenStart: picker.tokenStart,
        tokenKey: picker.tokenKey,
      })
      replace(`@${entry.path}/`)
      return
    }
    setPicker(null)
    replace(`@${entry.path}${space}`)
  }, [draft, picker, pickerCommandItems, pickerMentionItems])

  const onComposerKey = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = (event.nativeEvent as unknown as { isComposing?: boolean }).isComposing
    if (!composing && picker !== null) {
      const itemCount = picker.kind === 'command' ? pickerCommandItems.length : pickerMentionItems.length
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && itemCount > 0) {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setPickerActive((active) => (active + step + itemCount) % itemCount)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && itemCount > 0) {
        event.preventDefault()
        acceptPicker(Math.min(pickerActive, itemCount - 1))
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
      if (busy && (event.metaKey || event.ctrlKey) && harness?.capabilities.chatSteer === true && draft.trim() !== '') {
        const value = draft
        setDraft('')
        setPicker(null)
        void store.steerActive(value).catch((cause: unknown) => {
          setDraft(value)
          setSendError(cause instanceof Error ? cause.message : 'The message could not be steered into the turn.')
        })
        return
      }
      void send(draft)
    } else if (event.key === 'Escape' && busy) {
      event.preventDefault()
      void store.cancelActive().catch(() => undefined)
    }
  }, [acceptPicker, busy, draft, harness?.capabilities.chatSteer, picker, pickerActive, pickerCommandItems.length, pickerMentionItems.length, send, store])

  const loadMention = useCallback(async (path: string) => {
    if (session === null) return
    setMentionLoading(true)
    setMentionError(null)
    try {
      const listing = await listFiles(hostId, session.worktreeId, path)
      setMentionPath(path)
      setMentionEntries(listing.entries.slice().sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
        return a.name.localeCompare(b.name)
      }))
    } catch (cause) {
      setMentionError(cause instanceof Error ? cause.message : 'Files could not be listed.')
    } finally {
      setMentionLoading(false)
    }
  }, [hostId, session])

  const insertMention = useCallback((path: string) => {
    const element = inputRef.current
    const insertion = '@' + path + ' '
    if (element === null) {
      setDraft((current) => current + insertion)
    } else {
      const start = element.selectionStart ?? draft.length
      const end = element.selectionEnd ?? start
      const next = draft.slice(0, start) + insertion + draft.slice(end)
      setDraft(next)
      requestAnimationFrame(() => {
        element.focus()
        const caret = start + insertion.length
        element.setSelectionRange(caret, caret)
      })
    }
    setMentionOpen(false)
    setMentionFilter('')
  }, [draft])

  const loadCommands = useCallback(async () => {
    if (commandRequestRef.current) return
    commandRequestRef.current = true
    setCommandLoading(true)
    setCommandError(null)
    try {
      const result = await listChatCommands(hostId, sessionId)
      setCommands(result.commands.slice().sort((a, b) => a.name.localeCompare(b.name)))
    } catch (cause) {
      setCommandError(cause instanceof Error ? cause.message : 'Commands could not be loaded.')
    } finally {
      commandRequestRef.current = false
      setCommandLoading(false)
      setCommandLoaded(true)
    }
  }, [hostId, sessionId])

  const insertCommand = useCallback((name: string, kind: string = 'command') => {
    const element = inputRef.current
    const insertion = (kind === 'skill' ? '$' : '/') + name + ' '
    if (element === null) {
      setDraft((current) => insertion + current)
    } else {
      const caret = element.selectionStart ?? draft.length
      const tokenStart = Math.max(draft.lastIndexOf('/', caret), draft.lastIndexOf('$', caret))
      const beforeToken = tokenStart > 0 ? draft.slice(tokenStart - 1, tokenStart) : ''
      const start = tokenStart >= 0 && (tokenStart === 0 || /\s/.test(beforeToken)) ? tokenStart : caret
      const next = draft.slice(0, start) + insertion + draft.slice(caret)
      setDraft(next)
      requestAnimationFrame(() => {
        element.focus()
        const position = start + insertion.length
        element.setSelectionRange(position, position)
      })
    }
    setCommandOpen(false)
    setCommandFilter('')
  }, [draft])

  const syncPicker = useCallback((value: string, caret: number) => {
    const next = deriveComposerPicker(value, caret)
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
    setMentionOpen(false)
    setCommandOpen(false)
    // A caret move within the same token must not reset arrow-key navigation.
    const signature = `${next.kind}:${next.tokenKey}:${next.query}`
    if (pickerSignatureRef.current !== signature) {
      pickerSignatureRef.current = signature
      setPickerActive(0)
    }
    setPicker(next)
    if (next.kind === 'command' && !commandLoaded) void loadCommands()
  }, [commandLoaded, dismissedPickerKey, harness?.capabilities.chatCommands, loadCommands, worktreeId])

  const openHistory = useCallback(async () => {
    if (historyOpen) { setHistoryOpen(false); return }
    if (session === null) return
    setHistoryOpen(true)
    setHistoryLoading(true)
    setHistoryError(null)
    try {
      const result = await listSessions(hostId, session.worktreeId)
      setHistorySessions(result.sessions.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : 'Conversations could not be loaded.')
    } finally {
      setHistoryLoading(false)
    }
  }, [historyOpen, hostId, session])

  const handoff = useCallback(async () => {
    setHandoffPending(true)
    setHandoffError(null)
    try {
      const result = await handoffChatToTerminal(hostId, sessionId)
      onOpenSession?.(result.session)
    } catch (cause) {
      setHandoffError(cause instanceof Error ? cause.message : 'The terminal session could not be opened.')
    } finally {
      setHandoffPending(false)
    }
  }, [hostId, sessionId, onOpenSession])

  const changeMode = useCallback(async (next: ChatPermissionMode) => {
    setMode(next)
    setModeSaving(true)
    setModeError(null)
    try {
      const result = await updateSession(hostId, sessionId, { permissionMode: next })
      if (result.session.permissionMode !== undefined) setMode(result.session.permissionMode)
      setSnapshotNonce((value) => value + 1)
    } catch (cause) {
      setModeError(cause instanceof Error ? cause.message : 'The permission mode could not be changed.')
      if (session?.permissionMode !== undefined) setMode(session.permissionMode)
    } finally {
      setModeSaving(false)
    }
  }, [hostId, sessionId, session?.permissionMode])

  const hiddenRows = Math.max(0, projection.rows.length - renderLimit)
  const visibleRows = hiddenRows > 0 ? projection.rows.slice(-renderLimit) : projection.rows

  const revealEarlier = useCallback(() => {
    const element = scrollRef.current
    const before = element?.scrollHeight ?? 0
    const preserve = () => {
      requestAnimationFrame(() => {
        if (element !== null) element.scrollTop += element.scrollHeight - before
      })
    }
    if (hiddenRows > 0) {
      setRenderLimit((limit) => limit + RENDER_STEP)
      preserve()
      return
    }
    if (!state.hasMore) return
    void store.loadOlder().then(() => {
      setRenderLimit((limit) => limit + 200)
      preserve()
    }).catch(() => undefined)
  }, [hiddenRows, state.hasMore, store])

  const modes = harness?.capabilities.chatPermissionModes ?? Object.keys(MODE_LABELS)
  const disabled = session === null || needsYou || terminal || session.state === 'starting'
  const showEmpty = state.phase !== 'loading' && projection.rows.length === 0 && projection.pendingRequests.length === 0

  if (state.phase === 'loading' && projection.rows.length === 0) {
    return <div className="chat-state">{translate('Loading chat…')}</div>
  }
  if (state.phase === 'error' && projection.rows.length === 0) {
    return (
      <div className="chat-state chat-state-error">
        <strong>{translate('The transcript could not be loaded.')}</strong>
        <span>{state.error}</span>
        <Button size="small" onClick={() => void store.reload()}>{translate('Retry')}</Button>
      </div>
    )
  }

  return (
    <section className="chat-pane" aria-label={title}>
      <header className="chat-header">
        <span className="chat-agent-mark" aria-hidden="true">{agentInitial(session?.harness)}</span>
        <div className="chat-header-text">
          <strong>{session?.title ?? title}</strong>
          <span>{session?.harness ?? 'agent'} · {session?.state ?? 'loading'}</span>
        </div>
        <span className={`chat-status chat-status-${needsYou ? 'attention' : busy ? 'working' : terminal ? 'failed' : 'ready'}`}>
          <i />{statusLabel(session, busy, needsYou)}
        </span>
        <span className="chat-header-grow" />
        <button
          type="button"
          className={`chat-handoff ${historyOpen ? 'chat-handoff-active' : ''}`}
          disabled={session === null}
          title={translate('Conversation history')}
          onClick={() => void openHistory()}
        >{translate('History')}</button>
        <button
          type="button"
          className="chat-handoff"
          disabled={handoffPending || session === null || session.state === 'starting'}
          title={translate('Open this conversation in a terminal')}
          onClick={() => void handoff()}
        >{handoffPending ? translate('Opening…') : translate('Terminal')}</button>
        <label className="chat-mode">
          <span>{translate('Permissions')}</span>
          <select
            value={mode}
            disabled={modeSaving || harness?.capabilities.chat !== true}
            onChange={(event) => void changeMode(event.target.value as ChatPermissionMode)}
            aria-label={translate('Permission mode')}
          >
            {modes.map((value) => <option key={value} value={value}>{MODE_LABELS[value] ?? value}</option>)}
          </select>
        </label>
      </header>

      {historyOpen ? (
        <div className="chat-history" role="dialog" aria-label={translate('Conversation history')}>
          <div className="chat-history-head">
            <strong>{translate('Conversations')}</strong>
            <span>{session?.worktreeId ?? ''}</span>
            <button type="button" onClick={() => setHistoryOpen(false)} aria-label={translate('Close')}>×</button>
          </div>
          {historyLoading ? <div className="chat-history-empty">{translate('Loading conversations…')}</div> : null}
          {historyError ? <div className="chat-history-empty chat-card-error">{historyError}</div> : null}
          <div className="chat-history-list">
            {historySessions.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={entry.id === sessionId ? 'chat-history-current' : ''}
                onClick={() => {
                  setHistoryOpen(false)
                  if (entry.id !== sessionId) onOpenSession?.(entry)
                }}
              >
                <span className="chat-history-title">{entry.title}</span>
                <span className="chat-history-meta">
                  {entry.harness} · {entry.kind === 'chat' ? translate('Chat') : translate('Terminal')} · {entry.state}
                </span>
                <span className="chat-history-time">{formatSessionTime(entry.updatedAt)}</span>
              </button>
            ))}
            {!historyLoading && historyError === null && historySessions.length === 0 ? (
              <div className="chat-history-empty">{translate('No conversations yet.')}</div>
            ) : null}
          </div>
        </div>
      ) : null}
      {modeError ? <div className="chat-banner"><span>{modeError}</span></div> : null}
      {handoffError ? <div className="chat-banner chat-banner-error"><span>{handoffError}</span></div> : null}
      {terminal ? (
        <div className={`chat-banner ${session?.state === 'failed' ? 'chat-banner-error' : ''}`}>
          <span>{session?.error?.message ?? translate('This chat is not running.')}</span>
          {session ? (
            <SessionActionButtons
              session={session}
              isAdmin={isAdmin}
              pendingAction={pendingAction}
              labels={labels}
              translate={translate}
              onAction={onAction}
            />
          ) : null}
        </div>
      ) : null}

      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-transcript" aria-live="polite">
          {hiddenRows > 0 || state.hasMore ? (
            <button
              type="button"
              className="chat-load-older"
              onClick={revealEarlier}
            >{hiddenRows > 0 ? translate('Show earlier messages') : translate('Load earlier messages')}</button>
          ) : null}
          {showEmpty ? (
            <div className="chat-empty">
              <span className="chat-empty-mark">{agentInitial(session?.harness)}</span>
              <h2>{translate('What are we building?')}</h2>
              <p>{translate('Ask the agent to inspect, edit, or test this worktree.')}</p>
            </div>
          ) : null}
          {visibleRows.map((row) => <ChatRowView key={row.id} row={row} />)}
        </div>
      </div>

      {!pinned ? (
        <button className="chat-jump" type="button" onClick={() => {
          setPinned(true)
          const element = scrollRef.current
          if (element !== null) element.scrollTop = element.scrollHeight
        }}>{translate('Jump to latest')}</button>
      ) : null}

      <div className="chat-dock">
        {projection.pendingRequests.slice(0, 1).map((request) => (
          <ChatRequestCard
            key={request.requestId}
            request={request}
            translate={translate}
            onPermission={(decision) => store.respondPermission(request.requestId, decision)}
            onQuestion={(answers) => store.respondQuestion(request.requestId, answers)}
          />
        ))}
        {projection.pendingRequests.length > 1 ? (
          <span className="chat-dock-more">{projection.pendingRequests.length - 1} more request(s)</span>
        ) : null}
      </div>

      <ChatQueueCards
        items={state.queue}
        canSteer={harness?.capabilities.chatSteer === true}
        onEdit={(queueId, text) => store.updateQueued(queueId, text)}
        onDelete={(queueId) => store.deleteQueued(queueId)}
        onSteer={(queueId) => store.steerQueued(queueId)}
      />
      <form
        className="chat-composer"
        onSubmit={(event: FormEvent) => { event.preventDefault(); void send(draft) }}
        onBlur={(event) => {
          if (picker === null) return
          const next = event.relatedTarget
          if (!(next instanceof Node) || !event.currentTarget.contains(next)) setPicker(null)
        }}
        onDragOver={(event) => {
          if (harness?.capabilities.chatImages === true && Array.from(event.dataTransfer.items).some((item) => item.kind === 'file')) {
            event.preventDefault()
          }
        }}
        onDrop={(event) => {
          if (harness?.capabilities.chatImages !== true) return
          const files = Array.from(event.dataTransfer.files)
          if (files.some((file) => file.type.startsWith('image/'))) {
            event.preventDefault()
            void uploadFiles(files)
          }
        }}
      >
        {sendError ? <div className="chat-composer-error">{sendError}</div> : null}
        <textarea
          ref={inputRef}
          value={draft}
          disabled={disabled}
          rows={1}
          placeholder={needsYou
            ? translate('Answer the request above to continue')
            : busy
              ? translate('Queue a message for after this turn')
              : terminal
                ? translate('Resume or restart to continue')
                : translate('Ask for changes, @ to mention files, / for commands')}
          onChange={(event) => {
            const element = event.currentTarget
            const value = event.target.value
            setDraft(value)
            element.style.height = 'auto'
            element.style.height = Math.min(180, element.scrollHeight) + 'px'
            syncPicker(value, element.selectionStart ?? value.length)
          }}
          onSelect={(event) => {
            const element = event.currentTarget
            syncPicker(element.value, element.selectionStart ?? element.value.length)
          }}
          onKeyDown={onComposerKey}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.some((file) => file.type.startsWith('image/'))) {
              event.preventDefault()
              void uploadFiles(files)
            }
          }}
          aria-label={translate('Message')}
        />
        {state.attachments.length > 0 || uploading > 0 || attachmentError !== null ? (
          <div className="chat-attachments">
            {state.attachments.map((attachment) => (
              <span className="chat-attachment" key={attachment.attachmentId}>
                <span className="chat-attachment-name" title={attachment.name}>{attachment.name}</span>
                <button
                  type="button"
                  aria-label={translate('Remove image')}
                  onClick={() => {
                    setAttachmentError(null)
                    void store.deleteAttachment(attachment.attachmentId).catch((cause: unknown) => {
                      setAttachmentError(cause instanceof Error ? cause.message : 'The image could not be removed.')
                    })
                  }}
                >×</button>
              </span>
            ))}
            {uploading > 0 ? <span className="chat-attachment chat-attachment-busy">{translate('Uploading image…')}</span> : null}
            {attachmentError !== null ? <span className="chat-attachment-error">{attachmentError}</span> : null}
          </div>
        ) : null}
        <div className="chat-composer-row">
          <button
            type="button"
            className="chat-tool-button"
            title={translate('Mention a file')}
            aria-label={translate('Mention a file')}
            disabled={session === null || disabled}
            onClick={() => {
              if (mentionOpen) { setMentionOpen(false); return }
              setPicker(null)
              setCommandOpen(false)
              setMentionOpen(true)
              setMentionFilter('')
              void loadMention('')
            }}
          >@</button>
          {harness?.capabilities.chatImages === true ? (
            <button
              type="button"
              className="chat-tool-button"
              title={translate('Attach an image')}
              aria-label={translate('Attach an image')}
              disabled={disabled || uploading > 0 || state.attachments.length >= 8}
              onClick={() => fileInputRef.current?.click()}
            >+</button>
          ) : null}
          {harness?.capabilities.chatCommands === true ? (
            <button
              type="button"
              className="chat-tool-button"
              title={translate('Commands and skills')}
              aria-label={translate('Commands and skills')}
              disabled={disabled}
              onClick={() => {
                if (commandOpen) { setCommandOpen(false); return }
                setPicker(null)
                setMentionOpen(false)
                setCommandOpen(true)
                setCommandFilter('')
                if (commands.length === 0) void loadCommands()
              }}
            >/</button>
          ) : null}
          <span className="chat-composer-hint">
            {busy
              ? (harness?.capabilities.chatSteer === true ? 'Enter queues · ⌘Enter steers · Esc stops' : 'Enter queues · Esc stops')
              : needsYou ? 'Waiting on you' : 'Enter to send · Shift+Enter for a new line'}
          </span>
          <span className="chat-composer-grow" />
          {busy ? (
            <button type="button" className="chat-stop" onClick={() => void store.cancelActive().catch(() => undefined)}>
              <i />{translate('Stop')}
            </button>
          ) : null}
          <button
            type="submit"
            className="chat-send"
            disabled={disabled || (draft.trim() === '' && state.attachments.length === 0)}
            aria-label={translate('Send')}
          >↑</button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            void uploadFiles(files)
          }}
        />
        {picker !== null ? (
          <div
            className="chat-mention chat-mention-inline"
            role="dialog"
            aria-label={picker.kind === 'command' ? translate('Commands and skills') : translate('Mention a file')}
          >
            {picker.kind === 'command' && (commandLoading || !commandLoaded) && pickerCommandItems.length === 0 ? (
              <div className="chat-mention-empty">{translate('Loading commands…')}</div>
            ) : null}
            {picker.kind === 'command' && commandError !== null ? (
              <div className="chat-mention-empty chat-card-error">{commandError}</div>
            ) : null}
            {picker.kind === 'command' && commandLoaded && commandError === null && pickerCommandItems.length === 0 ? (
              <div className="chat-mention-empty">{translate('No commands available.')}</div>
            ) : null}
            {picker.kind === 'mention' && typedMentionLoading && pickerMentionItems.length === 0 ? (
              <div className="chat-mention-empty">{translate('Loading files…')}</div>
            ) : null}
            {picker.kind === 'mention' && typedMentionError !== null ? (
              <div className="chat-mention-empty chat-card-error">{typedMentionError}</div>
            ) : null}
            {picker.kind === 'mention' && !typedMentionLoading && typedMentionError === null && pickerMentionItems.length === 0 ? (
              <div className="chat-mention-empty">{translate('No matching files.')}</div>
            ) : null}
            {picker.kind === 'command' && pickerCommandItems.length > 0 ? (
              <div className="chat-mention-list" role="listbox" ref={pickerListRef} aria-label={translate('Commands and skills')}>
                {pickerCommandItems.map((command, index) => (
                  <button
                    key={command.name}
                    type="button"
                    role="option"
                    aria-selected={index === Math.min(pickerActive, pickerCommandItems.length - 1)}
                    data-picker-index={index}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setPickerActive(index)}
                    onClick={() => acceptPicker(index)}
                  >
                    <span>{command.kind === 'skill' ? '◆' : '/'}</span>
                    <span>{command.name}</span>
                    <small>{command.description ?? command.kind}</small>
                  </button>
                ))}
              </div>
            ) : null}
            {picker.kind === 'mention' && pickerMentionItems.length > 0 ? (
              <div className="chat-mention-list" role="listbox" ref={pickerListRef} aria-label={translate('Mention a file')}>
                {pickerMentionItems.map((entry, index) => (
                  <button
                    key={entry.path}
                    type="button"
                    role="option"
                    aria-selected={index === Math.min(pickerActive, pickerMentionItems.length - 1)}
                    data-picker-index={index}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setPickerActive(index)}
                    onClick={() => acceptPicker(index)}
                  >
                    <span>{entry.kind === 'directory' ? '▸' : '·'}</span>
                    <span>{entry.name}</span>
                    <small>{entry.kind === 'directory' ? 'folder' : entry.path}</small>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {commandOpen ? (
          <div className="chat-mention" role="dialog" aria-label={translate('Commands and skills')}>
            <div className="chat-mention-head">
              <input
                autoFocus
                value={commandFilter}
                placeholder={translate('Search commands and skills…')}
                onChange={(event) => setCommandFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setCommandOpen(false)
                  if (event.key === 'Enter') {
                    const first = commands.find((command) => command.name.toLowerCase().includes(commandFilter.toLowerCase()))
                    if (first !== undefined) {
                      event.preventDefault()
                      insertCommand(first.name, first.kind)
                    }
                  }
                }}
              />
              <button type="button" onClick={() => setCommandOpen(false)}>×</button>
            </div>
            {commandLoading ? <div className="chat-mention-empty">{translate('Loading commands…')}</div> : null}
            {commandError ? <div className="chat-mention-empty chat-card-error">{commandError}</div> : null}
            <div className="chat-mention-list">
              {commands
                .filter((command) => commandFilter === '' || command.name.toLowerCase().includes(commandFilter.toLowerCase()))
                .map((command) => (
                  <button key={command.name} type="button" onClick={() => insertCommand(command.name, command.kind)}>
                    <span>{command.kind === 'skill' ? '◆' : '/'}</span>
                    <span>{command.name}</span>
                    <small>{command.description ?? command.kind}</small>
                  </button>
                ))}
              {!commandLoading && commandError === null && commands.length === 0 ? (
                <div className="chat-mention-empty">{translate('No commands available.')}</div>
              ) : null}
            </div>
          </div>
        ) : null}
        {mentionOpen ? (
          <div className="chat-mention" role="dialog" aria-label={translate('Mention a file')}>
            <div className="chat-mention-head">
              {mentionPath !== '' ? <button type="button" onClick={() => void loadMention(mentionPath.split('/').slice(0, -1).join('/'))}>..</button> : null}
              <input
                autoFocus
                value={mentionFilter}
                placeholder={translate('Search files…')}
                onChange={(event) => setMentionFilter(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Escape') setMentionOpen(false) }}
              />
              <button type="button" onClick={() => setMentionOpen(false)}>×</button>
            </div>
            {mentionLoading ? <div className="chat-mention-empty">{translate('Loading files…')}</div> : null}
            {mentionError ? <div className="chat-mention-empty chat-card-error">{mentionError}</div> : null}
            <div className="chat-mention-list">
              {mentionEntries
                .filter((entry) => mentionFilter === '' || entry.name.toLowerCase().includes(mentionFilter.toLowerCase()))
                .slice(0, 40)
                .map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => entry.kind === 'directory' ? void loadMention(entry.path) : insertMention(entry.path)}
                  >
                    <span>{entry.kind === 'directory' ? '▸' : '·'}</span>
                    <span>{entry.name}</span>
                    <small>{entry.kind === 'directory' ? 'folder' : entry.path}</small>
                  </button>
                ))}
            </div>
          </div>
        ) : null}
      </form>
    </section>
  )
}

function formatSessionTime(value: string): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return ''
  const delta = Date.now() - time
  if (delta < 60_000) return 'now'
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m`
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h`
  if (delta < 7 * 86_400_000) return `${Math.floor(delta / 86_400_000)}d`
  return new Date(time).toLocaleDateString()
}

function agentInitial(harness: string | undefined): string {
  if (harness === undefined) return 'A'
  return harness === 'claude' ? 'C' : harness === 'codex' ? 'C' : (harness.charAt(0).toUpperCase() || 'A')
}

function ChatRowView({ row }: { row: ChatRow }) {
  if (row.kind === 'user') {
    return (
      <div className={`chat-row chat-user ${row.pending ? 'chat-pending' : ''}`}>
        {row.attachments !== undefined && row.attachments.length > 0 ? (
          <div className="chat-row-attachments">
            {row.attachments.map((name) => <span key={name} className="chat-row-attachment">{name}</span>)}
          </div>
        ) : null}
        <div>{row.text}</div>
      </div>
    )
  }
  if (row.kind === 'assistant') {
    return (
      <div className="chat-row chat-assistant">
        <div className="chat-markdown">
          <ReactMarkdown remarkPlugins={markdownRemarkPlugins} rehypePlugins={markdownRehypePlugins}>
            {row.text}
          </ReactMarkdown>
        </div>
      </div>
    )
  }
  if (row.kind === 'reasoning') {
    return (
      <details className="chat-reasoning">
        <summary>{row.title ?? 'Thought for a moment'}</summary>
        <div>{row.text}</div>
      </details>
    )
  }
  if (row.kind === 'tools') {
    return <ChatTools items={row.items} />
  }
  if (row.kind === 'file') {
    return <ChatFile row={row} />
  }
  if (row.kind === 'plan') {
    return (
      <div className="chat-notice chat-notice-info">
        <strong>Plan</strong>
        <span>{row.text}</span>
        {row.steps.length > 0 ? <ul>{row.steps.map((step, index) => <li key={index}>{step}</li>)}</ul> : null}
      </div>
    )
  }
  if (row.kind === 'notice') {
    return (
      <div className={`chat-notice chat-notice-${row.level}`}>
        <strong>{row.title}</strong>
        {row.message ? <span>{row.message}</span> : null}
        {row.details ? <details><summary>Details</summary><pre>{row.details}</pre></details> : null}
      </div>
    )
  }
  return <div className="chat-receipt"><span>✓</span><span>{row.title}</span><span>·</span><span>{row.answer}</span><span className="chat-receipt-by">{row.by}</span></div>
}

function ChatQueueCards({
  items,
  canSteer,
  onEdit,
  onDelete,
  onSteer,
}: {
  items: ChatQueueItem[]
  canSteer: boolean
  onEdit: (queueId: string, text: string) => Promise<void>
  onDelete: (queueId: string) => Promise<void>
  onSteer: (queueId: string) => Promise<void>
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [value, setValue] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  if (items.length === 0) return null
  const run = async (queueId: string, action: () => Promise<void>) => {
    setBusyId(queueId)
    try {
      await action()
      setEditing(null)
    } finally {
      setBusyId(null)
    }
  }
  return (
    <div className="chat-queue">
      {items.map((item) => (
        <div className="chat-queue-item" key={item.queueId}>
          <span className="chat-queue-position">{item.position}</span>
          {editing === item.queueId ? (
            <input
              autoFocus
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void run(item.queueId, () => onEdit(item.queueId, value))
                if (event.key === 'Escape') setEditing(null)
              }}
              aria-label="Queued message"
            />
          ) : (
            <span className="chat-queue-text">{item.text}</span>
          )}
          <span className="chat-queue-actions">
            {editing === item.queueId ? (
              <>
                <button type="button" onClick={() => void run(item.queueId, () => onEdit(item.queueId, value))} disabled={busyId === item.queueId}>Save</button>
                <button type="button" onClick={() => setEditing(null)}>Cancel</button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => { setEditing(item.queueId); setValue(item.text) }}>Edit</button>
                {canSteer ? <button type="button" onClick={() => void run(item.queueId, () => onSteer(item.queueId))} disabled={busyId === item.queueId}>Steer</button> : null}
                <button type="button" onClick={() => void run(item.queueId, () => onDelete(item.queueId))} disabled={busyId === item.queueId}>Delete</button>
              </>
            )}
          </span>
        </div>
      ))}
    </div>
  )
}

function ChatTools({ items }: { items: ChatToolRow[] }) {
  const running = items.some((item) => item.status === 'running')
  return (
    <details className="chat-tools" open>
      <summary>
        <i className={running ? 'chat-dot-running' : 'chat-dot-done'} />
        {running ? 'Running' : 'Ran'} {items.length} {items.length === 1 ? 'tool' : 'tools'}
      </summary>
      <div>
        {items.map((item) => (
          <details key={item.id} className="chat-tool">
            <summary>
              <span className="chat-tool-name">{item.name}</span>
              <span className="chat-tool-title">{item.title}</span>
              <span className={`chat-tool-status ${item.status}`}>{item.status === 'running' ? 'running…' : item.status}</span>
            </summary>
            {item.diff ? <pre className="chat-diff">{formatDiff(item.diff)}</pre> : null}
            {item.output ? <pre className="chat-output">{item.output}</pre> : null}
            {item.path && !item.diff ? <span className="chat-tool-path">{item.path}</span> : null}
          </details>
        ))}
      </div>
    </details>
  )
}

function ChatFile({ row }: { row: Extract<ChatRow, { kind: 'file' }> }) {
  const lines = row.diff === '' ? [] : row.diff.split('\n').slice(0, 40)
  return (
    <div className="chat-file">
      <div className="chat-file-head">
        <span>{row.path}</span>
        <span className="chat-file-stats"><i>+{row.additions}</i> <b>−{row.deletions}</b></span>
      </div>
      {lines.length > 0 ? <pre>{lines.map((line) => <div key={line} className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''}>{line}</div>)}</pre> : null}
    </div>
  )
}

function formatDiff(value: string): string {
  return value.split('\n').slice(0, 80).join('\n')
}

function ChatRequestCard({
  request,
  translate,
  onPermission,
  onQuestion,
}: {
  request: ChatRequest
  translate: SessionTranslate
  onPermission: (decision: 'allow' | 'always' | 'deny') => Promise<void>
  onQuestion: (answers: string[]) => Promise<void>
}) {
  const payload = requestPayload(request)
  const options = requestOptions(payload)
  const [selected, setSelected] = useState<number | null>(options.length > 0 ? 0 : null)
  const [answers, setAnswers] = useState<string[]>([])
  const [other, setOther] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setSelected(payload.multiple ? null : options.length > 0 ? 0 : null)
    setAnswers([])
    setOther('')
    setError(null)
  }, [request.requestId])

  const submitQuestion = async () => {
    const chosen = payload.multiple ? [...answers] : []
    const option = selected !== null ? options[selected] : undefined
    if (!payload.multiple && option !== undefined) chosen.push(option.label)
    if (other.trim() !== '') chosen.push(other.trim())
    if (chosen.length === 0) return
    setSubmitting(true)
    setError(null)
    try {
      await onQuestion(chosen)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The answer could not be sent.')
    } finally {
      setSubmitting(false)
    }
  }

  const answerPermission = async (decision: 'allow' | 'always' | 'deny') => {
    setSubmitting(true)
    setError(null)
    try {
      await onPermission(decision)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The decision could not be sent.')
    } finally {
      setSubmitting(false)
    }
  }

  if (request.kind === 'question') {
    return (
      <div className="chat-card">
        <div className="chat-card-label">{translate('Question')}</div>
        <strong>{payload.question ?? payload.title ?? translate('The agent needs an answer.')}</strong>
        {payload.description ? <p>{payload.description}</p> : null}
        {options.map((option, index) => (
          <label key={option.label} className={`chat-option ${selected === index ? 'selected' : ''}`}>
            <input
              type={payload.multiple ? 'checkbox' : 'radio'}
              name={request.requestId}
              checked={payload.multiple ? answers.includes(option.label) : selected === index}
              onChange={() => {
                if (payload.multiple) {
                  setAnswers((current) => current.includes(option.label)
                    ? current.filter((entry) => entry !== option.label)
                    : [...current, option.label])
                } else {
                  setSelected(index)
                }
              }}
            />
            <span>
              <span>{option.label}</span>
              {option.description ? <small>{option.description}</small> : null}
            </span>
          </label>
        ))}
        <div className="chat-other">
          <input value={other} placeholder={translate('Other answer…')} onChange={(event) => setOther(event.target.value)} />
        </div>
        {error ? <div className="chat-card-error">{error}</div> : null}
        <div className="chat-card-actions">
          <Button size="small" loading={submitting} onClick={() => void submitQuestion()}>{translate('Submit')}</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="chat-card">
      <div className="chat-card-label">{translate('Permission')}</div>
      <strong>{payload.title ?? translate('Allow this action?')}</strong>
      {payload.description ? <p>{payload.description}</p> : null}
      {payload.command ? <pre className="chat-command">{payload.command}</pre> : null}
      {payload.path ? <div className="chat-command">{payload.path}</div> : null}
      {error ? <div className="chat-card-error">{error}</div> : null}
      <div className="chat-card-actions">
        <Button size="small" type="primary" loading={submitting} onClick={() => void answerPermission('allow')}>{translate('Allow once')}</Button>
        <Button size="small" loading={submitting} onClick={() => void answerPermission('always')}>{translate('Always allow')}</Button>
        <Button size="small" type="text" loading={submitting} onClick={() => void answerPermission('deny')}>{translate('Deny')}</Button>
      </div>
    </div>
  )
}
