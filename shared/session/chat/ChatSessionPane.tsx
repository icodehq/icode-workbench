import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import ReactMarkdown from 'react-markdown'

import { handoffChatToTerminal, listChatCommands, stageChatFile } from '@shared/client/api/chat'
import { listHarnesses } from '@shared/client/api/harnesses'
import { listSessions, updateSession } from '@shared/client/api/sessions'
import { loadFileIndex, rankPathsWithHistory, withFolderPaths } from '@shared/files/quick-open'
import { readQuickOpenHistory, recordQuickOpenHistory } from '@shared/files/quick-open-history'
import type { ChatPermissionMode, Session } from '@shared/client/types/session'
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
import { projectChat, type ChatLiveLine, type ChatRow, type ChatToolRow } from '@shared/chat/projection'
import {
  buildCommandPickerItems,
  preferredCommandPickerIndex,
  skillSigilFor,
  type CommandPickerItem,
  type CommandTrigger,
} from '@shared/session/chat/command-picker'
import { ChatDisclosure } from './ChatDisclosure'
import { ChatSpinner } from './ChatSpinner'
import { useChatDisclosure } from './chat-disclosure-store'
import { rehypeChatWordFade } from './rehype-chat-word-fade'
import { useChatPacedText } from './use-chat-paced-text'
import type { ChatCommand, ChatQueueItem, ChatRequest } from '@shared/client/types/chat'
import './chat.css'

const RENDER_WINDOW = 120
const RENDER_STEP = 120
const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const MODE_LABELS: Record<string, string> = {
  ask: 'Ask every time',
  'accept-edits': 'Accept edits',
  auto: 'Auto',
  'full-access': 'Full access',
}

const LEADING_COMMAND_TRIGGER = /^\/(\S*)$/u
const MID_COMMAND_TRIGGER = /\s\/(\S*)$/u
const MENTION_TRIGGER = /(?:^|\s)@(\S*)$/u
const SKILL_SIGIL_TRIGGER = /(?:^|\s)\$(\S*)$/u
const COMMON_ENV_VARS = new Set(
  'PATH HOME USER SHELL PWD TMPDIR TEMP TMP LANG TERM XDG_CONFIG_HOME'.split(' '),
)

type ComposerPicker =
  | { kind: 'mention'; query: string; tokenStart: number; tokenKey: string }
  | { kind: 'command'; trigger: CommandTrigger; query: string; tokenStart: number; tokenKey: string }

/** Match a caret `$` skill query, leaving shell forms like `$HOME` as prose. */
function matchSkillSigil(before: string): string | null {
  const query = before.match(SKILL_SIGIL_TRIGGER)?.[1] ?? null
  if (query === null || query === '') return query
  const name = query.match(/^[\w:-]*/u)?.[0] ?? ''
  if (name === '' || name === '_' || /^[-\d]/u.test(name)) return null
  return !/[a-z]/u.test(name) && COMMON_ENV_VARS.has(name.toUpperCase()) ? null : query
}

/** The `/`, `$`, or `@` token the caret sits in, the way Orca opens its pickers from typed text. */
function deriveComposerPicker(
  value: string,
  caret: number,
  skillSigil: '$' | '/',
): ComposerPicker | null {
  const before = value.slice(0, caret)
  const command = before.match(LEADING_COMMAND_TRIGGER) ?? before.match(MID_COMMAND_TRIGGER)
  if (command !== null) {
    const query = command[1] ?? ''
    const tokenStart = before.length - query.length - 1
    return { kind: 'command', trigger: '/', query, tokenStart, tokenKey: `/:${String(tokenStart)}` }
  }
  if (skillSigil === '$') {
    const query = matchSkillSigil(before)
    if (query !== null) {
      const tokenStart = before.length - query.length - 1
      return { kind: 'command', trigger: '$', query, tokenStart, tokenKey: `$:${String(tokenStart)}` }
    }
  }
  const mention = before.match(MENTION_TRIGGER)
  if (mention !== null) {
    const query = mention[1] ?? ''
    const tokenStart = before.length - query.length - 1
    return { kind: 'mention', query, tokenStart, tokenKey: `@:${String(tokenStart)}` }
  }
  return null
}

function mentionPathParts(path: string): { name: string; parent: string; folder: boolean } {
  const folder = path.endsWith('/')
  const clean = folder ? path.slice(0, -1) : path
  const slash = clean.lastIndexOf('/')
  return {
    folder,
    name: `${clean.slice(slash + 1)}${folder ? '/' : ''}`,
    parent: slash === -1 ? '' : clean.slice(0, slash + 1),
  }
}

/** Quote the rare path that a bare `@` token cannot hold, the way Orca writes it. */
function formatMentionPath(path: string): string {
  if (!/[\s@]/u.test(path) && !/^["']/u.test(path)) return `@${path}`
  if (!path.includes('"')) return `@"${path}"`
  if (!path.includes("'")) return `@'${path}'`
  return `@"${path.replaceAll('"', '\\"')}"`
}

/** Orca stacks the command description under its name instead of pushing it to the row edge. */
function CommandPickerContent({ item }: { item: CommandPickerItem }) {
  const description = item.command.description
  return (
    <>
      {item.section === 'skills' ? <span className="chat-picker-icon">◆</span> : null}
      <span className="chat-picker-command">
        <span className="chat-picker-token-row">
          <span className="chat-picker-name">{item.token}</span>
          {item.command.argumentHint !== undefined && item.command.argumentHint !== '' ? (
            <span className="chat-picker-hint">{item.command.argumentHint}</span>
          ) : null}
          {item.scopeLabel !== undefined ? (
            <span className="chat-picker-scope">{item.scopeLabel}</span>
          ) : null}
        </span>
        {description !== undefined && description !== '' ? (
          <span className="chat-picker-description">{description}</span>
        ) : null}
        {item.annotation !== undefined ? (
          <span className="chat-picker-annotation" title={item.annotation}>
            {item.annotation}
          </span>
        ) : null}
      </span>
    </>
  )
}

function FilePickerContent({ path }: { path: string }) {
  const parts = mentionPathParts(path)
  return (
    <>
      <span className="chat-picker-icon">{parts.folder ? '▸' : '·'}</span>
      <span className="chat-picker-file">
        <span className="chat-picker-name">{parts.name}</span>
        {parts.parent !== '' ? <span className="chat-picker-description">{parts.parent}</span> : null}
      </span>
    </>
  )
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
  const [leavingLine, setLeavingLine] = useState<ChatLiveLine | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const pinnedRef = useRef(true)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pickerListRef = useRef<HTMLDivElement | null>(null)
  const pickerSignatureRef = useRef<string | null>(null)
  const commandRequestRef = useRef(false)
  const lastLiveLineRef = useRef<ChatLiveLine | null>(null)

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
    setMentionIndex([])
    setMentionIndexLoaded(false)
    setMentionIndexTruncated(false)
    setMentionIndexError(null)
    setLeavingLine(null)
    lastLiveLineRef.current = null
  }, [hostId, sessionId])

  // Let a settled activity line fade instead of vanishing; a new turn clears it.
  useEffect(() => {
    const line = projection.liveLine
    if (line !== null) {
      lastLiveLineRef.current = line
      setLeavingLine(null)
      return
    }
    const previous = lastLiveLineRef.current
    if (previous === null) return
    lastLiveLineRef.current = null
    setLeavingLine(previous)
    const timer = setTimeout(() => setLeavingLine(null), 600)
    return () => clearTimeout(timer)
  }, [projection.liveLine])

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
    pinnedRef.current = pinned
  }, [pinned])

  // Paced text and the live line grow without a store update; keep a pinned
  // transcript at the bottom while they reveal.
  useEffect(() => {
    if (!visible) return
    const content = transcriptRef.current
    if (content === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!pinnedRef.current) return
      const element = scrollRef.current
      if (element !== null) element.scrollTop = element.scrollHeight
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [visible, sessionId])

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

  const insertDraftText = useCallback((insertion: string) => {
    const element = inputRef.current
    const current = element?.value ?? draft
    if (element === null) {
      setDraft((value) => value + insertion)
      return
    }
    const start = element.selectionStart ?? current.length
    const end = element.selectionEnd ?? start
    const next = current.slice(0, start) + insertion + current.slice(end)
    setDraft(next)
    requestAnimationFrame(() => {
      element.focus()
      const caret = start + insertion.length
      element.setSelectionRange(caret, caret)
    })
  }, [draft])

  const attachFiles = useCallback(async (files: File[]) => {
    if (session === null || files.length === 0) return
    setAttachmentError(null)
    const imageSlots = Math.max(0, 8 - state.attachments.length)
    const images = harness?.capabilities.chatImages === true
      ? files.filter((file) => INLINE_IMAGE_TYPES.has(file.type)).slice(0, imageSlots)
      : []
    const staged = files.filter((file) => !images.includes(file))
    if (images.length > 0) {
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
  }, [
    draft,
    harness?.capabilities.chatImages,
    hostId,
    insertDraftText,
    session,
    sessionId,
    state.attachments.length,
    store,
  ])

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
  const pickerCommandItems = useMemo(() => {
    if (picker?.kind !== 'command') return []
    return buildCommandPickerItems(commands, picker.query, {
      trigger: picker.trigger,
      skillSigil: commandSkillSigil,
    })
  }, [commandSkillSigil, commands, picker])
  const commandPickerHasCommands = pickerCommandItems.some((item) => item.section === 'commands')
  const commandPickerHasSkills = pickerCommandItems.some((item) => item.section === 'skills')

  // The catalog usually arrives after the picker opens; land on the best match
  // once it does instead of leaving a stale highlight on the first row.
  const commandItemsRef = useRef<CommandPickerItem[] | null>(null)
  useEffect(() => {
    if (picker?.kind !== 'command') {
      commandItemsRef.current = null
      return
    }
    const previous = commandItemsRef.current
    commandItemsRef.current = pickerCommandItems
    if (previous !== null && previous.length === 0 && pickerCommandItems.length > 0) {
      setPickerActive(preferredCommandPickerIndex(pickerCommandItems, picker.query))
    }
  }, [picker, pickerCommandItems])

  const pickerMentionItems = useMemo(() => {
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
      replace(`${item.token}${space}`)
      return
    }
    const path = pickerMentionItems[index]
    if (path === undefined) return
    if (worktreeId !== null && !path.endsWith('/')) {
      recordQuickOpenHistory(hostId, worktreeId, path)
    }
    setPicker(null)
    replace(`${formatMentionPath(path)}${space}`)
  }, [draft, hostId, picker, pickerCommandItems, pickerMentionItems, worktreeId])

  /** Enter on a leading slash runs the command, the way Orca dispatches from its menu. */
  const dispatchPickerCommand = useCallback((item: CommandPickerItem) => {
    if (needsYou || terminal) return
    setPicker(null)
    setDismissedPickerKey(null)
    void send(item.token)
  }, [needsYou, send, terminal])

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
        const index = Math.min(pickerActive, itemCount - 1)
        if (
          picker.kind === 'command' &&
          event.key === 'Enter' &&
          picker.trigger === '/' &&
          picker.tokenStart === 0
        ) {
          const item = pickerCommandItems[index]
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
  }, [busy, completePicker, dispatchPickerCommand, draft, harness?.capabilities.chatSteer, picker, pickerActive, pickerCommandItems, pickerMentionItems.length, send, store])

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

  /** Toolbar `@` and `/` insert their trigger and open the same picker as typing. */
  const insertTrigger = useCallback((trigger: '@' | '/') => {
    const element = inputRef.current
    const start = element?.selectionStart ?? draft.length
    const end = element?.selectionEnd ?? start
    const prefix = start > 0 && !/\s/u.test(draft[start - 1] ?? '') ? ' ' : ''
    const next = draft.slice(0, start) + prefix + trigger + draft.slice(end)
    const caret = start + prefix.length + 1
    // Move focus before React commits so the next keypress (Escape) reaches
    // the composer rather than the toolbar button that was just clicked.
    element?.focus()
    setDraft(next)
    syncPicker(next, caret)
    requestAnimationFrame(() => {
      element?.focus()
      element?.setSelectionRange(caret, caret)
    })
  }, [draft, syncPicker])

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
        <div className="chat-transcript" aria-live="polite" ref={transcriptRef}>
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
          {projection.liveLine !== null ? (
            <ChatLiveLineView line={projection.liveLine} translate={translate} />
          ) : leavingLine !== null ? (
            <div className="chat-live-leave">
              <ChatLiveLineView line={leavingLine} translate={translate} />
            </div>
          ) : null}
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
          if (Array.from(event.dataTransfer.items).some((item) => item.kind === 'file')) {
            event.preventDefault()
          }
        }}
        onDrop={(event) => {
          const files = Array.from(event.dataTransfer.files)
          if (files.length > 0) {
            event.preventDefault()
            void attachFiles(files)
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
            if (files.length > 0) {
              event.preventDefault()
              void attachFiles(files)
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
            onClick={() => insertTrigger('@')}
          >@</button>
          <button
            type="button"
            className="chat-tool-button"
            title={translate('Attach a file')}
            aria-label={translate('Attach a file')}
            disabled={disabled || uploading > 0}
            onClick={() => fileInputRef.current?.click()}
          >+</button>
          {harness?.capabilities.chatCommands === true ? (
            <button
              type="button"
              className="chat-tool-button"
              title={translate('Commands and skills')}
              aria-label={translate('Commands and skills')}
              disabled={disabled}
              onClick={() => insertTrigger('/')}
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
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            void attachFiles(files)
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
              <div className="chat-mention-empty">
                {picker.query === ''
                  ? translate('No commands available.')
                  : translate('No matching commands.')}
              </div>
            ) : null}
            {picker.kind === 'mention' && (!mentionIndexLoaded || mentionIndexLoading) && pickerMentionItems.length === 0 ? (
              <div className="chat-mention-empty">{translate('Loading files…')}</div>
            ) : null}
            {picker.kind === 'mention' && mentionIndexError !== null ? (
              <div className="chat-mention-empty chat-card-error">{mentionIndexError}</div>
            ) : null}
            {picker.kind === 'mention' && mentionIndexTruncated ? (
              <div className="chat-mention-note">{translate('Index truncated to 5,000 files.')}</div>
            ) : null}
            {picker.kind === 'mention' && mentionIndexLoaded && !mentionIndexLoading && mentionIndexError === null && pickerMentionItems.length === 0 ? (
              <div className="chat-mention-empty">{translate('No matching files.')}</div>
            ) : null}
            {picker.kind === 'command' && pickerCommandItems.length > 0 ? (
              <div className="chat-mention-list" role="listbox" ref={pickerListRef} aria-label={translate('Commands and skills')}>
                {pickerCommandItems.map((item, index) => (
                  <Fragment key={item.id}>
                    {commandPickerHasSkills &&
                    commandPickerHasCommands &&
                    item.section === 'commands' &&
                    pickerCommandItems[index - 1]?.section !== 'commands' ? (
                      <div className="chat-picker-group">{translate('Commands')}</div>
                    ) : null}
                    {commandPickerHasSkills &&
                    item.section === 'skills' &&
                    pickerCommandItems[index - 1]?.section !== 'skills' ? (
                      <div className="chat-picker-group">{translate('Skills')}</div>
                    ) : null}
                    <button
                      type="button"
                      role="option"
                      aria-selected={index === Math.min(pickerActive, pickerCommandItems.length - 1)}
                      data-picker-index={index}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setPickerActive(index)}
                      onClick={() => completePicker(index)}
                    >
                      <CommandPickerContent item={item} />
                    </button>
                  </Fragment>
                ))}
              </div>
            ) : null}
            {picker.kind === 'mention' && pickerMentionItems.length > 0 ? (
              <div className="chat-mention-list" role="listbox" ref={pickerListRef} aria-label={translate('Mention a file')}>
                {pickerMentionItems.map((path, index) => (
                  <button
                    key={path}
                    type="button"
                    role="option"
                    aria-selected={index === Math.min(pickerActive, pickerMentionItems.length - 1)}
                    data-picker-index={index}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setPickerActive(index)}
                    onClick={() => completePicker(index)}
                  >
                    <FilePickerContent path={path} />
                  </button>
                ))}
              </div>
            ) : null}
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

function ChatReasoningBody({ text }: { text: string }) {
  return (
    <div className="chat-reasoning-body chat-markdown">
      <ReactMarkdown remarkPlugins={markdownRemarkPlugins} rehypePlugins={markdownRehypePlugins}>
        {text}
      </ReactMarkdown>
    </div>
  )
}

function ChatReasoningRow({ row }: { row: Extract<ChatRow, { kind: 'reasoning' }> }) {
  const [open, setOpen] = useChatDisclosure(row.reasoningKey ?? row.id)
  return (
    <div className="chat-reasoning">
      <ChatDisclosure
        open={open}
        onOpenChange={setOpen}
        chevron="end"
        summary={<span className="chat-reasoning-title">{row.title ?? 'Thought for a moment'}</span>}
      >
        <ChatReasoningBody text={row.text} />
      </ChatDisclosure>
    </div>
  )
}

function ChatLiveLineView({ line, translate }: { line: ChatLiveLine; translate: SessionTranslate }) {
  const [open, setOpen] = useChatDisclosure(line.reasoning?.key)
  const label = line.label === 'thinking' ? translate('Thinking') : translate('Working…')
  if (line.reasoning === null) {
    return (
      <div className="chat-live-line">
        <ChatSpinner />
        <span className="chat-live-line-label">{label}</span>
      </div>
    )
  }
  return (
    <div className="chat-live-line">
      <ChatSpinner />
      <ChatDisclosure
        open={open}
        onOpenChange={setOpen}
        chevron="end"
        summary={<span className="chat-live-line-label">{label}</span>}
      >
        <ChatReasoningBody text={line.reasoning.text} />
      </ChatDisclosure>
    </div>
  )
}

function AssistantMarkdown({ text, fading }: { text: string; fading: boolean }) {
  return (
    <div
      className="chat-markdown"
      data-word-fade={fading ? '' : undefined}
      data-block-fade={fading ? '' : undefined}
    >
      <ReactMarkdown
        remarkPlugins={markdownRemarkPlugins}
        rehypePlugins={fading
          ? [...markdownRehypePlugins, rehypeChatWordFade]
          : markdownRehypePlugins}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

function PacedAssistantMarkdown({
  text,
  paceKey,
  streaming,
}: {
  text: string
  paceKey: string
  streaming: boolean
}) {
  const paced = useChatPacedText(paceKey, text, streaming)
  return <AssistantMarkdown text={paced.text} fading={paced.fading} />
}

function ChatAssistantBody({ row }: { row: Extract<ChatRow, { kind: 'assistant' }> }) {
  if (row.paceKey === undefined) {
    return <AssistantMarkdown text={row.text} fading={false} />
  }
  return (
    <PacedAssistantMarkdown
      text={row.text}
      paceKey={row.paceKey}
      streaming={row.streaming === true}
    />
  )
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
        <ChatAssistantBody row={row} />
      </div>
    )
  }
  if (row.kind === 'reasoning') {
    return <ChatReasoningRow row={row} />
  }
  if (row.kind === 'tools') {
    return <ChatTools items={row.items} disclosureKey={row.id} />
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

type ToolCategory = 'command' | 'read' | 'edit' | 'search' | 'web' | 'plan' | 'agent' | 'other'

const TOOL_ICON_PATHS = {
  command: <><polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" /></>,
  read: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /></>,
  edit: <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />,
  search: <><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></>,
  web: <><circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></>,
  plan: <><path d="M3 6h.01M3 12h.01M3 18h.01" /><path d="m7 6 2 2 4-4" /><path d="m7 12 2 2 4-4" /><path d="m7 18 2 2 4-4" /></>,
  agent: <><rect x="4" y="8" width="16" height="12" rx="2" /><path d="M12 8V4H8" /><circle cx="9" cy="14" r="1" /><circle cx="15" cy="14" r="1" /></>,
  other: <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />,
}

function ToolIcon({ category }: { category: ToolCategory }) {
  return (
    <svg
      className="chat-tool-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {TOOL_ICON_PATHS[category]}
    </svg>
  )
}

function toolCategory(name: string): ToolCategory {
  const value = name.toLowerCase()
  if (/(bash|shell|command|exec|terminal)/u.test(value)) return 'command'
  if (/(read|view|cat)/u.test(value)) return 'read'
  if (/(edit|write|patch|replace|create)/u.test(value)) return 'edit'
  if (/(grep|glob|search|find)/u.test(value)) return 'search'
  if (/(web|fetch|http|browser)/u.test(value)) return 'web'
  if (/(todo|plan)/u.test(value)) return 'plan'
  if (/(task|agent|subagent)/u.test(value)) return 'agent'
  return 'other'
}

function toolVerb(category: ToolCategory, status: string): string {
  const running = status === 'running'
  const failed = status === 'failed'
  switch (category) {
    case 'command': return running ? 'Running' : failed ? 'Failed to run' : 'Ran'
    case 'read': return running ? 'Reading' : failed ? 'Failed to read' : 'Read'
    case 'edit': return running ? 'Editing' : failed ? 'Failed to edit' : 'Edited'
    case 'search': return running ? 'Searching' : failed ? 'Failed to search' : 'Searched'
    case 'web': return running ? 'Fetching' : failed ? 'Failed to fetch' : 'Fetched'
    case 'plan': return running ? 'Updating plan' : failed ? 'Failed to update plan' : 'Updated plan'
    case 'agent': return running ? 'Running agent' : failed ? 'Agent failed' : 'Ran agent'
    case 'other': return running ? 'Using' : failed ? 'Failed' : 'Used'
  }
}

function toolSummaryPart(category: ToolCategory, count: number, running: boolean): string {
  const one = count === 1
  switch (category) {
    case 'command': return `${running ? 'Running' : 'Ran'} ${String(count)} ${one ? 'command' : 'commands'}`
    case 'read': return `${running ? 'Reading' : 'Read'} ${String(count)} ${one ? 'file' : 'files'}`
    case 'edit': return `${running ? 'Editing' : 'Edited'} ${String(count)} ${one ? 'file' : 'files'}`
    case 'search': return `${running ? 'Searching' : 'Searched'} ${String(count)} ${one ? 'time' : 'times'}`
    case 'web': return `${running ? 'Fetching' : 'Fetched'} ${String(count)} ${one ? 'page' : 'pages'}`
    case 'plan': return running ? 'Updating the plan' : 'Updated the plan'
    case 'agent': return `${running ? 'Running' : 'Ran'} ${String(count)} ${one ? 'agent' : 'agents'}`
    case 'other': return `${running ? 'Using' : 'Used'} ${String(count)} ${one ? 'tool' : 'tools'}`
  }
}

/** A run reads as a sentence ("Read 2 files · Ran 1 command"), the way Orca summarizes tools. */
function toolRunSummary(items: ChatToolRow[], running: boolean): string {
  const counts = new Map<ToolCategory, number>()
  for (const item of items) {
    const category = toolCategory(item.name)
    counts.set(category, (counts.get(category) ?? 0) + 1)
  }
  const order: ToolCategory[] = ['command', 'read', 'edit', 'search', 'web', 'plan', 'agent', 'other']
  const parts = order.flatMap((category) => {
    const count = counts.get(category) ?? 0
    return count > 0 ? [toolSummaryPart(category, count, running)] : []
  })
  return parts.length > 0 ? parts.join(' · ') : (running ? 'Running tools' : 'Ran tools')
}

function diffLineKind(line: string): 'add' | 'del' | 'meta' | 'context' {
  if (/^(?:@@|diff |index |--- |\+\+\+ |\\ No newline)/u.test(line)) return 'meta'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

function DiffBlock({ value, limit = 80 }: { value: string; limit?: number }) {
  const [expanded, setExpanded] = useState(false)
  const lines = value.split('\n')
  const visible = expanded ? lines : lines.slice(0, limit)
  return (
    <div className="chat-diff">
      {visible.map((line, index) => {
        const kind = diffLineKind(line)
        const text = kind === 'add' || kind === 'del' ? line.slice(1) : line
        return (
          <div key={index} className={`chat-diff-line ${kind}`}>
            <span className="chat-diff-mark" aria-hidden="true">{kind === 'add' ? '+' : kind === 'del' ? '−' : ' '}</span>
            <span className="chat-diff-text">{text}</span>
          </div>
        )
      })}
      {lines.length > limit ? (
        <button type="button" className="chat-diff-more" onClick={() => setExpanded((current) => !current)}>
          {expanded ? 'Show less' : `Show ${String(lines.length - limit)} more lines`}
        </button>
      ) : null}
    </div>
  )
}

function ToolOutput({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const limit = 4000
  const shown = expanded || text.length <= limit ? text : `${text.slice(0, limit)}\n…`
  return (
    <>
      <pre className="chat-output">{shown}</pre>
      {text.length > limit ? (
        <button type="button" className="chat-output-more" onClick={() => setExpanded((current) => !current)}>
          {expanded ? 'Show less' : 'Show full output'}
        </button>
      ) : null}
    </>
  )
}

function ChatTool({ item }: { item: ChatToolRow }) {
  const [open, setOpen] = useChatDisclosure(`tool:${item.id}`)
  const category = toolCategory(item.name)
  const target = item.title.trim()
  const label = target !== ''
    ? toolVerb(category, item.status)
    : item.name !== 'Tool' ? item.name : 'Tool call'
  const hasDetail = item.diff !== '' || item.output !== ''
  const summary = (
    <>
      <ToolIcon category={category} />
      <span className="chat-tool-label">
        <span className="chat-tool-verb">{label}</span>
        {target !== '' ? <span className="chat-tool-target" title={target}>{target}</span> : null}
      </span>
      {item.status === 'failed' ? <span className="chat-tool-state failed">failed</span> : null}
    </>
  )
  if (!hasDetail) {
    return <div className="chat-tool chat-tool-static">{summary}</div>
  }
  return (
    <ChatDisclosure
      open={open}
      onOpenChange={setOpen}
      className="chat-tool"
      summaryClassName="chat-tool-summary"
      chevron="end"
      summary={summary}
    >
      {item.diff ? <DiffBlock value={item.diff} /> : null}
      {item.output ? <ToolOutput text={item.output} /> : null}
    </ChatDisclosure>
  )
}

const TOOL_RUN_WINDOW = 30

function ChatTools({ items, disclosureKey }: { items: ChatToolRow[]; disclosureKey: string }) {
  const [showAll, setShowAll] = useState(false)
  const [open, setOpen] = useChatDisclosure(disclosureKey)
  const running = items.some((item) => item.status === 'running')
  const failedCount = items.filter((item) => item.status === 'failed').length
  const hiddenCount = showAll ? 0 : Math.max(0, items.length - TOOL_RUN_WINDOW)
  const visible = hiddenCount > 0 ? items.slice(hiddenCount) : items
  const summary = toolRunSummary(items, running)
  return (
    <ChatDisclosure
      open={open}
      onOpenChange={setOpen}
      className={`chat-tools${running ? ' chat-tools-live' : ''}`}
      summaryClassName="chat-tools-summary"
      chevron="start"
      summary={
        <>
          <i className={running ? 'chat-dot-running' : failedCount > 0 ? 'chat-dot-failed' : 'chat-dot-done'} />
          <span className="chat-tools-label">
            {summary}{failedCount > 0 ? ` · ${String(failedCount)} failed` : ''}
          </span>
        </>
      }
    >
      <div>
        {hiddenCount > 0 ? (
          <button type="button" className="chat-tools-more" onClick={() => setShowAll(true)}>
            Show {hiddenCount} earlier {hiddenCount === 1 ? 'call' : 'calls'}
          </button>
        ) : null}
        {visible.map((item) => <ChatTool key={item.id} item={item} />)}
      </div>
    </ChatDisclosure>
  )
}

function ChatFile({ row }: { row: Extract<ChatRow, { kind: 'file' }> }) {
  return (
    <div className="chat-file">
      <div className="chat-file-head">
        <span>{row.path}</span>
        <span className="chat-file-stats"><i>+{row.additions}</i> <b>−{row.deletions}</b></span>
      </div>
      {row.diff !== '' ? <DiffBlock value={row.diff} limit={40} /> : null}
    </div>
  )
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
