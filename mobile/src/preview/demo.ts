import type { ChatEvent } from '@shared/client/types/chat'
import type { HttpRequest, HttpResponse, SocketHandlers } from '../transport/types'

export const DEMO_HOST = 'demo.icode.local'
export const DEMO_INSTANCE_ID = 'ins_demo'
export const DEMO_FINGERPRINT = `sha256:${'d'.repeat(64)}`
export const DEMO_DESKTOP_NAME = 'DESKTOP-B6B61NN'

export function createDemoPairingPayload(now = Date.now()): string {
  return JSON.stringify({
    v: 1,
    id: DEMO_INSTANCE_ID,
    n: DEMO_DESKTOP_NAME,
    s: [`https://${DEMO_HOST}:6768`],
    t: 'pair_demo_preview',
    exp: now + 10 * 60_000,
    fp: DEMO_FINGERPRINT,
    api: 2,
  })
}

function json(body: unknown, status = 200): HttpResponse {
  return { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

const BASE_NOW = Date.now()

interface DemoActivity {
  state: 'idle' | 'working' | 'waiting'
  workingMode?: string
  toolName: string | null
  unread: boolean
  outcome: 'completed' | 'failed' | null
  since: number
  source: string
  prompt: string | null
  message: string | null
  attentionKind: 'permission' | 'question' | null
  subagents: unknown[]
}

interface DemoSession {
  id: string
  worktreeId: string
  title: string
  kind: 'chat'
  harness: string
  providerId: string
  state: 'starting' | 'live' | 'exited' | 'failed' | 'unavailable'
  exitCode: number | null
  exitRequested: boolean
  error: { code: string; message: string } | null
  resumeAvailable: boolean
  exitedAt: string | null
  attentionAcked: boolean
  createdAt: string
  updatedAt: string
  activity: DemoActivity
}

interface DemoHost {
  id: string
  name: string
  online: boolean
  platform: string
  arch: string
  version: string
  revoked: boolean
  lastSeenAt: string | null
}

function activity(patch: Partial<DemoActivity>): DemoActivity {
  return {
    state: 'idle',
    toolName: null,
    unread: false,
    outcome: null,
    since: BASE_NOW,
    source: 'hook',
    prompt: null,
    message: null,
    attentionKind: null,
    subagents: [],
    ...patch,
  }
}

const HOSTS: DemoHost[] = [
  { id: 'hst_local', name: 'This PC', online: true, platform: 'windows', arch: 'amd64', version: '0.106.2-dev', revoked: false, lastSeenAt: null },
  { id: 'hst_wsl', name: 'Ubuntu-26.04 (WSL)', online: true, platform: 'linux', arch: 'amd64', version: '0.106.2-dev', revoked: false, lastSeenAt: null },
  { id: 'hst_mac', name: 'Studio Mac', online: false, platform: 'darwin', arch: 'arm64', version: '0.106.2-dev', revoked: false, lastSeenAt: null },
]

const REPOS: Record<string, unknown[]> = {
  hst_local: [
    { id: 'repo_icode', path: 'D:\\Development\\OrcaProjects\\iCode', name: 'icode-workbench', defaultBranch: 'master', available: true },
  ],
  hst_wsl: [
    { id: 'repo_icode', path: '/home/olive/dev/icode-workbench', name: 'icode-workbench', defaultBranch: 'master', available: true },
  ],
}

const WORKTREES: Record<string, unknown[]> = {
  'hst_local:repo_icode': [
    { id: 'wt_local_master', repoId: 'repo_icode', kind: 'primary', path: 'D:\\Development\\OrcaProjects\\iCode', branch: 'master', state: 'ready', locked: false },
    { id: 'wt_local_wsl', repoId: 'repo_icode', kind: 'managed', path: 'D:\\Development\\OrcaProjects\\iCode-wsl', branch: 'feat/wsl-host-picker', state: 'ready', locked: false },
  ],
  'hst_wsl:repo_icode': [
    { id: 'wt_wsl_fix', repoId: 'repo_icode', kind: 'managed', path: '/home/olive/dev/icode-workbench-checkout', branch: 'fix/checkout-race', state: 'ready', locked: false },
    { id: 'wt_wsl_dash', repoId: 'repo_icode', kind: 'managed', path: '/home/olive/dev/icode-workbench-dashboard', branch: 'feat/dashboard', state: 'ready', locked: false },
  ],
}

const SESSION_HOST: Record<string, string> = {
  ses_1: 'hst_local',
  ses_4: 'hst_local',
  ses_5: 'hst_local',
  ses_2: 'hst_wsl',
  ses_3: 'hst_wsl',
}

const SESSIONS: Record<string, DemoSession> = {
  ses_1: {
    id: 'ses_1', worktreeId: 'wt_local_wsl', title: 'Add WSL host picker', kind: 'chat', harness: 'codex',
    providerId: '', state: 'live', exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    exitedAt: null, attentionAcked: false, createdAt: iso(BASE_NOW - 3600_000), updatedAt: iso(BASE_NOW - 60_000),
    activity: activity({ state: 'working', since: BASE_NOW - 60_000, message: 'Running checks', toolName: 'shell' }),
  },
  ses_4: {
    id: 'ses_4', worktreeId: 'wt_local_master', title: 'Clean up release notes', kind: 'chat', harness: 'claude',
    providerId: '', state: 'live', exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    exitedAt: null, attentionAcked: false, createdAt: iso(BASE_NOW - 1800_000), updatedAt: iso(BASE_NOW - 360_000),
    activity: activity({ state: 'idle', unread: true, outcome: 'completed', since: BASE_NOW - 360_000 }),
  },
  ses_5: {
    id: 'ses_5', worktreeId: 'wt_local_master', title: 'Regenerate site sitemap', kind: 'chat', harness: 'claude',
    providerId: '', state: 'failed', exitCode: 1, exitRequested: false,
    error: { code: 'process_exit', message: 'The harness exited before finishing.' }, resumeAvailable: true,
    exitedAt: iso(BASE_NOW - 720_000), attentionAcked: false, createdAt: iso(BASE_NOW - 900_000),
    updatedAt: iso(BASE_NOW - 720_000),
    activity: activity({ state: 'idle', since: BASE_NOW - 720_000 }),
  },
  ses_2: {
    id: 'ses_2', worktreeId: 'wt_wsl_fix', title: 'Fix checkout race', kind: 'chat', harness: 'claude',
    providerId: '', state: 'live', exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    exitedAt: null, attentionAcked: false, createdAt: iso(BASE_NOW - 1200_000), updatedAt: iso(BASE_NOW - 120_000),
    activity: activity({ state: 'waiting', attentionKind: 'permission', unread: true, since: BASE_NOW - 120_000 }),
  },
  ses_3: {
    id: 'ses_3', worktreeId: 'wt_wsl_dash', title: 'Review dashboard refactor', kind: 'chat', harness: 'claude',
    providerId: '', state: 'live', exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    exitedAt: null, attentionAcked: false, createdAt: iso(BASE_NOW - 1500_000), updatedAt: iso(BASE_NOW - 240_000),
    activity: activity({ state: 'waiting', attentionKind: 'question', unread: true, since: BASE_NOW - 240_000 }),
  },
}

interface DemoItem {
  ordinal: number
  turnId: string
  kind: string
  payload: unknown
  createdAt: string
  updatedAt: string
}

interface DemoTurn {
  turnId: string
  state: 'pending' | 'streaming' | 'waiting_input' | 'completed' | 'failed' | 'cancelled'
  prompt: string
  attachments?: string[]
  attachmentRefs?: Array<{ attachmentId: string; name: string; mime: string; size: number }>
  startedAt: string
  endedAt?: string | null
  stopReason?: string
  errorCode?: string
  errorMessage?: string
}

interface DemoRequest {
  requestId: string
  turnId?: string
  kind: 'permission' | 'question'
  state: 'pending' | 'answered'
  payload: Record<string, unknown>
  response?: unknown
  createdAt: string
  resolvedAt?: string | null
}

interface DemoQueueItem {
  queueId: string
  position: number
  text: string
  attachments?: string[]
  createdAt: string
}

interface DemoAttachment {
  attachmentId: string
  name: string
  mime: string
  size: number
  createdAt: string
  dataBase64: string
}

interface DemoChat {
  turns: DemoTurn[]
  items: DemoItem[]
  requests: DemoRequest[]
  queue: DemoQueueItem[]
  queuePause: { reason: string; at: string } | null
  attachments: DemoAttachment[]
  streaming: Record<string, string>
  activeTurnId: string | null
  ordinal: number
  turnCounter: number
  queueCounter: number
  attachmentCounter: number
  timers: Array<ReturnType<typeof setTimeout>>
}

const DEMO_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

function initialChat(sessionId: string): DemoChat {
  const chat: DemoChat = {
    turns: [],
    items: [],
    requests: [],
    queue: [],
    queuePause: null,
    attachments: [],
    streaming: {},
    activeTurnId: null,
    ordinal: 0,
    turnCounter: 0,
    queueCounter: 0,
    attachmentCounter: 0,
    timers: [],
  }
  const pushItem = (turnId: string, kind: string, payload: unknown): void => {
    chat.ordinal += 1
    chat.items.push({
      ordinal: chat.ordinal,
      turnId,
      kind,
      payload,
      createdAt: iso(BASE_NOW - 300_000 + chat.ordinal * 1000),
      updatedAt: iso(BASE_NOW - 300_000 + chat.ordinal * 1000),
    })
  }
  if (sessionId === 'ses_2') {
    chat.turns.push({
      turnId: 'trn_seed_2',
      state: 'waiting_input',
      prompt: 'Fix the checkout race in the worktree picker.',
      startedAt: iso(BASE_NOW - 180_000),
      endedAt: null,
    })
    pushItem('trn_seed_2', 'reasoning.completed', {
      text: 'The picker races with the checkout watcher. I should inspect the worktree state before editing.',
      durationMs: 3800,
    })
    pushItem('trn_seed_2', 'tool.completed', {
      toolCallId: 'call_read_1', name: 'Read', title: 'Read src/worktree-picker.ts', status: 'completed',
      output: 'export function pickWorktree(id: string) { ... }',
    })
    pushItem('trn_seed_2', 'message.completed', {
      messageId: 'msg_seed_2',
      text: 'I found the race: the picker resolves before the checkout operation records its worktree. Can I run the checkout tests before applying the fix?',
    })
    chat.requests.push({
      requestId: 'req_perm_1',
      turnId: 'trn_seed_2',
      kind: 'permission',
      state: 'pending',
      payload: {
        title: 'Allow running the checkout tests?',
        description: 'The agent wants to run the checkout suite before editing the redirect.',
        command: 'pnpm test --filter checkout',
      },
      createdAt: iso(BASE_NOW - 120_000),
      resolvedAt: null,
    })
    chat.turns[0]!.state = 'waiting_input'
    chat.activeTurnId = 'trn_seed_2'
  } else if (sessionId === 'ses_3') {
    chat.turns.push({
      turnId: 'trn_seed_3',
      state: 'waiting_input',
      prompt: 'Review the dashboard refactor and summarize the risky changes.',
      startedAt: iso(BASE_NOW - 400_000),
      endedAt: null,
    })
    pushItem('trn_seed_3', 'tool.completed', {
      toolCallId: 'call_read_2', name: 'Read', title: 'Read dashboard/src/panel.tsx', status: 'completed',
      output: 'export function Panel() { ... }',
    })
    pushItem('trn_seed_3', 'message.completed', {
      messageId: 'msg_seed_3',
      text: 'The refactor moves the selection state into the panel and drops the old prop wiring. I can summarize the risks once I know what to compare against.',
    })
    chat.requests.push({
      requestId: 'req_q_1',
      turnId: 'trn_seed_3',
      kind: 'question',
      state: 'pending',
      payload: {
        question: 'Which branch should I compare the dashboard against?',
        description: 'The diff is large, so a comparison branch keeps the summary focused.',
        options: [
          { label: 'master', description: 'Compare with the main line', recommended: true },
          { label: 'release/0.79', description: 'Compare with the last release' },
        ],
      },
      createdAt: iso(BASE_NOW - 240_000),
      resolvedAt: null,
    })
    chat.activeTurnId = 'trn_seed_3'
  } else if (sessionId === 'ses_4') {
    chat.turns.push({
      turnId: 'trn_seed_4',
      state: 'completed',
      prompt: 'Clean up the release notes for 0.106.2.',
      startedAt: iso(BASE_NOW - 480_000),
      endedAt: iso(BASE_NOW - 360_000),
      stopReason: 'end_turn',
    })
    pushItem('trn_seed_4', 'reasoning.completed', {
      text: 'The notes duplicate the WSL entry and miss the mobile groundwork link.',
      durationMs: 2600,
    })
    pushItem('trn_seed_4', 'tool.completed', {
      toolCallId: 'call_edit_1', name: 'Edit', title: 'Edit CHANGELOG.md', status: 'completed',
      output: 'Updated 2 entries',
    })
    pushItem('trn_seed_4', 'file.changed', {
      path: 'CHANGELOG.md', diff: '--- a/CHANGELOG.md\n+++ b/CHANGELOG.md', additions: 12, deletions: 4,
    })
    pushItem('trn_seed_4', 'message.completed', {
      messageId: 'msg_seed_4',
      text: 'Release notes are ready for review. I removed the duplicate WSL entry and linked the mobile groundwork.',
    })
  } else if (sessionId === 'ses_5') {
    chat.turns.push({
      turnId: 'trn_seed_5',
      state: 'failed',
      prompt: 'Regenerate the site sitemap and submit it.',
      startedAt: iso(BASE_NOW - 840_000),
      endedAt: iso(BASE_NOW - 720_000),
      errorCode: 'turn_failed',
      errorMessage: 'The harness exited before finishing.',
    })
    pushItem('trn_seed_5', 'message.completed', {
      messageId: 'msg_seed_5',
      text: 'I started regenerating the sitemap.',
    })
  } else {
    chat.turns.push({
      turnId: 'trn_seed_1',
      state: 'completed',
      prompt: 'Add a WSL host picker to the mobile hosts tab.',
      startedAt: iso(BASE_NOW - 300_000),
      endedAt: iso(BASE_NOW - 200_000),
      stopReason: 'end_turn',
    })
    pushItem('trn_seed_1', 'reasoning.completed', {
      text: 'Wire the picker to the existing host list and keep the flat row style.',
      durationMs: 4200,
    })
    pushItem('trn_seed_1', 'tool.completed', {
      toolCallId: 'call_edit_2', name: 'Edit', title: 'Edit app/(tabs)/hosts.tsx', status: 'completed',
      output: 'Added the picker action',
    })
    pushItem('trn_seed_1', 'message.completed', {
      messageId: 'msg_seed_1',
      text: 'The WSL host picker is in place and verified against the demo hosts.',
    })
  }
  return chat
}

const chats = new Map<string, DemoChat>()
for (const sessionId of Object.keys(SESSIONS)) chats.set(sessionId, initialChat(sessionId))

function chatOf(sessionId: string): DemoChat {
  let chat = chats.get(sessionId)
  if (chat === undefined) {
    chat = initialChat(sessionId)
    chats.set(sessionId, chat)
  }
  return chat
}

function sessionOf(sessionId: string): DemoSession | undefined {
  return SESSIONS[sessionId]
}

function hostIdOf(sessionId: string): string | undefined {
  return SESSION_HOST[sessionId]
}

const socketListeners = new Map<string, Set<SocketHandlers>>()

interface DemoHostEvent {
  kind: string
  session?: DemoSession | null
  removedId?: string | null
  chat?: ChatEvent[]
}

function emitHostEvent(hostId: string, event: DemoHostEvent): void {
  const listeners = socketListeners.get(hostId)
  if (listeners === undefined || listeners.size === 0) return
  const frame = JSON.stringify({
    type: 'event',
    streamId: 'demo_stream',
    event: 'host.event',
    payload: {
      kind: event.kind,
      repo: null,
      worktree: null,
      session: event.session ?? null,
      chat: event.chat ?? [],
      removedId: event.removedId ?? null,
      dropped: 0,
    },
  })
  for (const handlers of [...listeners]) {
    setTimeout(() => handlers.onMessage?.(frame), 0)
  }
}

function emitSession(session: DemoSession, kind: 'session.changed' | 'session.activity' = 'session.activity'): void {
  const hostId = SESSION_HOST[session.id]
  if (hostId === undefined) return
  emitHostEvent(hostId, { kind, session: cloneSession(session) })
}

function cloneSession(session: DemoSession): DemoSession {
  return { ...session, activity: { ...session.activity, subagents: [] } }
}

function emitChat(sessionId: string, events: ChatEvent[]): void {
  const hostId = hostIdOf(sessionId)
  if (hostId === undefined || events.length === 0) return
  emitHostEvent(hostId, { kind: 'chat.event', chat: events })
}

function touchSession(session: DemoSession): void {
  session.updatedAt = iso(Date.now())
}

export function openDemoSocket(url: string, handlers: SocketHandlers): () => void {
  const parsed = new URL(url)
  const terminalMatch = /^\/m\/v1\/hosts\/([^/]+)\/sessions\/([^/]+)\/terminal$/u.exec(parsed.pathname)
  if (terminalMatch !== null) {
    return openDemoTerminalSocket(decodeURIComponent(terminalMatch[2] ?? ''), handlers)
  }
  const match = /^\/m\/v1\/hosts\/([^/]+)\/events$/u.exec(parsed.pathname)
  if (match === null) {
    setTimeout(() => handlers.onError?.('Unknown demo host'), 0)
    return () => undefined
  }
  const hostId = decodeURIComponent(match[1] ?? '')
  let listeners = socketListeners.get(hostId)
  if (listeners === undefined) {
    listeners = new Set()
    socketListeners.set(hostId, listeners)
  }
  listeners.add(handlers)
  setTimeout(() => {
    handlers.onOpen?.()
    handlers.onMessage?.(JSON.stringify({ type: 'ready', streamId: 'demo_stream' }))
  }, 0)
  return () => {
    const current = socketListeners.get(hostId)
    if (current === undefined) return
    current.delete(handlers)
    if (current.size === 0) socketListeners.delete(hostId)
  }
}

function openDemoTerminalSocket(sessionId: string, handlers: SocketHandlers): () => void {
  let closed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const sendFrame = (frame: unknown): void => {
    if (!closed) handlers.onMessage?.(JSON.stringify(frame))
  }
  const sendOutput = (text: string): void => {
    sendFrame({ type: 'data', dataB64: encodeUtf8Base64(text) })
  }
  const close = (): void => {
    if (closed) return
    closed = true
    if (timer !== null) clearTimeout(timer)
    handlers.onClose?.()
  }
  const control = {
    send: (data: string): void => {
      if (closed) return
      let frame: { type?: string; dataB64?: string }
      try {
        frame = JSON.parse(data) as { type?: string; dataB64?: string }
      } catch {
        return
      }
      if (frame.type === 'lease') {
        sendFrame({ type: 'lease', acquired: true })
        return
      }
      if (frame.type === 'input' && typeof frame.dataB64 === 'string') {
        const text = decodeUtf8Base64(frame.dataB64)
        for (const char of text) {
          if (char === '\r') {
            sendOutput('\r\n')
          } else if (char === '\u0003') {
            sendOutput('^C\r\n~ icode-workbench (fix/checkout-race) $ ')
          } else if (char === '\u007f') {
            sendOutput('\b \b')
          } else if (char !== '\n') {
            sendOutput(char)
          }
        }
        return
      }
      if (frame.type === 'resize') return
    },
    close,
  }
  timer = setTimeout(() => {
    timer = null
    if (closed) return
    handlers.onOpen?.()
    handlers.onReady?.(control)
    sendFrame({
      type: 'attached',
      streamId: 'demo_terminal',
      sessionId,
      incarnationId: 'demo',
      state: 'live',
      truncated: false,
      droppedBytes: 0,
      cols: 80,
      rows: 24,
    })
    sendFrame({ type: 'snapshot', dataB64: encodeUtf8Base64(DEMO_TERMINAL_SNAPSHOT) })
    sendFrame({ type: 'snapshotDone' })
  }, 0)
  return close
}

const DEMO_TERMINAL_SNAPSHOT = [
  '~/checkout $ pnpm test --filter checkout',
  '',
  ' PASS  idempotency.test.ts (3 tests)',
  ' PASS  controller.test.ts (5 tests)',
  ' PASS  redirect.test.ts (3 tests)',
  '',
  ' Tests  11 passed (11)',
  ' Time   3.42s',
  '',
  '~/checkout $ ',
].join('\r\n')

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function decodeUtf8Base64(value: string): string {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return new TextDecoder().decode(bytes)
}

const DEMO_SOURCE_FILES: Record<string, string> = {
  'README.md': [
    '# iCode Workbench',
    '',
    'A local-first workbench for parallel coding agents.',
    '',
    '## Development',
    '',
    '```sh',
    'pnpm install',
    'pnpm test',
    '```',
    '',
  ].join('\n'),
  'package.json': [
    '{',
    '  "name": "icode-workbench",',
    '  "private": true,',
    '  "scripts": {',
    '    "test": "vitest run",',
    '    "lint": "eslint . --max-warnings 0"',
    '  }',
    '}',
    '',
  ].join('\n'),
  'src/checkout/controller.ts': [
    "import { store } from './idempotency'",
    '',
    "export async function checkout(request: Request) {",
    "  const key = request.headers.get('Idempotency-Key')",
    '  if (!key) return next()',
    '  const entry = await store.load(key)',
    '  if (entry) return redirect(entry.url)',
    '  const created = await createCheckout(request)',
    '  await store.save(key, created)',
    '  return redirect(created.url)',
    '}',
    '',
  ].join('\n'),
  'src/checkout/controller.test.ts': [
    "import { describe, expect, it } from 'vitest'",
    "import { checkout } from './controller'",
    '',
    "describe('checkout', () => {",
    "  it('saves the idempotency key before redirecting', async () => {",
    '    const response = await checkout(request)',
    "    expect(response.status).toBe(302)",
    '  })',
    '})',
    '',
  ].join('\n'),
  'src/checkout/idempotency.ts': [
    "const entries = new Map<string, Checkout>()",
    '',
    'export const store = {',
    '  load: async (key: string) => entries.get(key),',
    '  save: async (key: string, value: Checkout) => {',
    '    entries.set(key, value)',
    '  },',
    '}',
    '',
  ].join('\n'),
}

const DEMO_FILE_PATHS = Object.keys(DEMO_SOURCE_FILES)

function demoDirectories(): string[] {
  const dirs = new Set<string>()
  for (const path of DEMO_FILE_PATHS) {
    const parts = path.split('/')
    for (let index = 1; index < parts.length; index += 1) {
      dirs.add(parts.slice(0, index).join('/'))
    }
  }
  return [...dirs]
}

function demoBranchForWorktree(worktreeId: string): string {
  for (const list of Object.values(WORKTREES)) {
    for (const item of list as Array<{ id?: string; branch?: string }>) {
      if (item.id === worktreeId && typeof item.branch === 'string') return item.branch
    }
  }
  return 'fix/checkout-race'
}

function demoGitPatch(path: string): string {
  if (path === 'src/checkout/controller.ts') {
    return [
      'diff --git a/src/checkout/controller.ts b/src/checkout/controller.ts',
      'index 6f1c2a1..a41d9c2 100644',
      '--- a/src/checkout/controller.ts',
      '+++ b/src/checkout/controller.ts',
      '@@ -42,7 +42,12 @@ export async function checkout(request: Request) {',
      "   const key = request.headers.get('Idempotency-Key')",
      "   if (!key) return next()",
      '+  if (!key) return badRequest(\'missing key\')',
      '+  await store.save(key, entry)',
      '   const created = await createCheckout(request)',
      '   return redirect(created.url)',
      ' }',
      ' ',
    ].join('\n')
  }
  if (path === 'src/checkout/idempotency.ts') {
    return [
      'diff --git a/src/checkout/idempotency.ts b/src/checkout/idempotency.ts',
      'index 3b2f1c0..91d28e4 100644',
      '--- a/src/checkout/idempotency.ts',
      '+++ b/src/checkout/idempotency.ts',
      '@@ -1,6 +1,5 @@',
      ' const entries = new Map<string, Checkout>()',
      ' ',
      ' export const store = {',
      '-  save: async (key: string, value: Checkout) => {',
      '-    entries.set(key, value)',
      '-  },',
      '+  save: async (key: string, value: Checkout) => entries.set(key, value),',
      ' }',
      ' ',
    ].join('\n')
  }
  return ''
}

function demoStatusEntry(entry: Record<string, unknown>): Record<string, unknown> {
  return { ...entry }
}

function handleDemoWorkbenchRequest(
  url: URL,
  method: string,
  input: HttpRequest,
): HttpResponse | null {
  const worktreeMatch = /^\/m\/v1\/hosts\/([^/]+)\/worktrees\/([^/]+)\/(.*)$/u.exec(url.pathname)
  if (worktreeMatch === null) return null
  const worktreeId = decodeURIComponent(worktreeMatch[2] ?? '')
  const suffix = worktreeMatch[3] ?? ''
  if (suffix === 'files' && method === 'GET') {
    const dir = (url.searchParams.get('path') ?? '').replace(/^\/+|\/+$/gu, '')
    const entries: Array<Record<string, unknown>> = []
    for (const name of demoDirectories()) {
      if (dir === '') {
        if (!name.includes('/')) entries.push({ name, path: name, kind: 'directory' })
      } else if (name.startsWith(`${dir}/`)) {
        const rest = name.slice(dir.length + 1)
        if (!rest.includes('/')) entries.push({ name: rest, path: name, kind: 'directory' })
      }
    }
    for (const path of DEMO_FILE_PATHS) {
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      if (parent === dir) {
        const name = path.slice(path.lastIndexOf('/') + 1)
        entries.push({ name, path, kind: 'file', size: DEMO_SOURCE_FILES[path]?.length ?? 0 })
      }
    }
    return json({ path: dir, entries, truncated: false, total: entries.length, revision: 'demo' })
  }
  if (suffix === 'file-index' && method === 'GET') {
    const query = (url.searchParams.get('q') ?? '').toLowerCase()
    const paths = [...demoDirectories(), ...DEMO_FILE_PATHS].filter((path) => path.toLowerCase().includes(query))
    return json({ paths, truncated: false, revision: 'demo' })
  }
  if (suffix === 'file' && method === 'GET') {
    const path = url.searchParams.get('path') ?? ''
    if (path === 'assets/logo.png') {
      return json({ path, binary: true, size: 68, tooLarge: false, missingTrailingNewline: false })
    }
    const content = DEMO_SOURCE_FILES[path]
    if (content === undefined) {
      return json({ error: { code: 'not_found', message: 'File not found' } }, 404)
    }
    return json({
      path,
      data: content,
      size: content.length,
      binary: false,
      tooLarge: false,
      missingTrailingNewline: content.endsWith('\n'),
    })
  }
  if (suffix === 'file/preview' && method === 'GET') {
    const path = url.searchParams.get('path') ?? ''
    if (path === 'assets/logo.png' || /\.(png|jpe?g|gif|webp)$/iu.test(path)) {
      return {
        status: 200,
        headers: { 'content-type': 'image/png' },
        body: '',
        bodyBase64: DEMO_PNG_BASE64,
      }
    }
    return json({ error: { code: 'unsupported_media', message: 'Unsupported preview' } }, 415)
  }
  if (suffix === 'file/media' && method === 'GET') {
    return json({ error: { code: 'unsupported_media', message: 'No media in the demo' } }, 415)
  }
  if (suffix === 'files/search' && method === 'POST') {
    return json({ matches: [], truncated: false, scannedFiles: DEMO_FILE_PATHS.length })
  }
  if (suffix === 'git/status' && method === 'POST') {
    const branch = demoBranchForWorktree(worktreeId)
    return json({
      branch,
      headOid: 'a41d9c2f6e1b3d5c7a90b2e4f6a8c0d2e4f6a8c0',
      upstream: `origin/${branch}`,
      ahead: 1,
      behind: 0,
      staged: [],
      unstaged: [
        demoStatusEntry({ path: 'src/checkout/controller.ts', code: 'M', area: 'unstaged', status: 'modified', additions: 18, deletions: 6 }),
        demoStatusEntry({ path: 'src/checkout/idempotency.ts', code: 'M', area: 'unstaged', status: 'modified', additions: 1, deletions: 6 }),
      ],
      untracked: [
        demoStatusEntry({ path: 'src/checkout/controller.test.ts', code: '??', area: 'untracked', status: 'untracked', additions: 27, deletions: 0 }),
      ],
      conflicted: [],
      clean: false,
      statusLength: 3,
      revision: 'demo',
    })
  }
  if (suffix === 'git/diff' && method === 'POST') {
    let body: { path?: string; scope?: string } = {}
    try {
      body = JSON.parse(input.body ?? '{}') as { path?: string; scope?: string }
    } catch {
      body = {}
    }
    const path = body.path ?? ''
    if (path === 'src/checkout/controller.test.ts' && body.scope === 'untracked') {
      return json({ patch: '', truncated: false, additions: 27, deletions: 0 })
    }
    const patch = demoGitPatch(path)
    return json({
      patch,
      truncated: false,
      additions: path === 'src/checkout/controller.ts' ? 18 : patch === '' ? 0 : 1,
      deletions: path === 'src/checkout/controller.ts' ? 6 : patch === '' ? 0 : 6,
    })
  }
  if (suffix === 'git/log' && method === 'POST') {
    const branch = demoBranchForWorktree(worktreeId)
    return json({
      branch,
      headOid: 'a41d9c2f6e1b3d5c7a90b2e4f6a8c0d2e4f6a8c0',
      ahead: 1,
      behind: 0,
      commits: [
        {
          oid: 'a41d9c2f6e1b3d5c7a90b2e4f6a8c0d2e4f6a8c0',
          shortOid: 'a41d9c2',
          author: 'Oliver',
          authoredAt: BASE_NOW - 600_000,
          subject: 'fix(checkout): save idempotency key before redirect',
        },
      ],
      hasMore: false,
      nextSkip: 1,
    })
  }
  if (suffix === 'git/fileAtRevision' && method === 'POST') {
    let body: { path?: string; rev?: string } = {}
    try {
      body = JSON.parse(input.body ?? '{}') as { path?: string; rev?: string }
    } catch {
      body = {}
    }
    const path = body.path ?? ''
    const text = DEMO_SOURCE_FILES[path]
    if (text === undefined) return json({ rev: body.rev ?? 'HEAD', oid: 'demo', binary: true, tooLarge: false })
    return json({ rev: body.rev ?? 'HEAD', oid: 'demo', text, binary: false, tooLarge: false })
  }
  if (suffix === 'git/blame' && method === 'POST') {
    return json({ lines: [], truncated: false })
  }
  return null
}

function clearTimers(chat: DemoChat): void {
  for (const timer of chat.timers) clearTimeout(timer)
  chat.timers = []
}

function emitQueue(chat: DemoChat, sessionId: string): void {
  emitChat(sessionId, [{
    sessionId,
    ordinal: 0,
    type: 'queue.updated',
    data: { queue: chat.queue, pause: chat.queuePause },
  }])
}

function nextItem(chat: DemoChat, sessionId: string, turnId: string, kind: string, payload: unknown): void {
  chat.ordinal += 1
  const now = iso(Date.now())
  chat.items.push({ ordinal: chat.ordinal, turnId, kind, payload, createdAt: now, updatedAt: now })
  emitChat(sessionId, [{
    sessionId,
    turnId,
    ordinal: chat.ordinal,
    type: kind,
    data: payload,
  }])
}

function demoReply(prompt: string): string {
  const clipped = prompt.trim().slice(0, 60)
  return `Working on “${clipped}”.\n\nI scoped the change to the current worktree and left the rest of the tree untouched.\n\n\`\`\`ts\nexport function pickWorktree(id: string) {\n  return worktrees.find((entry) => entry.id === id)\n}\n\`\`\`\n\nRun the checks once more before merging.`
}

function startTurn(
  sessionId: string,
  chat: DemoChat,
  session: DemoSession,
  prompt: string,
  attachmentIds: string[],
): DemoTurn {
  chat.turnCounter += 1
  const turnId = `trn_demo_${chat.turnCounter}`
  const refs = chat.attachments
    .filter((attachment) => attachmentIds.includes(attachment.attachmentId))
    .map((attachment) => ({
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
    }))
  if (attachmentIds.length > 0) {
    chat.attachments = chat.attachments.filter((attachment) => !attachmentIds.includes(attachment.attachmentId))
  }
  const turn: DemoTurn = {
    turnId,
    state: 'streaming',
    prompt,
    ...(refs.length === 0 ? {} : { attachmentRefs: refs }),
    startedAt: iso(Date.now()),
    endedAt: null,
  }
  chat.turns.push(turn)
  chat.activeTurnId = turnId
  session.activity = activity({
    state: 'working',
    since: Date.now(),
    prompt,
    message: 'Working',
  })
  touchSession(session)
  emitSession(session)
  emitChat(sessionId, [{ sessionId, turnId, ordinal: 0, type: 'turn.started' }])

  const toolCallId = `call_demo_${chat.turnCounter}`
  chat.timers.push(setTimeout(() => {
    if (chat.activeTurnId !== turnId) return
    nextItem(chat, sessionId, turnId, 'tool.started', {
      toolCallId, name: 'Read', title: 'Inspect the worktree state', status: 'running',
    })
  }, 250))
  chat.timers.push(setTimeout(() => {
    if (chat.activeTurnId !== turnId) return
    nextItem(chat, sessionId, turnId, 'tool.completed', {
      toolCallId, name: 'Read', title: 'Inspect the worktree state', status: 'completed',
      result: '2 worktrees checked',
    })
  }, 650))

  const reply = demoReply(prompt)
  const chunks: string[] = []
  let rest = reply
  while (rest.length > 0) {
    const size = 18 + (chunks.length % 3) * 6
    chunks.push(rest.slice(0, size))
    rest = rest.slice(size)
  }
  let elapsed = 900
  for (const chunk of chunks) {
    chat.timers.push(setTimeout(() => {
      if (chat.activeTurnId !== turnId) return
      chat.streaming[turnId] = (chat.streaming[turnId] ?? '') + chunk
      emitChat(sessionId, [{
        sessionId,
        turnId,
        ordinal: 0,
        type: 'message.delta',
        data: { text: chunk },
      }])
    }, elapsed))
    elapsed += 85
  }
  chat.timers.push(setTimeout(() => {
    if (chat.activeTurnId !== turnId) return
    delete chat.streaming[turnId]
    turn.state = 'completed'
    turn.endedAt = iso(Date.now())
    turn.stopReason = 'end_turn'
    chat.activeTurnId = null
    nextItem(chat, sessionId, turnId, 'message.completed', {
      messageId: `msg_demo_${chat.turnCounter}`,
      text: reply,
    })
    emitChat(sessionId, [{ sessionId, turnId, ordinal: 0, type: 'turn.completed', data: { stopReason: 'end_turn' } }])
    session.activity = activity({ state: 'idle', unread: true, outcome: 'completed', since: Date.now() })
    touchSession(session)
    emitSession(session)
    maybeStartQueued(sessionId, chat, session)
  }, elapsed + 60))
  return turn
}

function maybeStartQueued(sessionId: string, chat: DemoChat, session: DemoSession): void {
  if (chat.activeTurnId !== null || chat.queuePause !== null || chat.queue.length === 0) return
  if (chat.requests.some((request) => request.state === 'pending')) return
  const next = chat.queue.shift()
  if (next === undefined) return
  chat.queue = chat.queue.map((item, index) => ({ ...item, position: index + 1 }))
  emitQueue(chat, sessionId)
  startTurn(sessionId, chat, session, next.text, next.attachments ?? [])
}

function completeWaitingTurn(session: DemoSession, chat: DemoChat, turnId: string | undefined, outcome: 'completed' | 'cancelled'): void {
  if (turnId !== undefined) {
    const turn = chat.turns.find((entry) => entry.turnId === turnId)
    if (turn !== undefined && turn.state === 'waiting_input') {
      turn.state = outcome
      turn.endedAt = iso(Date.now())
      if (outcome === 'completed') turn.stopReason = 'end_turn'
      emitChat(session.id, [{
        sessionId: session.id,
        turnId,
        ordinal: 0,
        type: outcome === 'completed' ? 'turn.completed' : 'turn.cancelled',
        data: outcome === 'completed' ? { stopReason: 'end_turn' } : {},
      }])
    }
  }
  if (chat.activeTurnId === turnId || chat.activeTurnId === null) {
    chat.activeTurnId = null
  }
  session.activity = activity({ state: 'idle', since: Date.now() })
  touchSession(session)
  emitSession(session)
  maybeStartQueued(session.id, chat, session)
}

function historyResponse(chat: DemoChat): Record<string, unknown> {
  const streamingTurn = chat.activeTurnId !== null ? chat.streaming[chat.activeTurnId] : undefined
  const sortedItems = chat.items.slice().sort((a, b) => a.ordinal - b.ordinal)
  return {
    turns: chat.turns.slice(),
    items: sortedItems,
    requests: chat.requests.slice(),
    streaming: streamingTurn !== undefined && streamingTurn !== ''
      ? { turnId: chat.activeTurnId, text: streamingTurn }
      : null,
    hasMore: false,
    supportsTaskStop: true,
  }
}

function queueItemPayload(chat: DemoChat): { queue: DemoQueueItem[]; pause: { reason: string; at: string } | null } {
  return { queue: chat.queue.slice(), pause: chat.queuePause }
}

function publicAttachment(attachment: DemoAttachment): Record<string, unknown> {
  return {
    attachmentId: attachment.attachmentId,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    createdAt: attachment.createdAt,
  }
}

function parseBody(input: HttpRequest): Record<string, any> {
  if (input.body === undefined || input.body === '') return {}
  try {
    const parsed: unknown = JSON.parse(input.body)
    return parsed !== null && typeof parsed === 'object' ? parsed as Record<string, any> : {}
  } catch {
    return {}
  }
}

function handleChatRequest(
  sessionId: string,
  method: string,
  path: string,
  suffix: string,
  url: URL,
  input: HttpRequest,
): HttpResponse | null {
  const session = sessionOf(sessionId)
  if (session === undefined) return json({ error: { code: 'not_found', message: 'Session not found' } }, 404)
  const chat = chatOf(sessionId)
  const body = parseBody(input)

  if (suffix === 'chat/history' && method === 'GET') return json(historyResponse(chat))
  if (suffix === 'commands' && method === 'GET') {
    return json({
      commands: [
        { name: 'review', description: 'Review the current diff for bugs', kind: 'command', argumentHint: '[path]' },
        { name: 'compact', description: 'Compact the conversation context', kind: 'command' },
        { name: 'model', description: 'Switch the model for this session', kind: 'command', argumentHint: '<name>' },
        { name: 'clear', description: 'Clear the conversation history', kind: 'command' },
      ],
    })
  }
  if (/^chat\/subagents\/[^/]+\/history$/u.test(suffix) && method === 'GET') {
    return json({ items: [], hasMore: false })
  }
  if (suffix === 'read' && method === 'POST') {
    const cleared = session.activity.unread
    session.activity = { ...session.activity, unread: false }
    touchSession(session)
    emitSession(session)
    return json({ cleared })
  }
  if (suffix === 'acknowledge' && method === 'POST') {
    session.attentionAcked = true
    touchSession(session)
    emitSession(session, 'session.changed')
    return json({ session: cloneSession(session) })
  }
  if (suffix === 'prompt' && method === 'POST') {
    const text = String(body.text ?? '')
    const attachmentIds: string[] = Array.isArray(body.attachments) ? body.attachments.map(String) : []
    if (text.trim() === '' && attachmentIds.length === 0) {
      return json({ error: { code: 'invalid_request', message: 'Message is empty' } }, 400)
    }
    const hasPending = chat.requests.some((request) => request.state === 'pending')
    if (chat.activeTurnId !== null || hasPending) {
      chat.queueCounter += 1
      const queueId = `que_demo_${chat.queueCounter}`
      chat.queue.push({
        queueId,
        position: chat.queue.length + 1,
        text,
        ...(attachmentIds.length === 0 ? {} : { attachments: attachmentIds }),
        createdAt: iso(Date.now()),
      })
      emitQueue(chat, sessionId)
      return json({ queueId, queued: true })
    }
    const turn = startTurn(sessionId, chat, session, text, attachmentIds)
    return json({ turnId: turn.turnId })
  }
  if (suffix === 'queue' && method === 'GET') return json(queueItemPayload(chat))
  if (suffix === 'queue' && method === 'POST') {
    chat.queueCounter += 1
    const queueId = `que_demo_${chat.queueCounter}`
    const attachmentIds: string[] = Array.isArray(body.attachments) ? body.attachments.map(String) : []
    chat.queue.push({
      queueId,
      position: chat.queue.length + 1,
      text: String(body.text ?? ''),
      ...(attachmentIds.length === 0 ? {} : { attachments: attachmentIds }),
      createdAt: iso(Date.now()),
    })
    emitQueue(chat, sessionId)
    return json({ queueId })
  }
  if (suffix === 'queue/resume' && method === 'POST') {
    chat.queuePause = null
    emitQueue(chat, sessionId)
    const before = chat.activeTurnId
    maybeStartQueued(sessionId, chat, session)
    return json({ started: before === null && chat.activeTurnId !== null })
  }
  const queuedMatch = /^queue\/([^/]+)(?:\/(steer|send))?$/u.exec(suffix)
  if (queuedMatch !== null) {
    const queueId = decodeURIComponent(queuedMatch[1] ?? '')
    const action = queuedMatch[2]
    const index = chat.queue.findIndex((item) => item.queueId === queueId)
    if (index < 0) return json({ error: { code: 'not_found', message: 'Queued prompt not found' } }, 404)
    if (action === undefined && method === 'PATCH') {
      const item = chat.queue[index]!
      chat.queue[index] = { ...item, text: String(body.text ?? '') }
      emitQueue(chat, sessionId)
      return json({ ok: true })
    }
    if (action === undefined && method === 'DELETE') {
      chat.queue.splice(index, 1)
      chat.queue = chat.queue.map((item, position) => ({ ...item, position: position + 1 }))
      emitQueue(chat, sessionId)
      return json({ ok: true })
    }
    if (action === 'steer' && method === 'POST') {
      chat.queue.splice(index, 1)
      chat.queue = chat.queue.map((item, position) => ({ ...item, position: position + 1 }))
      emitQueue(chat, sessionId)
      return json({ ok: true })
    }
    if (action === 'send' && method === 'POST') {
      if (chat.activeTurnId !== null) {
        return json({ queueId })
      }
      const item = chat.queue[index]!
      chat.queue.splice(index, 1)
      chat.queue = chat.queue.map((entry, position) => ({ ...entry, position: position + 1 }))
      emitQueue(chat, sessionId)
      const turn = startTurn(sessionId, chat, session, item.text, item.attachments ?? [])
      return json({ turnId: turn.turnId })
    }
  }
  if (suffix === 'steer' && method === 'POST') return json({ ok: true })
  const cancelMatch = /^turns\/([^/]+)\/cancel$/u.exec(suffix)
  if (cancelMatch !== null && method === 'POST') {
    const turnId = decodeURIComponent(cancelMatch[1] ?? '')
    clearTimers(chat)
    delete chat.streaming[turnId]
    const turn = chat.turns.find((entry) => entry.turnId === turnId)
    if (turn !== undefined) {
      turn.state = 'cancelled'
      turn.endedAt = iso(Date.now())
      emitChat(sessionId, [{ sessionId, turnId, ordinal: 0, type: 'turn.cancelled', data: {} }])
    }
    chat.activeTurnId = null
    if (chat.queue.length > 0) {
      chat.queuePause = { reason: 'stopped', at: iso(Date.now()) }
      emitQueue(chat, sessionId)
    }
    session.activity = activity({ state: 'idle', unread: false, since: Date.now() })
    touchSession(session)
    emitSession(session)
    return json({ ok: true })
  }
  if (suffix === 'permissions' && method === 'POST') {
    const requestId = String(body.requestId ?? '')
    const decision = String(body.decision ?? 'allow')
    const request = chat.requests.find((entry) => entry.requestId === requestId && entry.state === 'pending')
    if (request === undefined) {
      return json({ error: { code: 'chat_request_resolved', message: 'This request was already resolved.' } }, 409)
    }
    request.state = 'answered'
    request.response = { requestId, decision }
    request.resolvedAt = iso(Date.now())
    emitChat(sessionId, [{ sessionId, turnId: request.turnId, ordinal: 0, type: 'permission.resolved', data: { requestId, decision } }])
    completeWaitingTurn(session, chat, request.turnId, 'completed')
    return json({ ok: true })
  }
  if (suffix === 'questions' && method === 'POST') {
    const requestId = String(body.requestId ?? '')
    const answers: string[] = Array.isArray(body.answers) ? body.answers.map(String) : []
    const request = chat.requests.find((entry) => entry.requestId === requestId && entry.state === 'pending')
    if (request === undefined) {
      return json({ error: { code: 'chat_request_resolved', message: 'This request was already resolved.' } }, 409)
    }
    request.state = 'answered'
    request.response = { requestId, answers }
    request.resolvedAt = iso(Date.now())
    emitChat(sessionId, [{ sessionId, turnId: request.turnId, ordinal: 0, type: 'question.resolved', data: { requestId, answers } }])
    completeWaitingTurn(session, chat, request.turnId, 'completed')
    return json({ ok: true })
  }
  if (suffix === 'attachments' && method === 'GET') {
    return json({ attachments: chat.attachments.map(publicAttachment) })
  }
  if (suffix === 'attachments' && method === 'POST') {
    chat.attachmentCounter += 1
    const name = url.searchParams.get('name') || 'attachment'
    const mime = input.headers?.['content-type'] ?? input.headers?.['Content-Type'] ?? 'application/octet-stream'
    const dataBase64 = input.bodyBase64 ?? ''
    const byteLength = Math.floor((dataBase64.length * 3) / 4)
    const attachment: DemoAttachment = {
      attachmentId: `att_demo_${chat.attachmentCounter}`,
      name,
      mime: mime.split(';')[0]?.trim() || 'application/octet-stream',
      size: byteLength,
      createdAt: iso(Date.now()),
      dataBase64,
    }
    chat.attachments.push(attachment)
    return json({ attachment: publicAttachment(attachment) })
  }
  const previewMatch = /^attachments\/([^/]+)\/preview$/u.exec(suffix)
  if (previewMatch !== null && method === 'GET') {
    const attachmentId = decodeURIComponent(previewMatch[1] ?? '')
    const attachment = chat.attachments.find((entry) => entry.attachmentId === attachmentId)
    if (attachment === undefined) {
      return json({ error: { code: 'not_found', message: 'Attachment not found' } }, 404)
    }
    return {
      status: 200,
      headers: { 'content-type': attachment.mime },
      body: '',
      bodyBase64: attachment.dataBase64 || DEMO_PNG_BASE64,
    }
  }
  const attachmentMatch = /^attachments\/([^/]+)$/u.exec(suffix)
  if (attachmentMatch !== null && method === 'DELETE') {
    const attachmentId = decodeURIComponent(attachmentMatch[1] ?? '')
    const index = chat.attachments.findIndex((entry) => entry.attachmentId === attachmentId)
    if (index >= 0) chat.attachments.splice(index, 1)
    return json({ ok: true })
  }

  return json({ error: { code: 'not_found', message: `${method} ${path} not found` } }, 404)
}

/**
 * In-browser preview backend for Expo Web. It never touches the network and
 * only serves the demo desktop; native builds use the pinned HTTPS transport.
 */
export function handleDemoRequest(input: HttpRequest): HttpResponse {
  const url = new URL(input.url)
  const path = url.pathname
  const method = input.method.toUpperCase()
  if (path === '/m/pair/claim') {
    return json({
      deviceId: 'dev_demo_preview',
      deviceToken: 'mdt_demo_preview',
      instanceId: DEMO_INSTANCE_ID,
      apiVersion: 2,
      name: DEMO_DESKTOP_NAME,
    })
  }
  if (path === '/m/v1/me') {
    return json({
      instanceId: DEMO_INSTANCE_ID,
      name: DEMO_DESKTOP_NAME,
      deviceId: 'dev_demo_preview',
      deviceName: 'Web preview',
      platform: 'web',
      appVersion: '0.106.2',
      apiVersion: 2,
    })
  }
  if (path === '/m/v1/ws-tickets' && method === 'POST') {
    return json({ ticket: 'demo_events_ticket', expiresAt: iso(Date.now() + 60_000) })
  }
  if (path === '/m/v1/hosts') return json({ hosts: HOSTS })

  const workbench = handleDemoWorkbenchRequest(url, method, input)
  if (workbench !== null) return workbench

  const reposMatch = /^\/m\/v1\/hosts\/([^/]+)\/repos$/u.exec(path)
  if (reposMatch !== null) {
    const hostId = decodeURIComponent(reposMatch[1] ?? '')
    return json({ repositories: REPOS[hostId] ?? [] })
  }
  const worktreesMatch = /^\/m\/v1\/hosts\/([^/]+)\/repos\/([^/]+)\/worktrees$/u.exec(path)
  if (worktreesMatch !== null) {
    const hostId = decodeURIComponent(worktreesMatch[1] ?? '')
    const repoId = decodeURIComponent(worktreesMatch[2] ?? '')
    return json({ worktrees: WORKTREES[`${hostId}:${repoId}`] ?? [], truncated: false })
  }
  const sessionsMatch = /^\/m\/v1\/hosts\/([^/]+)\/sessions$/u.exec(path)
  if (sessionsMatch !== null) {
    const hostId = decodeURIComponent(sessionsMatch[1] ?? '')
    const worktreeId = url.searchParams.get('worktreeId')
    let list = Object.values(SESSIONS).filter((session) => SESSION_HOST[session.id] === hostId)
    if (worktreeId !== null) list = list.filter((session) => session.worktreeId === worktreeId)
    return json({ sessions: list.map(cloneSession), truncated: false })
  }
  const sessionMatch = /^\/m\/v1\/hosts\/([^/]+)\/sessions\/([^/]+)(?:\/(.*))?$/u.exec(path)
  if (sessionMatch !== null) {
    const sessionId = decodeURIComponent(sessionMatch[2] ?? '')
    const suffix = sessionMatch[3] ?? ''
    if (suffix === '' && method === 'GET') {
      const session = sessionOf(sessionId)
      if (session === undefined) return json({ error: { code: 'not_found', message: 'Session not found' } }, 404)
      return json({ session: cloneSession(session) })
    }
    const response = handleChatRequest(sessionId, method, path, suffix, url, input)
    if (response !== null) return response
  }
  return json({ error: { code: 'not_found', message: `${method} ${path} not found` } }, 404)
}
