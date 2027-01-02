import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '@shared/client/types/session'

const chatApi = vi.hoisted(() => ({
  getChatHistory: vi.fn(),
  promptSession: vi.fn(),
  cancelChatTurn: vi.fn(),
  respondChatPermission: vi.fn(),
  respondChatQuestion: vi.fn(),
  listChatQueue: vi.fn(),
  queueChatPrompt: vi.fn(),
  updateQueuedChatPrompt: vi.fn(),
  deleteQueuedChatPrompt: vi.fn(),
  steerQueuedChatPrompt: vi.fn(),
  sendQueuedChatPrompt: vi.fn(),
  resumeChatQueue: vi.fn(),
  steerChat: vi.fn(),
  listChatAttachments: vi.fn(),
  listChatCommands: vi.fn(),
  uploadChatAttachment: vi.fn(),
  stageChatFile: vi.fn(),
  deleteChatAttachment: vi.fn(),
  getSubagentChatHistory: vi.fn(),
  stopBackgroundTask: vi.fn(),
  chatAttachmentPreviewPath: vi.fn(
    (hostId: string, sessionId: string, attachmentId: string) =>
      `/v1/hosts/${hostId}/sessions/${sessionId}/attachments/${attachmentId}/preview`,
  ),
}))
const objectUrls = vi.hoisted(() => ({
  create: vi.fn(() => 'blob:attachment-preview'),
  revoke: vi.fn(),
}))
const sessionApi = vi.hoisted(() => ({
  getSession: vi.fn(),
  updateSession: vi.fn(),
}))
const harnessApi = vi.hoisted(() => ({ listHarnesses: vi.fn() }))
const filesApi = vi.hoisted(() => ({
  getFileIndex: vi.fn(),
}))

vi.mock('@shared/client/api/chat', () => chatApi)
vi.mock('@shared/client/api/sessions', () => sessionApi)
vi.mock('@shared/client/api/harnesses', () => harnessApi)
vi.mock('@shared/client/api/files', () => filesApi)

import { disposeChatSessionStore } from '@shared/chat/registry'
import { dispatchChatEvents } from '@shared/chat/events'
import { invalidateFileIndex } from '@shared/files/quick-open'
import {
  recordQuickOpenHistory,
  resetQuickOpenHistoryCache,
} from '@shared/files/quick-open-history'
import { resetChatDisclosures } from './chat-disclosure-store'
import { resetChatPacedText } from './use-chat-paced-text'
import { VoiceProvider } from '@shared/voice/context'
import {
  createFakeBridge,
  createVoiceTestHarness,
  makeVoiceModelStatus,
  waitForCondition,
} from '@shared/voice/testing'
import { ChatSessionPane } from './ChatSessionPane'
import { injectComposerText } from './composer/composer-injection'

const session: Session = {
  id: 'ses_chat',
  worktreeId: 'wt_1',
  title: 'Fix the rule',
  kind: 'chat',
  harness: 'codex',
  providerId: '',
  permissionMode: 'ask',
  state: 'live',
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const labels = {
  loading: 'Loading',
  loadFailedTitle: 'Load failed',
  restartFresh: 'Restart',
  closeTab: 'Close',
  moreActions: 'More',
  retry: 'Retry',
  remove: 'Remove',
  stop: 'Stop',
  resume: 'Resume',
  hostOffline: 'Host offline',
}

let root: Root | null = null
let container: HTMLDivElement | null = null

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true, writable: true, value: objectUrls.create,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true, writable: true, value: objectUrls.revoke,
  })
  resetQuickOpenHistoryCache()
  resetChatDisclosures()
  resetChatPacedText()
  invalidateFileIndex('hst_1', 'wt_1')
  chatApi.getChatHistory.mockResolvedValue({
    turns: [{
      turnId: 'trn_1', state: 'completed', prompt: 'Fix the rule',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:03.000Z',
    }],
    items: [
      {
        ordinal: 1, turnId: 'trn_1', kind: 'tool.started',
        payload: { toolCallId: 't1', name: 'Bash', command: 'pnpm test', output: '29 passed' },
        createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
      },
      {
        ordinal: 2, turnId: 'trn_1', kind: 'message.completed',
        payload: { messageId: 'm1', text: 'All tests pass.' },
        createdAt: '2026-01-01T00:00:02.000Z', updatedAt: '2026-01-01T00:00:02.000Z',
      },
    ],
    requests: [{
      requestId: 'req_1', turnId: 'trn_1', kind: 'permission', state: 'pending',
      payload: { title: 'Run command?', command: 'pnpm test' },
      createdAt: '2026-01-01T00:00:01.000Z',
    }],
    hasMore: false,
  })
  chatApi.promptSession.mockResolvedValue({ turnId: 'trn_2' })
  chatApi.respondChatPermission.mockResolvedValue({ ok: true })
  chatApi.listChatQueue.mockResolvedValue({ queue: [] })
  chatApi.queueChatPrompt.mockResolvedValue({ queueId: 'que_1' })
  chatApi.updateQueuedChatPrompt.mockResolvedValue({ ok: true })
  chatApi.deleteQueuedChatPrompt.mockResolvedValue({ ok: true })
  chatApi.steerQueuedChatPrompt.mockResolvedValue({ ok: true })
  chatApi.sendQueuedChatPrompt.mockResolvedValue({ turnId: 'trn_queued' })
  chatApi.resumeChatQueue.mockResolvedValue({ started: true })
  chatApi.steerChat.mockResolvedValue({ ok: true })
  chatApi.listChatAttachments.mockResolvedValue({ attachments: [] })
  chatApi.listChatCommands.mockResolvedValue({ commands: [] })
  chatApi.deleteChatAttachment.mockResolvedValue({ ok: true })
  chatApi.stageChatFile.mockResolvedValue({ path: '.icode/drops/file', name: 'file', size: 4 })
  chatApi.getSubagentChatHistory.mockResolvedValue({ items: [], hasMore: false })
  chatApi.stopBackgroundTask.mockResolvedValue({ ok: true })
  sessionApi.getSession.mockResolvedValue({ session })
  sessionApi.updateSession.mockResolvedValue({ session })
  filesApi.getFileIndex.mockResolvedValue({
    paths: ['README.md', 'src/main.ts', 'src/claude.ts', 'docs/Release notes.md'],
    truncated: false,
    builtAt: Date.now(),
  })
  harnessApi.listHarnesses.mockResolvedValue({
    harnesses: [{
      id: 'codex', label: 'Codex', group: 'primary', status: 'available',
      capabilities: { hook: false, program: false, title: false, plugin: false, chat: true, chatPermissionModes: ['ask', 'auto', 'full-access'] },
    }],
  })
})

afterEach(async () => {
  disposeChatSessionStore('hst_1', 'ses_chat')
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.clearAllMocks()
  Reflect.deleteProperty(window, 'icodeShell')
})

function setText(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value)
  element.setSelectionRange(value.length, value.length)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

function click(element: Element | null | undefined): void {
  element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

function keydown(element: Element | null, init: KeyboardEventInit): void {
  element?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
}

function paste(element: Element | null, text: string, files: File[] = []): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    configurable: true,
    value: {
      files,
      items: [],
      getData: (type: string) => (type === 'text/plain' ? text : ''),
    },
  })
  element?.dispatchEvent(event)
}

function installFakeIntersectionObserver(): {
  trigger: () => void
  restore: () => void
} {
  const original = globalThis.IntersectionObserver
  const instances: Array<{
    callback: IntersectionObserverCallback
    observe: ReturnType<typeof vi.fn>
    disconnect: ReturnType<typeof vi.fn>
  }> = []
  class FakeIntersectionObserver {
    root: Element | Document | null = null
    rootMargin = ''
    thresholds: number[] = []
    callback: IntersectionObserverCallback
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
    takeRecords = () => []
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.callback = callback
      this.root = options?.root ?? null
      this.rootMargin = options?.rootMargin ?? ''
      instances.push(this)
    }
    trigger() {
      this.callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      )
    }
  }
  globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver
  return {
    trigger: () => { instances.at(-1)?.trigger() },
    restore: () => { globalThis.IntersectionObserver = original },
  }
}

async function mountPane(overrides: Record<string, unknown> = {}): Promise<{
  container: HTMLDivElement
  root: Root
}> {
  const element = document.createElement('div')
  document.body.appendChild(element)
  const paneRoot = createRoot(element)
  await act(async () => {
    paneRoot.render(createElement(ChatSessionPane, {
      hostId: 'hst_1',
      sessionId: 'ses_chat',
      title: 'Fix the rule',
      visible: true,
      isAdmin: false,
      labels,
      translate: (key: string) => key,
      onAction: () => undefined,
      ...overrides,
    }))
  })
  await flush()
  await flush()
  root = paneRoot
  container = element
  return { container: element, root: paneRoot }
}

function harnessCapabilities(capabilities: Record<string, unknown>): void {
  harnessApi.listHarnesses.mockResolvedValue({
    harnesses: [{
      id: 'codex', label: 'Codex', group: 'primary', status: 'available',
      capabilities: {
        hook: false, program: false, title: false, plugin: false, chat: true,
        chatPermissionModes: ['ask', 'auto', 'full-access'],
        ...capabilities,
      },
    }],
  })
}

describe('ChatSessionPane', () => {
  it('keeps the permission picker in the composer', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    expect(container?.querySelector('.chat-header')).toBeNull()
    const trigger = container?.querySelector<HTMLButtonElement>(
      'button[aria-label^="Permission mode:"]',
    )
    expect(trigger).not.toBeNull()
    expect(trigger?.textContent).toContain('Ask every time')
    expect(trigger?.closest('.chat-composer-card')).not.toBeNull()
    sessionApi.updateSession.mockResolvedValue({
      session: { ...session, permissionMode: 'auto' },
    })
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flush()
    const auto = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((item) => item.textContent?.includes('Auto'))
    expect(auto).toBeDefined()
    await act(async () => {
      auto?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()
    expect(sessionApi.updateSession).toHaveBeenCalledWith('hst_1', 'ses_chat', { permissionMode: 'auto' })
    expect(trigger?.textContent).toContain('Auto')
  })

  it('reloads a stale running turn when the session comes back live', async () => {
    const runningHistory = {
      turns: [{
        turnId: 'trn_stale', state: 'streaming', prompt: 'Working',
        startedAt: '2026-01-01T00:00:00.000Z',
      }],
      items: [],
      requests: [],
      hasMore: false,
    }
    const settledHistory = {
      turns: [{
        turnId: 'trn_stale', state: 'completed', prompt: 'Working',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [],
      requests: [],
      hasMore: false,
    }
    chatApi.getChatHistory.mockResolvedValue(runningHistory)
    // Fake the snapshot poll from the start; keep real timers for `flush`.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const { container: pane } = await mountPane()
      expect(pane.querySelector('button[aria-label="Stop"]')).not.toBeNull()

      sessionApi.getSession.mockResolvedValue({ session: { ...session, state: 'exited' } })
      await act(async () => { vi.advanceTimersByTime(5_000) })
      await flush()

      sessionApi.getSession.mockResolvedValue({ session })
      chatApi.getChatHistory.mockResolvedValue(settledHistory)
      await act(async () => { vi.advanceTimersByTime(5_000) })
      await flush()

      expect(chatApi.getChatHistory.mock.calls.length).toBeGreaterThanOrEqual(2)
      expect(pane.querySelector('button[aria-label="Stop"]')).toBeNull()
      expect(pane.querySelector('button[aria-label="Send"]')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the terminal banner at once when a sidebar resume updates the tab', async () => {
    const failed: Session = {
      ...session,
      state: 'failed',
      resumeAvailable: true,
      error: { code: 'host_restarted', message: 'host restarted before the session terminated' },
    }
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    sessionApi.getSession.mockResolvedValue({ session: failed })
    const onSessionSnapshot = vi.fn()
    const { root: paneRoot, container: paneElement } = await mountPane({
      sessionState: 'failed',
      onSessionSnapshot,
    })
    expect(paneElement.querySelector('.chat-banner')?.textContent)
      .toContain('host restarted before the session terminated')
    expect((paneElement.querySelector('textarea') as HTMLTextAreaElement).disabled).toBe(true)

    const callsBefore = sessionApi.getSession.mock.calls.length
    let resolveSnapshot: (value: { session: Session }) => void = () => undefined
    sessionApi.getSession.mockReturnValue(new Promise((resolve) => {
      resolveSnapshot = resolve
    }))
    onSessionSnapshot.mockClear()
    await act(async () => {
      paneRoot.render(createElement(ChatSessionPane, {
        hostId: 'hst_1',
        sessionId: 'ses_chat',
        title: 'Fix the rule',
        visible: true,
        isAdmin: false,
        sessionState: 'live',
        labels,
        translate: (key: string) => key,
        onSessionSnapshot,
        onAction: () => undefined,
      }))
    })
    await flush()
    expect(sessionApi.getSession.mock.calls.length).toBe(callsBefore + 1)
    expect(paneElement.querySelector('.chat-banner')).toBeNull()
    expect((paneElement.querySelector('textarea') as HTMLTextAreaElement).disabled).toBe(false)
    expect(onSessionSnapshot).not.toHaveBeenCalled()

    await act(async () => { resolveSnapshot({ session }) })
    await flush()
    await flush()
    expect(onSessionSnapshot).toHaveBeenCalledTimes(1)
    expect(onSessionSnapshot.mock.calls[0]?.[0]).toMatchObject({ state: 'live' })
    expect(paneElement.querySelector('.chat-banner')).toBeNull()
  })

  it('streams a long turn without React update-depth errors', async () => {
    const settledTurns = Array.from({ length: 15 }, (_, turnIndex) => ({
      turnId: `trn_${String(turnIndex)}`,
      state: 'completed',
      prompt: `Question ${String(turnIndex)}`,
      startedAt: `2026-01-01T00:${String(turnIndex % 60).padStart(2, '0')}:00.000Z`,
      endedAt: `2026-01-01T00:${String(turnIndex % 60).padStart(2, '0')}:03.000Z`,
    }))
    const settledItems = settledTurns.flatMap((turn, turnIndex) => [
      {
        ordinal: turnIndex * 3 + 1, turnId: turn.turnId, kind: 'reasoning.completed',
        payload: { text: `Reasoning ${String(turnIndex)} `.repeat(40) },
        createdAt: turn.startedAt, updatedAt: turn.startedAt,
      },
      {
        ordinal: turnIndex * 3 + 2, turnId: turn.turnId, kind: 'tool.started',
        payload: { toolCallId: `t${String(turnIndex)}`, name: 'Bash', command: 'ls' },
        createdAt: turn.startedAt, updatedAt: turn.startedAt,
      },
      {
        ordinal: turnIndex * 3 + 3, turnId: turn.turnId, kind: 'message.completed',
        payload: { messageId: `m${String(turnIndex)}`, text: `Answer ${String(turnIndex)}` },
        createdAt: turn.startedAt, updatedAt: turn.startedAt,
      },
    ])
    chatApi.getChatHistory.mockResolvedValue({
      turns: [
        ...settledTurns,
        {
          turnId: 'trn_stream', state: 'streaming', prompt: 'Go',
          startedAt: '2026-01-01T01:00:00.000Z',
        },
      ],
      items: settledItems,
      requests: [],
      hasMore: false,
    })
    await mountPane()
    const errors: unknown[][] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args)
    })
    try {
      for (let index = 0; index < 40; index += 1) {
        await act(async () => {
          dispatchChatEvents('hst_1', [
            {
              sessionId: 'ses_chat',
              type: 'reasoning.delta',
              turnId: 'trn_stream',
              ordinal: 0,
              data: { text: `thought ${String(index)} ` },
            },
            {
              sessionId: 'ses_chat',
              type: 'message.delta',
              turnId: 'trn_stream',
              ordinal: 0,
              data: { text: `token ${String(index)} ` },
            },
          ])
        })
        await flush()
      }
    } finally {
      spy.mockRestore()
    }
    const depth = errors.filter((args) => String(args[0]).includes('Maximum update depth'))
    expect(depth).toEqual([])
  }, 20_000)

  it('tails a hidden pane to the bottom when it becomes visible', async () => {
    let revealed = false
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(() => (revealed ? 1200 : 0))
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(() => (revealed ? 400 : 0))
    try {
      const { root: paneRoot, container: element } = await mountPane({ visible: false })
      const scroll = element.querySelector<HTMLDivElement>('.chat-scroll')
      expect(scroll).not.toBeNull()
      revealed = true
      await act(async () => {
        paneRoot.render(createElement(ChatSessionPane, {
          hostId: 'hst_1',
          sessionId: 'ses_chat',
          title: 'Fix the rule',
          visible: true,
          isAdmin: false,
          labels,
          translate: (key: string) => key,
          onAction: () => undefined,
        }))
      })
      await flush()
      expect(scroll?.scrollTop).toBe(1200)
    } finally {
      scrollHeight.mockRestore()
      clientHeight.mockRestore()
    }
  })

  it('pins to the latest turn when sending while scrolled up', async () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(() => 1200)
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(() => 400)
    try {
      chatApi.getChatHistory.mockResolvedValue({
        turns: [{
          turnId: 'trn_1', state: 'completed', prompt: 'Done',
          startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
        }],
        items: [], requests: [], hasMore: false,
      })
      await mountPane()
      const scroll = container?.querySelector<HTMLDivElement>('.chat-scroll')
      expect(scroll).not.toBeNull()
      await act(async () => {
        scroll!.scrollTop = 100
        scroll!.dispatchEvent(new Event('scroll'))
      })
      await flush()
      expect(container?.querySelector('.chat-jump')?.getAttribute('data-shown')).toBe('true')
      const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
      await act(async () => { setText(textarea, 'follow up') })
      await act(async () => { keydown(textarea, { key: 'Enter' }) })
      await flush()
      await flush()
      expect(scroll?.scrollTop).toBe(1200)
      expect(container?.querySelector('.chat-jump')?.getAttribute('data-shown')).toBe('false')
    } finally {
      scrollHeight.mockRestore()
      clientHeight.mockRestore()
    }
  })

  it('renders the transcript, permission dock and sends a prompt', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(ChatSessionPane, {
        hostId: 'hst_1',
        sessionId: 'ses_chat',
        title: 'Fix the rule',
        visible: true,
        isAdmin: false,
        labels,
        translate: (key: string) => key,
        onAction: () => undefined,
      }))
    })
    await flush()
    await flush()

    expect(container.textContent).toContain('Fix the rule')
    expect(container.textContent).toContain('All tests pass.')
    expect(container.textContent).toContain('Run command?')
    expect(container.textContent).toContain('pnpm test')

    const allow = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Allow once'))
    expect(allow).toBeDefined()
    await act(async () => { allow?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await flush()
    expect(chatApi.respondChatPermission).toHaveBeenCalledWith('hst_1', 'ses_chat', 'req_1', 'allow')
  })

  it('appends injected preview feedback to the composer draft', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea).toBeTruthy()
    await act(async () => {
      expect(injectComposerText('hst_1', 'ses_chat', '## Design Feedback: docs/index.html')).toBe(true)
    })
    await flush()
    expect(textarea.value).toBe('## Design Feedback: docs/index.html')
    await act(async () => {
      expect(injectComposerText('hst_1', 'ses_chat', '**Feedback:** Too tall')).toBe(true)
    })
    await flush()
    expect(textarea.value).toBe('## Design Feedback: docs/index.html\n\n**Feedback:** Too tall')
  })

  it('opens the command picker from a typed slash and dispatches with Enter', async () => {
    harnessApi.listHarnesses.mockResolvedValue({
      harnesses: [{
        id: 'codex', label: 'Codex', group: 'primary', status: 'available',
        capabilities: {
          hook: false, program: false, title: false, plugin: false, chat: true,
          chatCommands: true, chatPermissionModes: ['ask', 'auto', 'full-access'],
        },
      }],
    })
    chatApi.listChatCommands.mockResolvedValue({
      commands: [{ name: 'review', description: 'Review the diff', kind: 'command' }],
    })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '/rev') })
    await flush()
    expect(chatApi.listChatCommands).toHaveBeenCalledWith('hst_1', 'ses_chat')
    expect(container?.textContent).toContain('Review the diff')
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    expect(chatApi.promptSession).toHaveBeenCalledWith('hst_1', 'ses_chat', '/review', [], { delivery: 'queue-if-active' })
    expect(textarea.value).toBe('')
  })

  it('opens Codex skills on a typed dollar and inserts on Enter', async () => {
    harnessApi.listHarnesses.mockResolvedValue({
      harnesses: [{
        id: 'codex', label: 'Codex', group: 'primary', status: 'available',
        capabilities: {
          hook: false, program: false, title: false, plugin: false, chat: true,
          chatCommands: true, chatPermissionModes: ['ask', 'auto', 'full-access'],
        },
      }],
    })
    chatApi.listChatCommands.mockResolvedValue({
      commands: [
        { name: 'review', description: 'Review the diff', kind: 'command' },
        {
          name: 'deploy',
          description: 'Deploy the app',
          kind: 'skill',
          path: '/repo/.codex/skills/deploy/SKILL.md',
          scope: 'repo',
        },
      ],
    })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '$dep') })
    await flush()
    expect(container?.textContent).toContain('$deploy')
    expect(container?.textContent).not.toContain('/review')
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    expect(textarea.value).toBe('$deploy ')
    expect(chatApi.promptSession).not.toHaveBeenCalled()
  })

  it('completes a command with Tab without running it', async () => {
    harnessApi.listHarnesses.mockResolvedValue({
      harnesses: [{
        id: 'codex', label: 'Codex', group: 'primary', status: 'available',
        capabilities: {
          hook: false, program: false, title: false, plugin: false, chat: true,
          chatCommands: true, chatPermissionModes: ['ask', 'auto', 'full-access'],
        },
      }],
    })
    chatApi.listChatCommands.mockResolvedValue({
      commands: [{ name: 'review', description: 'Review the diff', kind: 'command' }],
    })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '/rev') })
    await flush()
    await act(async () => { keydown(textarea, { key: 'Tab' }) })
    await flush()
    expect(textarea.value).toBe('/review ')
    expect(chatApi.promptSession).not.toHaveBeenCalled()
  })

  it('shows command and skill sections with hints, scope, and skill path', async () => {
    harnessApi.listHarnesses.mockResolvedValue({
      harnesses: [{
        id: 'codex', label: 'Codex', group: 'primary', status: 'available',
        capabilities: {
          hook: false, program: false, title: false, plugin: false, chat: true,
          chatCommands: true, chatPermissionModes: ['ask', 'auto', 'full-access'],
        },
      }],
    })
    chatApi.listChatCommands.mockResolvedValue({
      commands: [
        { name: 'review', description: 'Review the diff', kind: 'command', argumentHint: '<diff>' },
        {
          name: 'deploy',
          description: 'Deploy the app',
          kind: 'skill',
          argumentHint: '<target>',
          path: '/repo/.codex/skills/deploy/SKILL.md',
          scope: 'repo',
        },
      ],
    })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '/') })
    await flush()
    expect(container?.textContent).toContain('Commands')
    expect(container?.textContent).toContain('Skills')
    expect(container?.textContent).toContain('<diff>')
    expect(container?.textContent).toContain('<target>')
    expect(container?.textContent).toContain('Project')
    expect(container?.textContent).toContain('/repo/.codex/skills/deploy/SKILL.md')
  })

  it('opens the file mention picker from a typed @ and completes with Enter', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '@REA') })
    await flush()
    expect(filesApi.getFileIndex).toHaveBeenCalledWith('hst_1', 'wt_1')
    expect(container?.textContent).toContain('README.md')
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    expect(textarea.value).toBe('@README.md ')
  })

  it('finds nested files from a typed file mention', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '@claude') })
    await flush()
    expect(container?.textContent).toContain('claude.ts')
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    expect(textarea.value).toBe('@src/claude.ts ')
  })

  it('quotes a mention path that contains spaces', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '@notes') })
    await flush()
    expect(container?.textContent).toContain('Release notes.md')
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    expect(textarea.value).toBe('@"docs/Release notes.md" ')
  })

  it('puts a recent file first in an empty mention picker', async () => {
    recordQuickOpenHistory('hst_1', 'wt_1', 'src/claude.ts')
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '@') })
    await flush()
    const names = [...(container?.querySelectorAll('.chat-picker-name') ?? [])]
      .map((node) => node.textContent)
    expect(names[0]).toBe('claude.ts')
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    expect(textarea.value).toBe('@src/claude.ts ')
  })

  it('does not list folders for an empty mention query', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '@') })
    await flush()
    const folderNames = [...(container?.querySelectorAll('.chat-picker-name') ?? [])]
      .filter((node) => node.textContent?.endsWith('/'))
    expect(folderNames).toHaveLength(0)
  })

  it('labels a truncated mention index', async () => {
    filesApi.getFileIndex.mockResolvedValue({
      paths: ['README.md'],
      truncated: true,
      builtAt: Date.now(),
    })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, '@') })
    await flush()
    expect(container?.textContent).toContain('Index truncated to 5,000 files.')
  })

  it('answers a multi-option question with a free-text answer', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [],
      items: [],
      requests: [{
        requestId: 'q_1', kind: 'question', state: 'pending',
        payload: {
          question: 'Which approach?',
          options: [{ label: 'Option A' }, { label: 'Option B' }],
          multiple: true,
        },
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
      hasMore: false,
    })
    await mountPane()
    expect(container?.textContent).toContain('Which approach?')
    const optionB = [...(container?.querySelectorAll('input[type="checkbox"]') ?? [])]
      .find((input) => (input.parentElement?.textContent ?? '').includes('Option B'))
    await act(async () => { click(optionB) })
    const other = container?.querySelector('.chat-other input') as HTMLInputElement
    await act(async () => { setText(other, 'Option C') })
    const submit = [...(container?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent === 'Submit')
    await act(async () => { click(submit) })
    await flush()
    expect(chatApi.respondChatQuestion).toHaveBeenCalledWith('hst_1', 'ses_chat', 'q_1', ['Option B', 'Option C'])
  })

  it('sends with the queue-if-active hint while busy, steers with the accelerator and stops with Escape', async () => {
    harnessCapabilities({ chatSteer: true })
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_active', state: 'streaming', prompt: 'Working',
        startedAt: '2026-01-01T00:00:00.000Z',
      }],
      items: [],
      requests: [],
      hasMore: false,
    })
    chatApi.promptSession.mockResolvedValue({ queued: true, queueId: 'que_1' })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea).toBeDefined()

    await act(async () => { setText(textarea, 'queued next') })
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    // The host decides whether the message queues; the client never calls the
    // queue endpoint on its own.
    expect(chatApi.promptSession).toHaveBeenCalledWith('hst_1', 'ses_chat', 'queued next', [], { delivery: 'queue-if-active' })
    expect(chatApi.queueChatPrompt).not.toHaveBeenCalled()

    await act(async () => { setText(textarea, 'steer this') })
    await act(async () => { keydown(textarea, { key: 'Enter', ctrlKey: true }) })
    await flush()
    expect(chatApi.steerChat).toHaveBeenCalledWith('hst_1', 'ses_chat', 'steer this')

    await act(async () => { keydown(textarea, { key: 'Escape' }) })
    await flush()
    expect(chatApi.cancelChatTurn).toHaveBeenCalledWith('hst_1', 'ses_chat', 'trn_active')
  })

  it('echoes the sent message and shows working before the first assistant event', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    let resolvePrompt: (value: { turnId: string }) => void = () => undefined
    chatApi.promptSession.mockReturnValue(new Promise((resolve) => {
      resolvePrompt = resolve
    }))
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, 'first message') })
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    const optimistic = container?.querySelector('.chat-user')
    expect(optimistic?.textContent).toContain('first message')
    expect(optimistic?.classList.contains('chat-pending')).toBe(true)
    expect(container?.querySelector('.chat-live-line')?.textContent).toContain('Working…')

    await act(async () => { resolvePrompt({ turnId: 'trn_new' }) })
    await flush()
    await flush()
    const settledUser = container?.querySelector('.chat-user')
    expect(settledUser?.textContent).toContain('first message')
    expect(settledUser?.classList.contains('chat-pending')).toBe(false)
    expect(container?.querySelector('.chat-live-line')?.textContent).toContain('Working…')
  })

  it('shows compaction progress and a settled row after /compact', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_compact', state: 'streaming', prompt: '/compact',
        startedAt: '2026-01-01T00:00:00.000Z',
      }],
      items: [],
      requests: [],
      hasMore: false,
    })
    await mountPane()
    expect(container?.querySelector('.chat-live-line')?.textContent).toContain('Working…')

    await act(async () => {
      dispatchChatEvents('hst_1', [{
        sessionId: 'ses_chat', turnId: 'trn_compact', ordinal: 0,
        type: 'context.compacting', data: { active: true },
      }])
    })
    await flush()
    expect(container?.querySelector('.chat-live-line')?.textContent).toContain('Compacting…')

    await act(async () => {
      dispatchChatEvents('hst_1', [
        {
          sessionId: 'ses_chat', turnId: 'trn_compact', ordinal: 0,
          type: 'context.compacting', data: { active: false },
        },
        {
          sessionId: 'ses_chat', turnId: 'trn_compact', ordinal: 2,
          type: 'context.compacted',
          data: { trigger: 'manual', preTokens: 180000, postTokens: 24000, durationMs: 4200 },
        },
        {
          sessionId: 'ses_chat', turnId: 'trn_compact', ordinal: 3,
          type: 'turn.completed', data: { stopReason: 'end_turn' },
        },
      ])
    })
    await flush()
    const settled = container?.querySelector('.chat-compaction-row')
    expect(settled?.textContent).toContain('Context compacted')
    expect(settled?.textContent).toContain('180k → 24k tokens')
  })

  it('sends a new prompt on Enter when idle', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_1', state: 'completed', prompt: 'Done',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [], requests: [], hasMore: false,
    })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, 'next prompt') })
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    await flush()
    expect(chatApi.promptSession).toHaveBeenCalledWith('hst_1', 'ses_chat', 'next prompt', [], { delivery: 'queue-if-active' })
  })

  it('edits, steers and deletes a queued message', async () => {
    harnessCapabilities({ chatSteer: true })
    chatApi.listChatQueue.mockResolvedValue({
      queue: [{ queueId: 'que_1', position: 1, text: 'later', createdAt: '2026-01-01T00:00:00.000Z' }],
    })
    await mountPane()
    expect(container?.textContent).toContain('later')

    const buttons = () => [...(container?.querySelectorAll('button') ?? [])]
    // Idle: steering needs a running turn, so the action is not offered.
    expect(buttons().some((button) => button.textContent === 'Steer')).toBe(false)

    const edit = buttons().find((button) => button.textContent === 'Edit')
    await act(async () => { click(edit) })
    const input = container?.querySelector('input[aria-label="Queued message"]') as HTMLInputElement
    await act(async () => { setText(input, 'edited later') })
    const save = buttons().find((button) => button.textContent === 'Save')
    await act(async () => { click(save) })
    await flush()
    expect(chatApi.updateQueuedChatPrompt).toHaveBeenCalledWith('hst_1', 'ses_chat', 'que_1', 'edited later')

    await act(async () => {
      dispatchChatEvents('hst_1', [{
        sessionId: 'ses_chat', type: 'turn.started', turnId: 'trn_active', ordinal: 0,
      }])
    })
    await flush()
    const steer = buttons().find((button) => button.textContent === 'Steer')
    expect(steer).toBeDefined()
    await act(async () => { click(steer) })
    await flush()
    expect(chatApi.steerQueuedChatPrompt).toHaveBeenCalledWith('hst_1', 'ses_chat', 'que_1')

    const remove = buttons().find((button) => button.textContent === 'Delete')
    await act(async () => { click(remove) })
    await flush()
    expect(chatApi.deleteQueuedChatPrompt).toHaveBeenCalledWith('hst_1', 'ses_chat', 'que_1')
  })

  it('shows the queue pause and resumes or sends a card now', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.listChatQueue.mockResolvedValue({
      queue: [{ queueId: 'que_1', position: 1, text: 'pending work', createdAt: '2026-01-01T00:00:00.000Z' }],
      pause: { reason: 'stopped', at: '2026-01-01T00:00:00.000Z' },
    })
    await mountPane()
    expect(container?.textContent).toContain('Paused after stop')

    const buttons = [...(container?.querySelectorAll('button') ?? [])]
    const resume = buttons.find((button) => button.textContent === 'Resume')
    expect(resume).toBeDefined()
    await act(async () => { click(resume) })
    await flush()
    expect(chatApi.resumeChatQueue).toHaveBeenCalledWith('hst_1', 'ses_chat')

    const send = buttons.find((button) => button.textContent === 'Send now')
    expect(send).toBeDefined()
    await act(async () => { click(send) })
    await flush()
    expect(chatApi.sendQueuedChatPrompt).toHaveBeenCalledWith('hst_1', 'ses_chat', 'que_1')
  })

  it('sends the head queued card with the accelerator on an empty composer', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_1', state: 'completed', prompt: 'Done',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [],
      requests: [],
      hasMore: false,
    })
    chatApi.listChatQueue.mockResolvedValue({
      queue: [{ queueId: 'que_head', position: 1, text: 'head card', createdAt: '2026-01-01T00:00:00.000Z' }],
      pause: null,
    })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { keydown(textarea, { key: 'Enter', ctrlKey: true }) })
    await flush()
    expect(chatApi.sendQueuedChatPrompt).toHaveBeenCalledWith('hst_1', 'ses_chat', 'que_head')
  })

  it('uploads, removes and sends an image attachment', async () => {
    harnessCapabilities({ chatImages: true })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.uploadChatAttachment.mockResolvedValue({
      attachment: {
        attachmentId: 'att_1', name: 'shot.png', mime: 'image/png', size: 3,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    })
    await mountPane()
    const fileInput = container?.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['png'], 'shot.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    await flush()
    expect(chatApi.uploadChatAttachment).toHaveBeenCalledWith('hst_1', 'ses_chat', file)
    const thumbnail = container?.querySelector('img[alt="shot.png"]')
    expect(thumbnail?.getAttribute('src')).toBe('blob:attachment-preview')
    expect(thumbnail?.closest('button')?.getAttribute('title')).toBe('shot.png')

    const remove = container?.querySelector('button[aria-label="Remove image"]')
    await act(async () => { click(remove) })
    await flush()
    expect(chatApi.deleteChatAttachment).toHaveBeenCalledWith('hst_1', 'ses_chat', 'att_1')
    expect(objectUrls.revoke).toHaveBeenCalledWith('blob:attachment-preview')

    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    await flush()
    const send = container?.querySelector('button[aria-label="Send"]')
    expect(send?.disabled).toBe(false)
    await act(async () => { click(send) })
    await flush()
    await flush()
    expect(chatApi.promptSession).toHaveBeenCalledWith('hst_1', 'ses_chat', '', ['att_1'], { delivery: 'queue-if-active' })
    const sent = container?.querySelector('.chat-user img[alt="shot.png"]')
    expect(sent?.getAttribute('src'))
      .toBe('/v1/hosts/hst_1/sessions/ses_chat/attachments/att_1/preview')
  })

  it('shows an optimistic thumbnail while an image prompt is still being accepted', async () => {
    harnessCapabilities({ chatImages: true })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.uploadChatAttachment.mockResolvedValue({
      attachment: {
        attachmentId: 'att_fast', name: 'fast.png', mime: 'image/png', size: 3,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    })
    let resolvePrompt: (value: { turnId: string }) => void = () => undefined
    chatApi.promptSession.mockReturnValue(new Promise((resolve) => {
      resolvePrompt = resolve
    }))
    await mountPane()
    const fileInput = container?.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['png'], 'fast.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    await flush()
    await act(async () => { click(container?.querySelector('button[aria-label="Send"]')) })
    await flush()
    const optimistic = container?.querySelector('.chat-user.chat-pending')
    expect(optimistic?.querySelector('img[alt="fast.png"]')?.getAttribute('src'))
      .toBe('/v1/hosts/hst_1/sessions/ses_chat/attachments/att_fast/preview')
    await act(async () => { resolvePrompt({ turnId: 'trn_fast' }) })
    await flush()
    await flush()
    expect(container?.querySelector('.chat-user img[alt="fast.png"]')).not.toBeNull()
  })

  it('renders sent image refs as thumbnails and legacy names as chips', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [
        {
          turnId: 'trn_img', state: 'completed', prompt: 'see this',
          attachments: ['photo.png'],
          attachmentRefs: [{
            attachmentId: 'att_photo', name: 'photo.png', mime: 'image/png', size: 3,
          }],
          startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
        },
        {
          turnId: 'trn_old_img', state: 'completed', prompt: 'old',
          attachments: ['legacy.png'],
          startedAt: '2026-01-01T00:00:02.000Z', endedAt: '2026-01-01T00:00:03.000Z',
        },
      ],
      items: [], requests: [], hasMore: false,
    })
    await mountPane()
    const img = container?.querySelector('.chat-user img[alt="photo.png"]')
    expect(img?.getAttribute('src'))
      .toBe('/v1/hosts/hst_1/sessions/ses_chat/attachments/att_photo/preview')
    const trigger = img?.closest('button')
    expect(trigger?.getAttribute('title')).toBe('photo.png')
    await act(async () => { click(trigger) })
    await flush()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('photo.png')
    expect([...(container?.querySelectorAll('.chat-row-attachment') ?? [])]
      .map((element) => element.textContent)).toEqual(['legacy.png'])
  })

  it('renders a restored image attachment from the host preview route', async () => {
    harnessCapabilities({ chatImages: true })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.listChatAttachments.mockResolvedValue({
      attachments: [{
        attachmentId: 'att_restored', name: 'restored.png', mime: 'image/png', size: 3,
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    await mountPane()
    const thumbnail = container?.querySelector('img[alt="restored.png"]')
    expect(thumbnail?.getAttribute('src'))
      .toBe('/v1/hosts/hst_1/sessions/ses_chat/attachments/att_restored/preview')
    expect(container?.querySelector('button[aria-label="Remove image"]')).not.toBeNull()
  })

  it('stages non-image files and inserts a worktree mention', async () => {
    harnessCapabilities({ chatImages: true })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.stageChatFile.mockResolvedValue({
      path: '.icode/drops/notes.txt', name: 'notes.txt', size: 4,
    })
    await mountPane()
    const fileInput = container?.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['note'], 'notes.txt', { type: 'text/plain' })
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    await flush()
    expect(chatApi.stageChatFile).toHaveBeenCalledWith('hst_1', 'ses_chat', file)
    expect(chatApi.uploadChatAttachment).not.toHaveBeenCalled()
    expect((container?.querySelector('textarea') as HTMLTextAreaElement).value)
      .toBe('@.icode/drops/notes.txt ')
  })

  it('stages a file copied from the OS clipboard through the Electron bridge', async () => {
    harnessCapabilities({ chatImages: true })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.stageChatFile.mockResolvedValue({
      path: '.icode/drops/报表.xlsx', name: '报表.xlsx', size: 5,
    })
    const readCopiedFiles = vi.fn().mockResolvedValue([{
      name: '报表.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 5,
      dataBase64: 'aGVsbG8=',
    }])
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { clipboard: { readCopiedFiles } },
    })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { paste(textarea, '报表') })
    await flush()
    await flush()
    expect(readCopiedFiles).toHaveBeenCalledTimes(1)
    expect(chatApi.uploadChatAttachment).not.toHaveBeenCalled()
    expect(chatApi.stageChatFile).toHaveBeenCalledTimes(1)
    const stagedFile = chatApi.stageChatFile.mock.calls[0]?.[2] as File
    expect(stagedFile.name).toBe('报表.xlsx')
    expect(stagedFile.type).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    expect(stagedFile.size).toBe(5)
    expect(await stagedFile.text()).toBe('hello')
    expect(textarea.value).toBe('@.icode/drops/报表.xlsx ')
  })

  it('uploads an image from the paste event when the shell reports no file path', async () => {
    harnessCapabilities({ chatImages: true })
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.uploadChatAttachment.mockResolvedValue({
      attachment: {
        attachmentId: 'att_paste', name: 'screenshot.png', mime: 'image/png', size: 3,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    })
    const readCopiedFiles = vi.fn().mockResolvedValue([])
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { clipboard: { readCopiedFiles } },
    })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    const file = new File(['png'], 'screenshot.png', { type: 'image/png' })
    await act(async () => { paste(textarea, '', [file]) })
    await flush()
    await flush()
    expect(readCopiedFiles).toHaveBeenCalledTimes(1)
    expect(chatApi.stageChatFile).not.toHaveBeenCalled()
    expect(chatApi.uploadChatAttachment).toHaveBeenCalledTimes(1)
    expect((chatApi.uploadChatAttachment.mock.calls[0]?.[2] as File).name).toBe('screenshot.png')
  })

  it('pastes text when the native clipboard has no copied files', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    const readCopiedFiles = vi.fn().mockResolvedValue([])
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { clipboard: { readCopiedFiles } },
    })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { paste(textarea, 'hello\r\nworld') })
    await flush()
    expect(readCopiedFiles).toHaveBeenCalledTimes(1)
    expect(textarea.value).toBe('hello\nworld')
    expect(chatApi.stageChatFile).not.toHaveBeenCalled()
    expect(chatApi.uploadChatAttachment).not.toHaveBeenCalled()
  })

  it('shows a native clipboard file failure instead of pasting its label', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    const readCopiedFiles = vi.fn().mockResolvedValue([{
      name: 'huge.pdf',
      mime: 'application/pdf',
      size: 9_000_000,
      error: 'too-large',
    }])
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { clipboard: { readCopiedFiles } },
    })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { paste(textarea, 'huge.pdf') })
    await flush()
    expect(textarea.value).toBe('')
    expect(chatApi.stageChatFile).not.toHaveBeenCalled()
    expect(container?.textContent).toContain('huge.pdf is too large to attach (max 8 MB).')
  })

  it('stages images when the harness cannot inline them', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.stageChatFile.mockResolvedValue({
      path: '.icode/drops/shot.png', name: 'shot.png', size: 3,
    })
    await mountPane()
    const fileInput = container?.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['png'], 'shot.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    await flush()
    expect(chatApi.stageChatFile).toHaveBeenCalledWith('hst_1', 'ses_chat', file)
    expect(chatApi.uploadChatAttachment).not.toHaveBeenCalled()
    expect((container?.querySelector('textarea') as HTMLTextAreaElement).value)
      .toBe('@.icode/drops/shot.png ')
  })

  it('renders reasoning, tools, diffs, plans, notices and receipts', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_1', state: 'completed', prompt: 'Work',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [
        { ordinal: 1, turnId: 'trn_1', kind: 'tool.started', payload: {
          toolCallId: 't1', name: 'Read', path: 'README.md', status: 'completed',
        }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { ordinal: 2, turnId: 'trn_1', kind: 'reasoning.completed', payload: {
          reasoningId: 'r1', text: 'Considered the options.',
        }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { ordinal: 3, turnId: 'trn_1', kind: 'file.changed', payload: {
          toolCallId: 'f1', path: 'src/app.ts', diff: '-old\n+new', additions: 1, deletions: 1,
        }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { ordinal: 4, turnId: 'trn_1', kind: 'plan.updated', payload: {
          planId: 'p1', text: 'Ship it', steps: ['Write code', 'Run tests'],
        }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { ordinal: 5, turnId: 'trn_1', kind: 'auth.required', payload: {
          title: 'Sign in required', message: 'Authenticate the agent.',
        }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
      requests: [{
        requestId: 'req_done', turnId: 'trn_1', kind: 'permission', state: 'answered',
        payload: { title: 'Run command?' }, response: { decision: 'allow' },
        createdAt: '2026-01-01T00:00:00.000Z', resolvedAt: '2026-01-01T00:00:01.000Z',
      }],
      hasMore: false,
    })
    await mountPane()
    expect(container?.querySelector('.chat-turn-fold > .chat-disclosure-summary')?.textContent)
      .toContain('Worked for 1s')
    await act(async () => {
      click(container?.querySelector('.chat-turn-fold > .chat-disclosure-summary'))
    })
    await flush()
    expect(container?.querySelector('.chat-work .chat-disclosure-summary')?.textContent)
      .toContain('Read 1 file · 1 thought')
    await act(async () => {
      click(container?.querySelector('.chat-work > .chat-disclosure-summary'))
    })
    await flush()
    expect(container?.querySelector('.chat-work')?.textContent).toContain('README.md')
    await act(async () => {
      click(container?.querySelector('.chat-work .chat-reasoning .chat-disclosure-summary'))
    })
    await flush()
    expect(container?.querySelector('.chat-work .chat-reasoning')?.textContent).toContain('Considered the options.')
    const rollup = container?.querySelector('.chat-turn-diff')
    expect(rollup?.textContent).toContain('src/app.ts')
    expect(rollup?.textContent).toContain('1 changed file')
    expect(rollup?.textContent).toContain('+1')
    expect(rollup?.querySelector('.chat-diff-line.add')).toBeNull()
    await act(async () => {
      click(rollup?.querySelector('.chat-turn-diff-row'))
    })
    await flush()
    expect(rollup?.querySelector('.chat-diff-line.add')?.textContent).toContain('new')
    expect(rollup?.querySelector('.chat-diff-line.del')?.textContent).toContain('old')
    expect(container?.textContent).toContain('Write code')
    expect(container?.textContent).toContain('Sign in required')
    const receipt = container?.querySelector('.chat-receipt')
    expect(receipt?.textContent).toContain('Run command?')
    expect(receipt?.textContent).toContain('Allowed once — you')
  })

  it('windows very long transcripts and reveals earlier rows at the older-history sentinel', async () => {
    const items = Array.from({ length: 150 }, (_, index) => ({
      ordinal: index + 2,
      turnId: 'trn_long',
      kind: 'message.completed',
      payload: { messageId: `m${index}`, text: `Message ${index}` },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }))
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_long', state: 'completed', prompt: 'Long conversation',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items,
      requests: [],
      hasMore: false,
    })
    const observer = installFakeIntersectionObserver()
    try {
      await mountPane()
      expect(container?.querySelectorAll('.chat-row')).toHaveLength(120)
      expect(container?.querySelector('[data-chat-older-history]')).not.toBeNull()
      expect(container?.textContent).not.toContain('Show earlier messages')
      await act(async () => { observer.trigger() })
      await flush()
      expect(container?.querySelectorAll('.chat-row')).toHaveLength(151)
    } finally {
      observer.restore()
    }
  })

  it('offers a retry when loading earlier history fails', async () => {
    const turn = {
      turnId: 'trn_old', state: 'completed' as const, prompt: 'Early conversation',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
    }
    const item = (ordinal: number, text: string) => ({
      ordinal,
      turnId: 'trn_old',
      kind: 'message.completed',
      payload: { messageId: `m${ordinal}`, text },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    chatApi.getChatHistory.mockResolvedValueOnce({
      turns: [turn], items: [item(10, 'Recent message')], requests: [], hasMore: true,
    })
    const observer = installFakeIntersectionObserver()
    try {
      await mountPane()
      chatApi.getChatHistory.mockRejectedValueOnce(new Error('network down'))
      await act(async () => { observer.trigger() })
      await flush()
      expect(container?.textContent).toContain("Couldn't load earlier messages.")
      const retry = [...(container?.querySelectorAll('button') ?? [])]
        .find((button) => button.textContent === 'Retry')
      expect(retry).toBeDefined()
      chatApi.getChatHistory.mockResolvedValueOnce({
        turns: [turn], items: [item(1, 'Older message')], requests: [], hasMore: false,
      })
      await act(async () => { click(retry) })
      await flush()
      expect(container?.textContent).toContain('Older message')
      expect(container?.textContent).not.toContain("Couldn't load earlier messages.")
    } finally {
      observer.restore()
    }
  })

  it('windows long tool runs and reveals earlier calls on demand', async () => {
    const items = Array.from({ length: 35 }, (_, index) => ({
      ordinal: index + 1,
      turnId: 'trn_tools',
      kind: 'tool.started',
      payload: {
        toolCallId: `t${index}`,
        name: 'Bash',
        command: `command-${String(index + 1).padStart(2, '0')}`,
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }))
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_tools', state: 'completed', prompt: '',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items,
      requests: [],
      hasMore: false,
    })
    await mountPane()
    await act(async () => {
      click(container?.querySelector('.chat-turn-fold > .chat-disclosure-summary'))
    })
    await flush()
    await act(async () => {
      click(container?.querySelector('.chat-tools .chat-disclosure-summary'))
    })
    await flush()
    expect(container?.textContent).toContain('Show 5 earlier calls')
    expect(container?.textContent).not.toContain('command-01')
    const more = [...(container?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent === 'Show 5 earlier calls')
    await act(async () => { click(more) })
    expect(container?.textContent).toContain('command-01')
  })

  it('restores an unsent draft after the pane remounts', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, 'unfinished thought') })
    await act(async () => { root?.unmount() })
    root = null
    await mountPane()
    expect((container?.querySelector('textarea') as HTMLTextAreaElement).value).toBe('unfinished thought')
  })

  it('restores the draft and shows the error when a send fails', async () => {
    chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
    chatApi.promptSession.mockRejectedValue(new Error('network down'))
    await mountPane()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, 'will fail') })
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    await flush()
    expect((container?.querySelector('textarea') as HTMLTextAreaElement).value).toBe('will fail')
    expect(container?.textContent).toContain('network down')
  })

  it('shows a background task dock and stops one task or all tasks', async () => {
    const startedAt = Date.now() - 5_000
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_work', state: 'completed', prompt: 'Run the suite',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [
        {
          ordinal: 1, turnId: 'trn_work', kind: 'message.completed',
          payload: { messageId: 'm1', text: 'Running checks' },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ordinal: 2, turnId: 'trn_work', kind: 'background_task.updated',
          payload: {
            id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev',
            state: 'working', startedAt, backgrounded: true, summary: 'Listening on 3000',
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      requests: [],
      hasMore: false,
      supportsTaskStop: true,
    })
    await mountPane({
      translate: (key: string, vars?: Record<string, string | number>) =>
        key.replace(/\{(\w+)\}/g, (match, name: string) =>
          vars?.[name] === undefined ? match : String(vars[name])),
    })
    const dock = container?.querySelector('.chat-task-dock')
    expect(dock?.textContent).toContain('Background tasks')
    expect(dock?.textContent).toContain('1 running')
    expect(dock?.textContent).not.toContain('pnpm dev')
    expect(dock?.textContent).not.toContain('Listening on 3000')
    expect(dock?.querySelector('.chat-task-dock-toggle')?.getAttribute('aria-expanded')).toBe('false')
    expect(dock?.getAttribute('data-open')).toBe('false')

    await act(async () => { click(dock?.querySelector('.chat-task-dock-toggle')) })
    expect(dock?.querySelector('.chat-task-dock-toggle')?.getAttribute('aria-expanded')).toBe('true')
    expect(dock?.getAttribute('data-open')).toBe('true')
    expect(dock?.textContent).toContain('pnpm dev')
    expect(dock?.textContent).toContain('Listening on 3000')

    await act(async () => { click(dock?.querySelector('.chat-task-dock-toggle')) })
    expect(container?.querySelector('.chat-task-dock-list')).toBeNull()
    await act(async () => { click(dock?.querySelector('.chat-task-dock-toggle')) })
    expect(container?.querySelector('.chat-task-dock-list')).not.toBeNull()
    const toggle = dock?.querySelector<HTMLButtonElement>('.chat-task-dock-toggle')
    await act(async () => { keydown(toggle ?? null, { key: 'Escape' }) })
    expect(container?.querySelector('.chat-task-dock-list')).toBeNull()
    expect(document.activeElement).toBe(toggle)
    await act(async () => { click(toggle) })
    expect(container?.querySelector('.chat-task-dock-list')).not.toBeNull()

    const stop = [...(dock?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent === 'Stop')
    expect(stop).toBeDefined()
    await act(async () => { click(stop) })
    await flush()
    expect(chatApi.stopBackgroundTask).toHaveBeenCalledWith('hst_1', 'ses_chat', 'task_shell')
    expect(dock?.textContent).toContain('Stopping…')

    await act(async () => {
      dispatchChatEvents('hst_1', [{
        sessionId: 'ses_chat', turnId: 'trn_work', ordinal: 2, type: 'background_task.updated',
        data: {
          id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev',
          state: 'done', startedAt, settledAt: startedAt + 4_000, summary: 'Listening on 3000',
        },
      }])
    })
    await flush()
    const settledDock = container?.querySelector('.chat-task-dock')
    expect(settledDock).not.toBeNull()
    expect(settledDock?.textContent).toContain('Background tasks')
    expect(settledDock?.textContent).toContain('1 done')
    expect(settledDock?.getAttribute('data-open')).toBe('false')
    const settledRow = container?.querySelector(
      '.chat-task-row[data-chat-task-id="task_shell"]',
    )
    expect(settledRow?.textContent).toContain('Done')
    await act(async () => { click(settledDock?.querySelector('.chat-task-dock-toggle')) })
    expect(settledDock?.textContent).toContain('pnpm dev')

    await act(async () => {
      dispatchChatEvents('hst_1', [{
        sessionId: 'ses_chat', turnId: 'trn_work', ordinal: 3, type: 'background_task.updated',
        data: {
          id: 'task_watch', taskId: 'task_watch', kind: 'monitor', label: 'watch files',
          state: 'monitoring', startedAt,
        },
      }])
    })
    await flush()
    const nextDock = container?.querySelector('.chat-task-dock')
    expect(nextDock?.textContent).toContain('1 running')
    expect(nextDock?.textContent).not.toContain('pnpm dev')
    expect(nextDock?.querySelector('.chat-task-dock-list')).toBeNull()
    expect(nextDock?.textContent).not.toContain('watch files')
    await act(async () => { click(nextDock?.querySelector('.chat-task-dock-toggle')) })
    expect(nextDock?.textContent).toContain('watch files')
    const stopAll = [...(nextDock?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent === 'Stop all')
    expect(stopAll).toBeDefined()
    await act(async () => { click(stopAll) })
    await flush()
    expect(chatApi.stopBackgroundTask).toHaveBeenLastCalledWith('hst_1', 'ses_chat', undefined)
  })

  it('does not let the initial autofocus steal focus from the task dock after Escape', async () => {
    const startedAt = Date.now() - 5_000
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_work', state: 'completed', prompt: 'Run the suite',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_work', kind: 'background_task.updated',
        payload: {
          id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev',
          state: 'working', startedAt, backgrounded: true,
        },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
      supportsTaskStop: true,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const element = document.createElement('div')
    document.body.appendChild(element)
    const paneRoot = createRoot(element)
    try {
      await act(async () => {
        paneRoot.render(createElement(ChatSessionPane, {
          hostId: 'hst_1',
          sessionId: 'ses_chat',
          title: 'Fix the rule',
          visible: true,
          isAdmin: false,
          labels,
          translate: (key: string, vars?: Record<string, string | number>) =>
            key.replace(/\{(\w+)\}/g, (match, name: string) =>
              vars?.[name] === undefined ? match : String(vars[name])),
          onAction: () => undefined,
        }))
      })
      for (let i = 0; i < 4; i += 1) {
        await act(async () => {
          await Promise.resolve()
          await vi.advanceTimersByTimeAsync(0)
        })
      }
      const dock = element.querySelector('.chat-task-dock')
      expect(dock).not.toBeNull()
      const toggle = dock?.querySelector<HTMLButtonElement>('.chat-task-dock-toggle')
      expect(toggle).not.toBeNull()
      await act(async () => { click(toggle) })
      expect(dock?.querySelector('.chat-task-dock-list')).not.toBeNull()
      await act(async () => { keydown(toggle, { key: 'Escape' }) })
      expect(dock?.querySelector('.chat-task-dock-list')).toBeNull()
      expect(document.activeElement).toBe(toggle)
      // Let the delayed initial composer autofocus timer fire; it must not
      // steal focus back from the dock toggle.
      await act(async () => { await vi.advanceTimersByTimeAsync(60) })
      expect(document.activeElement).toBe(toggle)
    } finally {
      await act(async () => { paneRoot.unmount() })
      element.remove()
      vi.useRealTimers()
    }
  })

  it('keeps a finished background task in the dock roster and the transcript', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_work', state: 'completed', prompt: 'Run the suite',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_work', kind: 'background_task.updated',
        payload: {
          id: 'task_done', taskId: 'task_done', kind: 'command', label: 'pnpm test',
          state: 'done', startedAt: Date.now() - 5_000, settledAt: Date.now() - 1_000,
        },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
      supportsTaskStop: true,
    })
    await mountPane()
    const dock = container?.querySelector('.chat-task-dock')
    expect(dock).not.toBeNull()
    expect(dock?.getAttribute('data-open')).toBe('false')
    expect(dock?.querySelector('.chat-task-dock-list')).toBeNull()
    await act(async () => { click(dock?.querySelector('.chat-task-dock-toggle')) })
    expect(dock?.querySelector('.chat-task-dock-row[data-chat-task-id="task_done"]')?.textContent)
      .toContain('pnpm test')
    const row = container?.querySelector('.chat-task-row[data-chat-task-id="task_done"]')
    expect(row?.textContent).toContain('pnpm test')
    expect(row?.textContent).toContain('Done')
  })

  it('opens a subagent transcript with breadcrumbs, switcher, live output, stop and back', async () => {
    const startedAt = Date.now() - 3_000
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_work', state: 'completed', prompt: 'Delegate',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [
        {
          ordinal: 1, turnId: 'trn_work', kind: 'message.completed',
          payload: { messageId: 'm1', text: 'Delegating work' },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ordinal: 2, turnId: 'trn_work', kind: 'subagent.updated',
          payload: {
            id: 'agent_1', groupId: 'trn_work', label: 'Audit', state: 'working',
            prompt: 'Inspect auth', startedAt, taskId: 'task_agent',
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ordinal: 3, turnId: 'trn_work', kind: 'subagent.updated',
          payload: {
            id: 'agent_2', groupId: 'trn_work', label: 'Audit', state: 'completed',
            startedAt, settledAt: startedAt + 1_000,
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ordinal: 4, turnId: 'trn_work', kind: 'subagent.updated',
          payload: {
            id: 'agent_3', groupId: 'trn_work', parentId: 'agent_1', label: 'Verify',
            state: 'working', startedAt, taskId: 'task_verify',
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ordinal: 5, turnId: 'trn_work', kind: 'background_task.updated',
          payload: {
            id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev',
            state: 'working', startedAt, backgrounded: true,
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ordinal: 6, turnId: 'trn_work', kind: 'background_task.updated',
          payload: {
            id: 'task_agent', taskId: 'task_agent', kind: 'agent', label: 'Audit',
            state: 'working', startedAt, backgrounded: true, agentId: 'agent_1',
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      requests: [],
      hasMore: false,
      supportsTaskStop: true,
    })
    chatApi.getSubagentChatHistory.mockImplementation(async (_hostId, _sessionId, agentId) => {
      if (agentId === 'agent_1') {
        return {
          hasMore: false,
          items: [{
            ordinal: 10, turnId: 'trn_work', kind: 'message.completed', agentId: 'agent_1',
            payload: { messageId: 'cm1', text: 'Found the auth bug' },
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
          }],
        }
      }
      return {
        hasMore: false,
        items: [{
          ordinal: 11, turnId: 'trn_work', kind: 'message.completed', agentId,
          payload: { messageId: 'cm_' + agentId, text: 'Verified by ' + agentId },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        }],
      }
    })
    await mountPane()
    const dock = container?.querySelector('.chat-task-dock')
    expect(dock?.querySelector('.chat-task-dock-toggle')?.getAttribute('aria-expanded')).toBe('false')
    expect(dock?.textContent).not.toContain('pnpm dev')
    await act(async () => { click(dock?.querySelector('.chat-task-dock-toggle')) })
    expect(dock?.textContent).toContain('pnpm dev')
    expect(dock?.textContent).not.toContain('Audit')

    const rootGroup = container?.querySelector('.chat-subagent-group-summary')
    expect(rootGroup?.textContent).toContain('Kicked off 2 subagents')
    expect(rootGroup?.textContent).toContain('1 working')
    await act(async () => { click(rootGroup) })
    await flush()
    const openAudit = container?.querySelector(
      '.chat-subagent-row[data-chat-subagent-id="agent_1"] .chat-subagent-open',
    )
    expect(openAudit).not.toBeNull()
    await act(async () => { click(openAudit) })
    await flush()
    await flush()

    expect(chatApi.getSubagentChatHistory).toHaveBeenCalledWith(
      'hst_1', 'ses_chat', 'agent_1', { limit: 200 },
    )
    const mainPane = container?.querySelector<HTMLElement>('.chat-main-pane')
    expect(mainPane?.hidden).toBe(true)
    expect(mainPane?.textContent).toContain('Delegating work')
    expect(container?.querySelector('textarea')).toBeNull()
    expect(container?.querySelector('.chat-subagent-view')?.textContent).toContain('Inspect auth')
    expect(container?.querySelector('.chat-subagent-view')?.textContent).toContain('Found the auth bug')
    const bar = container?.querySelector<HTMLElement>('.chat-subagent-bar')
    expect(bar?.getAttribute('data-chat-subagent-bar')).toBe('agent_1')
    expect(bar?.textContent).toContain('Main agent')
    expect(bar?.textContent).toContain('Audit')
    expect(bar?.textContent).toContain('Working')
    const switcher = container?.querySelector<HTMLSelectElement>('.chat-subagent-switcher')
    expect(switcher?.value).toBe('agent_1')
    expect([...(switcher?.options ?? [])].map((option) => option.textContent))
      .toEqual(expect.arrayContaining(['Main agent', 'Audit', 'Audit 2', 'Verify']))

    await act(async () => {
      dispatchChatEvents('hst_1', [{
        sessionId: 'ses_chat', turnId: 'trn_work', ordinal: 12, type: 'message.completed',
        data: { messageId: 'cm2', text: 'Second finding', agentId: 'agent_1' },
      }])
    })
    await flush()
    expect(container?.querySelector('.chat-subagent-view')?.textContent).toContain('Second finding')

    let resolveStop: (value: { ok: boolean }) => void = () => undefined
    chatApi.stopBackgroundTask.mockReturnValueOnce(new Promise((resolve) => {
      resolveStop = resolve
    }))
    const stopAgent = container?.querySelector<HTMLButtonElement>('.chat-subagent-stop')
    expect(stopAgent).not.toBeNull()
    await act(async () => { click(stopAgent) })
    await flush()
    expect(chatApi.stopBackgroundTask).toHaveBeenLastCalledWith('hst_1', 'ses_chat', 'task_agent')
    expect(stopAgent?.textContent).toContain('Stopping…')
    await act(async () => {
      dispatchChatEvents('hst_1', [
        {
          sessionId: 'ses_chat', turnId: 'trn_work', ordinal: 6, type: 'background_task.updated',
          data: {
            id: 'task_agent', taskId: 'task_agent', kind: 'agent', label: 'Audit',
            state: 'done', startedAt, settledAt: Date.now(), agentId: 'agent_1',
          },
        },
        {
          sessionId: 'ses_chat', turnId: 'trn_work', ordinal: 2, type: 'subagent.updated',
          data: {
            id: 'agent_1', groupId: 'trn_work', label: 'Audit', state: 'completed',
            prompt: 'Inspect auth', startedAt, settledAt: Date.now(), taskId: 'task_agent',
          },
        },
      ])
    })
    await act(async () => { resolveStop({ ok: true }) })
    await flush()
    expect(container?.querySelector<HTMLElement>('.chat-subagent-bar')?.textContent)
      .toContain('Completed')
    expect(container?.querySelector('.chat-subagent-stop')).toBeNull()

    const select = container?.querySelector<HTMLSelectElement>('.chat-subagent-switcher')
    await act(async () => {
      if (select !== null && select !== undefined) {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, 'agent_3')
        select.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    await flush()
    await flush()
    const childBar = container?.querySelector<HTMLElement>('.chat-subagent-bar')
    expect(childBar?.getAttribute('data-chat-subagent-bar')).toBe('agent_3')
    expect(childBar?.textContent).toContain('Verify')
    expect(container?.querySelector('.chat-subagent-view')?.textContent).toContain('Verified by agent_3')

    await act(async () => { click(container?.querySelector('.chat-subagent-back')) })
    await flush()
    expect(container?.querySelector<HTMLElement>('.chat-subagent-bar')?.getAttribute('data-chat-subagent-bar'))
      .toBe('agent_1')
    await act(async () => { click(container?.querySelector('.chat-subagent-back')) })
    await flush()
    expect(container?.querySelector('.chat-subagent-view')).toBeNull()
    expect(mainPane?.hidden).toBe(false)
    expect(container?.querySelector('textarea')).not.toBeNull()

    // Escape walks back through the breadcrumb, then returns to the main transcript.
    await act(async () => {
      click(container?.querySelector(
        '.chat-subagent-row[data-chat-subagent-id="agent_3"] .chat-subagent-open',
      ))
    })
    await flush()
    expect(container?.querySelector<HTMLElement>('.chat-subagent-bar')?.getAttribute('data-chat-subagent-bar'))
      .toBe('agent_3')
    await act(async () => { keydown(document.body, { key: 'Escape' }) })
    await flush()
    expect(container?.querySelector<HTMLElement>('.chat-subagent-bar')?.getAttribute('data-chat-subagent-bar'))
      .toBe('agent_1')
    await act(async () => { keydown(document.body, { key: 'Escape' }) })
    await flush()
    expect(container?.querySelector('.chat-subagent-view')).toBeNull()
  })

  it('shows a load error for a subagent transcript and retries on demand', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_single', state: 'completed', prompt: 'Delegate',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_single', kind: 'subagent.updated',
        payload: { id: 'agent_one', groupId: 'trn_single', label: 'Audit', state: 'completed' },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
    })
    chatApi.getSubagentChatHistory.mockRejectedValueOnce(new Error('transcript missing'))
    await mountPane()
    await act(async () => { click(container?.querySelector('.chat-subagent-open')) })
    await flush()
    await flush()
    expect(container?.querySelector('.chat-subagent-view')?.textContent)
      .toContain("The subagent transcript couldn't be loaded.")
    expect(container?.querySelector('.chat-subagent-view')?.textContent).toContain('transcript missing')
    chatApi.getSubagentChatHistory.mockResolvedValueOnce({
      hasMore: false,
      items: [{
        ordinal: 2, turnId: 'trn_single', kind: 'message.completed', agentId: 'agent_one',
        payload: { messageId: 'cm', text: 'Recovered transcript' },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    const retry = [...(container?.querySelectorAll('.chat-subagent-view button') ?? [])]
      .find((button) => button.textContent === 'Retry')
    expect(retry).toBeDefined()
    await act(async () => { click(retry) })
    await flush()
    await flush()
    expect(container?.querySelector('.chat-subagent-view')?.textContent).toContain('Recovered transcript')
  })


  it('copies messages with feedback and marks older responses hover-only', async () => {
    const writeText = vi.fn(async () => true)
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { platform: 'linux', clipboard: { writeText } },
    })
    chatApi.getChatHistory.mockResolvedValue({
      turns: [
        {
          turnId: 'trn_old', state: 'completed', prompt: 'First',
          startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
        },
        {
          turnId: 'trn_new', state: 'completed', prompt: 'Second',
          startedAt: '2026-01-01T00:00:02.000Z', endedAt: '2026-01-01T00:00:03.000Z',
        },
      ],
      items: [
        {
          ordinal: 1, turnId: 'trn_old', kind: 'message.completed',
          payload: { messageId: 'm_old', text: 'Older **answer**' },
          createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
        },
        {
          ordinal: 2, turnId: 'trn_new', kind: 'message.completed',
          payload: { messageId: 'm_new', text: 'Latest *answer*' },
          createdAt: '2026-01-01T00:00:03.000Z', updatedAt: '2026-01-01T00:00:03.000Z',
        },
      ],
      requests: [],
      hasMore: false,
    })
    await mountPane()
    const assistantRows = [...(container?.querySelectorAll('.chat-assistant') ?? [])]
    expect(assistantRows).toHaveLength(2)
    const oldActions = assistantRows[0]?.querySelector('.chat-message-actions')
    const newActions = assistantRows[1]?.querySelector('.chat-message-actions')
    expect(oldActions?.classList.contains('is-hover-only')).toBe(true)
    expect(newActions?.classList.contains('is-hover-only')).toBe(false)
    expect(assistantRows[1]?.querySelector('.chat-message-time')).not.toBeNull()
    expect(
      assistantRows[1]?.querySelector('button[aria-label="Scroll this message to top"]'),
    ).not.toBeNull()

    const copy = assistantRows[1]?.querySelector<HTMLButtonElement>('.chat-copy-button')
    expect(copy?.getAttribute('aria-label')).toBe('Copy message')
    await act(async () => { click(copy) })
    await flush()
    expect(writeText).toHaveBeenCalledWith('Latest *answer*')
    expect(copy?.getAttribute('aria-label')).toBe('Copied')
    expect(copy?.classList.contains('is-copied')).toBe(true)

    const oldCopy = assistantRows[0]?.querySelector<HTMLButtonElement>('.chat-copy-button')
    await act(async () => { click(oldCopy) })
    await flush()
    expect(writeText).toHaveBeenCalledWith('Older **answer**')
  })

  it('shows user copy and timestamp on hover and Sending… while a prompt is pending', async () => {
    const writeText = vi.fn(async () => true)
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { platform: 'linux', clipboard: { writeText } },
    })
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_1', state: 'completed', prompt: 'Fix the rule',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [],
      requests: [],
      hasMore: false,
    })
    let resolvePrompt: (value: { turnId: string }) => void = () => undefined
    chatApi.promptSession.mockReturnValue(new Promise((resolve) => {
      resolvePrompt = resolve
    }))
    await mountPane()
    const userRow = container?.querySelector('.chat-user')
    const meta = userRow?.querySelector('.chat-user-meta')
    expect(meta?.classList.contains('is-hover-only')).toBe(true)
    expect(meta?.querySelector('.chat-message-time')).not.toBeNull()
    const copy = meta?.querySelector<HTMLButtonElement>('.chat-copy-button')
    expect(copy?.getAttribute('aria-label')).toBe('Copy message')
    await act(async () => { click(copy) })
    await flush()
    expect(writeText).toHaveBeenCalledWith('Fix the rule')

    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => { setText(textarea, 'queued while sending') })
    await act(async () => { keydown(textarea, { key: 'Enter' }) })
    await flush()
    const pending = container?.querySelector('.chat-user.chat-pending')
    expect(pending?.querySelector('.chat-user-meta.is-sending')?.textContent).toContain('Sending…')
    expect(pending?.querySelector('.chat-message-time')).toBeNull()
    expect(pending?.querySelector('.chat-copy-button.is-hover-only')).not.toBeNull()

    await act(async () => { resolvePrompt({ turnId: 'trn_pending' }) })
    await flush()
    await flush()
    expect(container?.querySelector('.chat-user.chat-pending')).toBeNull()
    const accepted = [...(container?.querySelectorAll('.chat-user') ?? [])].at(-1)
    expect(accepted?.querySelector('.chat-user-meta.is-hover-only')).not.toBeNull()
    expect(accepted?.querySelector('.chat-message-time')).not.toBeNull()
  })

  it('adds copy and wrap controls to fenced code blocks', async () => {
    const writeText = vi.fn(async () => true)
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { platform: 'linux', clipboard: { writeText } },
    })
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_code', state: 'completed', prompt: 'Show code',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_code', kind: 'message.completed',
        payload: {
          messageId: 'm_code',
          text: 'Run:\n\n```ts\nconst a = 1\nconst b = 2\n```\n\nDone.',
        },
        createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
    })
    await mountPane()
    const block = container?.querySelector('.chat-code-block')
    expect(block?.querySelector('.chat-code-language')?.textContent).toBe('TypeScript')
    const wrap = block?.querySelector<HTMLButtonElement>('.chat-code-wrap-button')
    expect(wrap?.getAttribute('aria-pressed')).toBe('false')
    expect(wrap?.getAttribute('aria-label')).toBe('Wrap lines')
    await act(async () => { click(wrap) })
    expect(block?.classList.contains('is-wrapped')).toBe(true)
    expect(wrap?.getAttribute('aria-pressed')).toBe('true')
    expect(wrap?.getAttribute('aria-label')).toBe('Disable line wrap')
    const copy = block?.querySelector<HTMLButtonElement>('.chat-copy-button')
    expect(copy?.getAttribute('aria-label')).toBe('Copy code')
    await act(async () => { click(copy) })
    await flush()
    expect(writeText).toHaveBeenCalledWith('const a = 1\nconst b = 2\n')
    expect(copy?.getAttribute('aria-label')).toBe('Copied')
  })

  it('gives plain code blocks the same header and wrap/copy controls', async () => {
    const writeText = vi.fn(async () => true)
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { platform: 'linux', clipboard: { writeText } },
    })
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_plain_code', state: 'completed', prompt: 'Show a plain block',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_plain_code', kind: 'message.completed',
        payload: {
          messageId: 'm_plain_code',
          text: 'Plain output:\n\n```\nplain = 1\nvalue = 2\n```',
        },
        createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
    })
    await mountPane()
    const block = container?.querySelector('.chat-code-block')
    expect(block?.classList.contains('chat-code-block-bare')).toBe(true)
    expect(block?.querySelector('.chat-code-head')).not.toBeNull()
    expect(block?.querySelector('.chat-code-language')?.textContent).toBe('Code')
    expect(block?.querySelector('.chat-code-actions-floating')).toBeNull()
    const actions = block?.querySelector('.chat-code-actions')
    expect(actions?.querySelectorAll('button')).toHaveLength(2)
    const wrap = block?.querySelector<HTMLButtonElement>('.chat-code-wrap-button')
    const copy = block?.querySelector<HTMLButtonElement>('.chat-copy-button')
    expect(wrap?.getAttribute('aria-label')).toBe('Wrap lines')
    expect(copy?.getAttribute('aria-label')).toBe('Copy code')
    await act(async () => { click(wrap) })
    expect(block?.classList.contains('is-wrapped')).toBe(true)
    expect(wrap?.getAttribute('aria-label')).toBe('Disable line wrap')
    await act(async () => { click(copy) })
    await flush()
    expect(writeText).toHaveBeenCalledWith('plain = 1\nvalue = 2\n')
  })

  it('offers copy link, code, and message actions from the transcript context menu', async () => {
    const writeText = vi.fn(async () => true)
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { platform: 'linux', clipboard: { writeText } },
    })
    const markdown = 'See [docs](https://example.com/docs).\n\n```js\nconst x = 1\n```\n\nMore text.'
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_menu', state: 'completed', prompt: 'Explain',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_menu', kind: 'message.completed',
        payload: { messageId: 'm_menu', text: markdown },
        createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
    })
    await mountPane()
    const menuItems = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const rightClick = async (target: Element | null, x = 20, y = 30): Promise<void> => {
      await act(async () => {
        target?.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, clientX: x, clientY: y,
        }))
      })
      await flush()
    }
    const clickItem = async (label: string): Promise<void> => {
      const item = menuItems().find((entry) => entry.textContent?.includes(label))
      expect(item).toBeDefined()
      await act(async () => { click(item) })
      await flush()
    }

    const link = container?.querySelector('.chat-markdown a')
    await rightClick(link)
    expect(menuItems().map((entry) => entry.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Copy link'), expect.stringContaining('Copy message')]),
    )
    await clickItem('Copy link')
    expect(writeText).toHaveBeenLastCalledWith('https://example.com/docs')

    await rightClick(container?.querySelector('.chat-code-block pre'))
    expect(menuItems().map((entry) => entry.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Copy code'), expect.stringContaining('Copy message')]),
    )
    await clickItem('Copy code')
    expect(writeText).toHaveBeenLastCalledWith('const x = 1\n')

    await rightClick(container?.querySelector('.chat-markdown p:last-of-type'))
    await clickItem('Copy message')
    expect(writeText).toHaveBeenLastCalledWith(markdown)
  })

  it('quotes a prose selection from the selection popover into the composer', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_quote', state: 'completed', prompt: 'Explain',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_quote', kind: 'message.completed',
        payload: { messageId: 'm_quote', text: 'The shipping rule is **fixed**.' },
        createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
    })
    await mountPane()
    const paragraph = container?.querySelector('.chat-assistant .chat-markdown p')
    expect(paragraph).not.toBeNull()
    const range = document.createRange()
    range.selectNodeContents(paragraph!)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    await act(async () => {
      document.dispatchEvent(new Event('selectionchange'))
      paragraph?.dispatchEvent(new MouseEvent('mouseup', {
        bubbles: true, button: 0, clientX: 120, clientY: 80, detail: 1,
      }))
    })
    await flush()
    const quoteButton = container?.querySelector<HTMLButtonElement>('.chat-selection-quote')
    expect(quoteButton).not.toBeNull()
    expect(quoteButton?.textContent).toContain('Add to chat')
    expect(quoteButton?.style.transformOrigin).toContain('px 0px')
    await act(async () => { click(quoteButton) })
    await flush()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea.value).toBe('> The shipping rule is fixed.\n\n')
  })

  it('adds selected assistant prose to the composer from the context menu', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_quote_menu', state: 'completed', prompt: 'Explain',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_quote_menu', kind: 'message.completed',
        payload: { messageId: 'm_quote_menu', text: 'A quotable paragraph.' },
        createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
    })
    await mountPane()
    const paragraph = container?.querySelector('.chat-assistant .chat-markdown p')
    const range = document.createRange()
    range.selectNodeContents(paragraph!)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    await act(async () => {
      document.dispatchEvent(new Event('selectionchange'))
      paragraph?.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: 30, clientY: 40,
      }))
    })
    await flush()
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((entry) => entry.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Add to chat'), expect.stringContaining('Copy message')]),
    )
    const add = items.find((entry) => entry.textContent?.includes('Add to chat'))
    await act(async () => { click(add) })
    await flush()
    const textarea = container?.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea.value).toBe('> A quotable paragraph.\n\n')
  })

  it('shows the Session activity pill and monitoring note without mixing in worker state', async () => {
    sessionApi.getSession.mockResolvedValue({
      session: {
        ...session,
        activity: {
          state: 'working',
          workingMode: 'monitoring',
          toolName: null,
          unread: false,
          outcome: null,
          since: Date.now() - 2_000,
          source: 'hook',
          prompt: null,
          message: null,
          attentionKind: null,
          subagents: [],
        },
      },
    })
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_monitor', state: 'streaming', prompt: 'Watch',
        startedAt: new Date().toISOString(),
      }],
      items: [{
        ordinal: 1, turnId: 'trn_monitor', kind: 'background_task.updated',
        payload: {
          id: 'task_watch', taskId: 'task_watch', kind: 'monitor', label: 'watch files',
          state: 'monitoring', startedAt: Date.now() - 2_000, backgrounded: true,
        },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [],
      hasMore: false,
    })
    await mountPane({
      translate: (key: string, vars?: Record<string, string | number>) =>
        key.replace(/\{(\w+)\}/g, (match, name: string) =>
          vars?.[name] === undefined ? match : String(vars[name])),
    })
    const header = container?.querySelector('[data-chat-session-header]')
    expect(header?.textContent).toContain('Fix the rule')
    const pill = header?.querySelector('[data-chat-session-activity]')
    expect(pill?.getAttribute('data-tone')).toBe('working')
    expect(pill?.textContent).toContain('Working')
    expect(header?.querySelector('[data-chat-activity-note]')?.textContent)
      .toContain('1 background task monitoring')
    expect(header?.textContent).not.toContain('Needs you')
  })

  it('shows a waiting turn status line and stops the active turn from it', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_wait', state: 'streaming', prompt: 'Run checks',
        startedAt: new Date().toISOString(),
      }],
      items: [],
      requests: [{
        requestId: 'req_wait', turnId: 'trn_wait', kind: 'permission', state: 'pending',
        payload: { title: 'Run integration tests?', command: 'pnpm test' },
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
      hasMore: false,
    })
    await mountPane()
    const status = container?.querySelector('[data-chat-turn-status="trn_wait"]')
    expect(status?.textContent).toContain('Waiting for approval')
    expect(container?.querySelectorAll('button[aria-label="Stop"]')).toHaveLength(1)
    const stop = container?.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')
    await act(async () => { click(stop) })
    await flush()
    expect(chatApi.cancelChatTurn).toHaveBeenCalledWith('hst_1', 'ses_chat', 'trn_wait')
    expect(container?.querySelector('.chat-composer-card button[aria-label="Stop"]')).toBeNull()
  })

  it('renders the context usage ring only from real used and window tokens', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_usage', state: 'completed', prompt: 'Check context',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
        usage: { last: { totalTokens: 16_000 }, modelContextWindow: 200_000 },
      }],
      items: [], requests: [], hasMore: false,
    })
    await mountPane({
      translate: (key: string, vars?: Record<string, string | number>) =>
        key.replace(/\{(\w+)\}/g, (match, name: string) =>
          vars?.[name] === undefined ? match : String(vars[name])),
    })
    const ring = container?.querySelector('.chat-context-usage')
    expect(ring?.getAttribute('data-chat-context-usage')).toBe('8.0')
    expect(ring?.getAttribute('aria-label')).toBe('Context 8% used · 16k / 200k tokens')
    expect(ring?.textContent).toContain('8%')
  })

  it('omits the context usage ring when no real window data exists', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_usage_none', state: 'completed', prompt: 'No usage',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
        usage: { input_tokens: 10, output_tokens: 2 },
      }],
      items: [], requests: [], hasMore: false,
    })
    await mountPane()
    expect(container?.querySelector('.chat-context-usage')).toBeNull()
  })

  it('keeps Send now disabled while busy and offers Steer when the harness supports it', async () => {
    harnessCapabilities({ chatSteer: true })
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_busy', state: 'streaming', prompt: 'Working',
        startedAt: new Date().toISOString(),
      }],
      items: [], requests: [], hasMore: false,
    })
    chatApi.listChatQueue.mockResolvedValue({
      queue: [{ queueId: 'que_busy', position: 1, text: 'queued next', createdAt: '2026-01-01T00:00:00.000Z' }],
    })
    await mountPane()
    const buttons = [...(container?.querySelectorAll<HTMLButtonElement>('.chat-queue button') ?? [])]
    const steer = buttons.find((button) => button.textContent === 'Steer')
    const sendNow = buttons.find((button) => button.textContent === 'Send now')
    expect(steer?.disabled).toBe(false)
    expect(sendNow?.disabled).toBe(true)
    expect(sendNow?.getAttribute('title')).toContain('Stop or wait for the current turn')
    expect(container?.querySelector('.chat-queue-count')?.textContent).toBe('1')
    expect(container?.querySelector('.chat-queue-meta')?.textContent)
      .toContain('Session is busy')
  })

  it('expands a subagent card inline while keeping the full transcript action', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_sub', state: 'completed', prompt: 'Delegate',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_sub', kind: 'subagent.updated',
        payload: {
          id: 'agent_sub', groupId: 'trn_sub', label: 'Explore', state: 'working',
          prompt: 'Find the dock order', lastMessage: 'Dock order found',
          startedAt: Date.now() - 2_000, totalTokens: 18_000, taskId: 'task_sub',
        },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [], hasMore: false,
    })
    await mountPane({
      translate: (key: string, vars?: Record<string, string | number>) =>
        key.replace(/\{(\w+)\}/g, (match, name: string) =>
          vars?.[name] === undefined ? match : String(vars[name])),
    })
    const row = container?.querySelector('.chat-subagent-row[data-chat-subagent-id="agent_sub"]')
    const toggle = row?.querySelector<HTMLButtonElement>('.chat-subagent-toggle')
    const inline = row?.querySelector<HTMLElement>('[data-chat-subagent-detail="agent_sub"]')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(inline?.hidden).toBe(true)
    expect(row?.textContent).toContain('18k tokens')
    expect(row?.querySelector('.chat-subagent-open')).not.toBeNull()
    await act(async () => { click(toggle) })
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    expect(toggle?.classList.contains('is-open')).toBe(true)
    expect(inline?.hidden).toBe(false)
    expect(inline?.textContent).toContain('Find the dock order')
    expect(inline?.textContent).toContain('Dock order found')
  })

  it('stops a background task from its transcript row and syncs the dock', async () => {
    const startedAt = Date.now() - 5_000
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_task_stop', state: 'completed', prompt: 'Watch',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [{
        ordinal: 1, turnId: 'trn_task_stop', kind: 'background_task.updated',
        payload: {
          id: 'task_row', taskId: 'task_row', kind: 'monitor', label: 'watch release',
          state: 'monitoring', startedAt, backgrounded: true,
        },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [], hasMore: false, supportsTaskStop: true,
    })
    await mountPane({
      translate: (key: string, vars?: Record<string, string | number>) =>
        key.replace(/\{(\w+)\}/g, (match, name: string) =>
          vars?.[name] === undefined ? match : String(vars[name])),
    })
    const row = container?.querySelector('.chat-task-row[data-chat-task-id="task_row"]')
    const stop = row?.querySelector<HTMLButtonElement>('.chat-task-row-stop')
    expect(stop).not.toBeNull()
    await act(async () => { click(stop) })
    await flush()
    expect(chatApi.stopBackgroundTask).toHaveBeenCalledWith('hst_1', 'ses_chat', 'task_row')
    await act(async () => {
      dispatchChatEvents('hst_1', [{
        sessionId: 'ses_chat', turnId: 'trn_task_stop', ordinal: 1, type: 'background_task.updated',
        data: {
          id: 'task_row', taskId: 'task_row', kind: 'monitor', label: 'watch release',
          state: 'done', startedAt, settledAt: startedAt + 2_000,
        },
      }])
    })
    await flush()
    const settledRow = container?.querySelector('.chat-task-row[data-chat-task-id="task_row"]')
    expect(settledRow?.getAttribute('data-chat-task-state')).toBe('done')
    expect(settledRow?.querySelector('.chat-task-row-stop')).toBeNull()
    expect(container?.querySelector('.chat-task-dock')?.textContent).toContain('1 done')
  })

  it('expands one file at a time in the turn diff rollup and shows overflow files', async () => {
    const items = Array.from({ length: 6 }, (_, index) => ({
      ordinal: index + 1,
      turnId: 'trn_files',
      kind: 'file.changed',
      payload: {
        toolCallId: `file_${String(index)}`,
        path: `src/file-${String(index)}.ts`,
        diff: `-old${String(index)}\n+new${String(index)}`,
        additions: 1,
        deletions: 1,
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }))
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_files', state: 'completed', prompt: 'Edit files',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items, requests: [], hasMore: false,
    })
    await mountPane({
      translate: (key: string, vars?: Record<string, string | number>) =>
        key.replace(/\{(\w+)\}/g, (match, name: string) =>
          vars?.[name] === undefined ? match : String(vars[name])),
    })
    const rollup = container?.querySelector('.chat-turn-diff')
    expect(rollup?.textContent).toContain('6 changed files')
    expect(rollup?.querySelectorAll('.chat-turn-diff-file')).toHaveLength(5)
    const first = rollup?.querySelector<HTMLElement>('.chat-turn-diff-file')
    const firstToggle = first?.querySelector<HTMLButtonElement>('.chat-turn-diff-row')
    expect(first?.querySelector('.chat-diff-line')).toBeNull()
    expect(firstToggle?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { click(firstToggle) })
    expect(firstToggle?.getAttribute('aria-expanded')).toBe('true')
    expect(first?.querySelector('.chat-diff-line.add')?.textContent).toContain('new0')
    const files = rollup?.querySelectorAll<HTMLElement>('.chat-turn-diff-file')
    expect(files?.[1]?.querySelector('.chat-diff-line')).toBeNull()
    const more = [...(rollup?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent?.includes('Show 1 more'))
    await act(async () => { click(more) })
    expect(rollup?.querySelectorAll('.chat-turn-diff-file')).toHaveLength(6)
  })

  it('shows transcript file paths relative to the workspace root', async () => {
    const root = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'
    const longRaw = `${root}/shared/session/chat/transcript/rows/ChatFileRow.tsx`
    const outsideRaw = '/home/olive/Desktop/notes/plan.md'
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_paths', state: 'completed', prompt: 'Edit',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [
        {
          ordinal: 1, turnId: 'trn_paths', kind: 'file.changed',
          payload: {
            toolCallId: 'file_abs', path: longRaw,
            diff: '-old\n+new', additions: 1, deletions: 1,
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ordinal: 2, turnId: 'trn_paths', kind: 'file.changed',
          payload: {
            toolCallId: 'file_outside', path: outsideRaw,
            diff: '-a\n+b', additions: 1, deletions: 1,
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      requests: [], hasMore: false,
    })
    await mountPane({ workspaceRoot: root })
    const rollup = container?.querySelector('.chat-turn-diff')
    expect(rollup?.textContent).toContain('shared/session/chat/transcript/rows/ChatFileRow.tsx')
    expect(rollup?.textContent).not.toContain('/home/olive')
    const rows = [...(rollup?.querySelectorAll<HTMLElement>('.chat-turn-diff-file') ?? [])]
    expect(rows[0]?.getAttribute('data-turn-diff-path')).toBe(longRaw)
    expect(rows[0]?.querySelector('.chat-path-dir')?.textContent).toBe('shared/session/chat/transcript/rows/')
    expect(rows[0]?.querySelector('.chat-path-name')?.textContent).toBe('ChatFileRow.tsx')
    expect(rows[0]?.querySelector('.file-path')?.getAttribute('title')).toBe(
      `shared/session/chat/transcript/rows/ChatFileRow.tsx\n${longRaw}`,
    )
    expect(rows[1]?.querySelector('.chat-path-name')?.textContent).toBe('plan.md')
    expect(rows[1]?.querySelector('.chat-path-outside')?.textContent).toBe('outside')
    expect(rows[1]?.querySelector('.file-path')?.getAttribute('title')).toContain(outsideRaw)
  })

  it('shows path-like tool targets relative to the workspace root in an active turn', async () => {
    const root = '/home/olive/.icode/worktrees/f0914a6e/repo_af0d/wt_2de'
    const raw = `${root}/src/active.ts`
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_tool_paths', state: 'streaming', prompt: 'Read',
        startedAt: new Date().toISOString(),
      }],
      items: [{
        ordinal: 1, turnId: 'trn_tool_paths', kind: 'tool.started',
        payload: { toolCallId: 'read_1', name: 'Read', input: { file_path: raw } },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [], hasMore: false,
    })
    await mountPane({ workspaceRoot: root })
    const toolsSummary = container?.querySelector('.chat-tools-summary')
    expect(toolsSummary?.textContent).toContain('Reading 1 file')
    await act(async () => { click(toolsSummary) })
    await flush()
    const target = container?.querySelector<HTMLElement>('.chat-tool-target.chat-path')
    expect(target?.querySelector('.chat-path-dir')?.textContent).toBe('src/')
    expect(target?.querySelector('.chat-path-name')?.textContent).toBe('active.ts')
    expect(target?.getAttribute('data-raw-path')).toBe(raw)
    expect(target?.getAttribute('title')).toBe(`src/active.ts\n${raw}`)
    expect(container?.textContent).not.toContain('/home/olive')
  })

  it('collapses an active edit diff card by default and toggles its chevron', async () => {
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_live_edit', state: 'streaming', prompt: 'Edit',
        startedAt: new Date().toISOString(),
      }],
      items: [{
        ordinal: 1, turnId: 'trn_live_edit', kind: 'file.changed',
        payload: {
          toolCallId: 'file_live', path: 'src/a.ts',
          diff: '-old\n+new', additions: 1, deletions: 1,
        },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      requests: [], hasMore: false,
    })
    await mountPane({
      translate: (key: string, vars?: Record<string, string | number>) =>
        key.replace(/\{(\w+)\}/g, (match, name: string) =>
          vars?.[name] === undefined ? match : String(vars[name])),
    })
    const card = container?.querySelector('.chat-file')
    const toggle = card?.querySelector<HTMLButtonElement>('.chat-file-head')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(card?.querySelector('.chat-diff-line')).toBeNull()
    await act(async () => { click(toggle) })
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    expect(card?.querySelector('.chat-diff-line.add')?.textContent).toContain('new')
    expect(card?.querySelector('.chat-diff-line.del')?.textContent).toContain('old')
  })

  it('cancels an active voice recording and releases tracks when opening the subagent view', async () => {
    const startedAt = Date.now() - 1_000
    chatApi.getChatHistory.mockResolvedValue({
      turns: [{
        turnId: 'trn_voice', state: 'completed', prompt: 'Delegate',
        startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
      }],
      items: [
        {
          ordinal: 1, turnId: 'trn_voice', kind: 'message.completed',
          payload: { messageId: 'm_v1', text: 'Delegating work' },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          ordinal: 2, turnId: 'trn_voice', kind: 'subagent.updated',
          payload: {
            id: 'agent_voice', groupId: 'trn_voice', label: 'Audit', state: 'working',
            prompt: 'Inspect auth', startedAt, taskId: 'task_voice',
          },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      requests: [],
      hasMore: false,
      supportsTaskStop: true,
    })
    chatApi.getSubagentChatHistory.mockResolvedValue({
      hasMore: false,
      items: [{
        ordinal: 10, turnId: 'trn_voice', kind: 'message.completed', agentId: 'agent_voice',
        payload: { messageId: 'cm_voice', text: 'Found the auth bug' },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    const voice = createVoiceTestHarness({
      bridge: createFakeBridge(makeVoiceModelStatus({ phase: 'ready', bytes: 4096 })),
    })
    await voice.ready
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(
        VoiceProvider,
        {
          controller: voice.controller,
          children: createElement(ChatSessionPane, {
            hostId: 'hst_1',
            sessionId: 'ses_chat',
            title: 'Fix the rule',
            visible: true,
            isAdmin: false,
            labels,
            translate: (key: string) => key,
            onAction: () => undefined,
          }),
        },
      ))
    })
    await flush()
    await flush()

    const mic = container.querySelector<HTMLButtonElement>('[data-composer-voice-button]')
    expect(mic).not.toBeNull()
    await act(async () => { click(mic) })
    await waitForCondition(() => container?.textContent?.includes('Recording…') === true)
    expect(voice.media.allTracks.some((track) => !track.stopped)).toBe(true)
    expect(voice.controller.getActiveOwner()).toBe('composer')

    await act(async () => { click(container?.querySelector('.chat-subagent-group-summary')) })
    await flush()
    const openAudit = container?.querySelector(
      '.chat-subagent-row[data-chat-subagent-id="agent_voice"] .chat-subagent-open',
    )
    expect(openAudit).not.toBeNull()
    await act(async () => { click(openAudit) })
    await flush()
    await flush()

    expect(container?.querySelector<HTMLElement>('.chat-main-pane')?.hidden).toBe(true)
    expect(container?.querySelector('textarea')).toBeNull()
    expect(container?.textContent).not.toContain('Recording…')
    expect(voice.media.allTracks.every((track) => track.stopped)).toBe(true)
    expect(voice.audio.closedContexts).toBeGreaterThan(0)
    expect(voice.engine.requests).toHaveLength(0)
    expect(voice.controller.getActiveOwner()).toBeNull()
    expect(chatApi.promptSession).not.toHaveBeenCalled()
    voice.controller.dispose()
  })

})
