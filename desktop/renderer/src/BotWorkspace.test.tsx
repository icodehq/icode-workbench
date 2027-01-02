import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import type { Bot } from '@shared/client/types/bot'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import type { BotWorker } from '@shared/client/types/worker'

const api = vi.hoisted(() => ({
  ensureBotHomeChat: vi.fn(),
  startFreshBotChat: vi.fn(),
  listBotWorkers: vi.fn(),
  stopBotWorker: vi.fn(),
  cleanupBotWorker: vi.fn(),
  getWorktree: vi.fn(),
}))

vi.mock('@shared/client/api/bots', () => ({
  ensureBotHomeChat: api.ensureBotHomeChat,
  startFreshBotChat: api.startFreshBotChat,
}))
vi.mock('@shared/client/api/workers', () => ({
  listBotWorkers: api.listBotWorkers,
  stopBotWorker: api.stopBotWorker,
  cleanupBotWorker: api.cleanupBotWorker,
}))
vi.mock('@shared/client/api/worktrees', () => ({ getWorktree: api.getWorktree }))
vi.mock('@shared/session/chat/ChatSessionPane', async () => {
  const { createElement } = await import('react')
  return {
    ChatSessionPane: ({ containerDock }: { containerDock?: ReactNode }) =>
      createElement('div', { 'data-test-chat-pane': '' }, containerDock),
  }
})
vi.mock('@shared/workbench/RightSidebar', async () => {
  const { createElement } = await import('react')
  return {
    RightSidebar: ({ active, content }: { active: string | null; content: Record<string, ReactNode> }) =>
      createElement('div', { 'data-test-right-sidebar': '' }, active === null ? null : content[active]),
  }
})
vi.mock('./bot/BotFileViewer', () => ({ BotFileViewer: () => null }))
vi.mock('./bot/BotFilesPanel', async () => {
  const { createElement } = await import('react')
  return {
    BotFilesPanel: ({ onOpenFile }: { onOpenFile: (path: string) => void }) =>
      createElement('button', {
        type: 'button',
        'data-test-open-file': '',
        onClick: () => onOpenFile('notes/plan.md'),
      }, 'plan.md'),
  }
})
vi.mock('@shared/workbench/actions/RemoveWorktreeDialog', () => ({ RemoveWorktreeDialog: () => null }))

import { BotWorkspace } from './BotWorkspace'
import { BOT_WORKSPACE_STATE_STORAGE_KEY } from './bot-workspace-state'
import { setLocale } from './i18n'

let root: Root | null = null
let container: HTMLDivElement | null = null

const host: Host = {
  id: 'hst_1', name: 'Host', online: true, platform: 'linux', arch: 'amd64',
  version: 'test', revoked: false, lastSeenAt: null,
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot_nova', name: 'Nova', role: 'Chief of Staff', avatarShape: 'orb', avatarColor: 'ink',
    harness: 'antigravity', providerId: '', permissionMode: 'ask', model: '', instructions: '',
    workspacePath: '/data/bots/bot_nova', workspaceManaged: true,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function makeSession(harnessId: string, id = 'ses_home'): Session {
  return {
    id, worktreeId: '', botId: 'bot_nova', botHome: true, archived: false,
    title: 'Nova', kind: 'chat', harness: harnessId, providerId: '', permissionMode: 'ask',
    state: 'live', exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

function makeWorker(overrides: Partial<BotWorker> = {}): BotWorker {
  return {
    id: 'wrk_1', botHostId: 'hst_1', botId: 'bot_nova', botChatId: 'ses_home',
    hostId: 'hst_1', hostName: 'Host', hostOnline: true, repoId: 'repo_1', repoName: 'iCode',
    title: 'Fix login', prompt: 'Fix it.', status: 'running',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function chatWithActivity(state: 'idle' | 'working' | 'waiting'): Session {
  return {
    ...makeSession('claude'),
    activity: {
      state, toolName: null, unread: false, outcome: null, since: 100, source: 'hook',
      prompt: null, message: null, attentionKind: state === 'waiting' ? 'permission' : null,
      subagents: [],
    },
  }
}

async function renderWorkspace(options: {
  bot?: Bot
  chats?: Session[]
  workers?: BotWorker[]
  onOpenSettings?: () => void
} = {}) {
  const bot = options.bot ?? makeBot({ harness: 'claude' })
  const chats = options.chats ?? [makeSession('claude')]
  const onChatsChanged = vi.fn()
  const onSessionUpdated = vi.fn()
  const onWorkersChanged = vi.fn()
  const onOpenSettings = options.onOpenSettings ?? vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotWorkspace, {
      host,
      bot,
      chats,
      workers: options.workers ?? [],
      onChatsChanged,
      onSessionUpdated,
      onWorkersChanged,
      onOpenWorker: vi.fn().mockResolvedValue(undefined),
      localHostId: 'hst_1',
      onOpenSettings,
    }))
  })
  await flush()
  return { container, chats, onChatsChanged, onSessionUpdated, onOpenSettings }
}

async function clickButton(text: string, scope: ParentNode = document): Promise<void> {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
    .find((entry) => entry.textContent?.trim() === text)
  if (button === undefined) throw new Error(`button not found: ${text}`)
  await act(async () => { button.click() })
}

async function clickLabel(label: string, scope: ParentNode = document): Promise<void> {
  const button = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (button === null) throw new Error(`button not found: ${label}`)
  await act(async () => { button.click() })
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

beforeEach(() => {
  window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
  setLocale('en')
  api.ensureBotHomeChat.mockReset()
  api.startFreshBotChat.mockReset()
  api.listBotWorkers.mockReset().mockResolvedValue({ workers: [] })
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

describe('BotWorkspace harness display and repair', () => {
  it('shows the chat agent from the session and repairs a mismatch', async () => {
    const bot = makeBot({ harness: 'antigravity' })
    const chat = makeSession('claude')
    api.ensureBotHomeChat.mockResolvedValue({ session: chat, warnings: null })
    const repaired = makeSession('antigravity', 'ses_repaired')
    api.startFreshBotChat.mockResolvedValue({ session: repaired, warnings: null })
    const { container: rootEl, onChatsChanged, onSessionUpdated } = await renderWorkspace({
      bot, chats: [chat],
    })
    expect(rootEl.querySelector('[aria-label="Current chat agent: Claude Code"]')).not.toBeNull()
    expect(rootEl.textContent).toContain(
      'This chat is still using Claude Code, but the Bot agent is set to Antigravity.',
    )

    await clickButton('Start a new chat with Antigravity', rootEl)
    expect(dialog()?.textContent).toContain('Start a new chat with Antigravity?')
    expect(dialog()?.textContent).toContain('Existing group chat seats keep their current agent.')
    await clickButton('Start new chat', dialog()!)
    await flush()

    expect(api.startFreshBotChat).toHaveBeenCalledWith('hst_1', 'bot_nova')
    expect(onChatsChanged).toHaveBeenCalledWith('hst_1', 'bot_nova', [repaired])
    expect(onSessionUpdated).toHaveBeenCalledWith('hst_1', 'bot_nova', repaired)
    expect(rootEl.textContent).not.toContain('still using Claude Code')
    expect(rootEl.querySelector('[aria-label="Current chat agent: Antigravity"]')).not.toBeNull()
  })

  it('guides stale-provider repair failures to Bot settings', async () => {
    const bot = makeBot({ harness: 'antigravity', providerId: 'prov_claude' })
    const chat = makeSession('claude')
    api.ensureBotHomeChat.mockResolvedValue({ session: chat, warnings: null })
    api.startFreshBotChat.mockRejectedValue(new ApiError(
      400, 'provider_invalid',
      'provider "prov_claude" does not match agent "antigravity"; choose a matching provider in Bot settings',
    ))
    const onOpenSettings = vi.fn()
    const { container: rootEl } = await renderWorkspace({ bot, chats: [chat], onOpenSettings })
    await clickButton('Start a new chat with Antigravity', rootEl)
    await clickButton('Start new chat', dialog()!)
    await flush()
    expect(dialog()?.textContent).toContain('does not match agent')
    expect(dialog()?.textContent).toContain('Open Bot settings')
    await clickButton('Open Bot settings', dialog()!)
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
  })

  it('keeps Start fresh working when the harness already matches', async () => {
    const bot = makeBot({ harness: 'claude' })
    const chat = makeSession('claude')
    api.ensureBotHomeChat.mockResolvedValue({ session: chat, warnings: null })
    const fresh = makeSession('claude', 'ses_fresh')
    api.startFreshBotChat.mockResolvedValue({ session: fresh, warnings: null })
    const { container: rootEl, onChatsChanged } = await renderWorkspace({ bot, chats: [chat] })
    expect(rootEl.textContent).not.toContain('still using')
    await clickLabel('More actions', rootEl)
    const menuItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((entry) => entry.textContent?.trim() === 'Start fresh…')
    expect(menuItem).toBeDefined()
    await act(async () => { menuItem?.click() })
    expect(dialog()?.textContent).toContain('A new conversation will start.')
    await clickButton('Start fresh', dialog()!)
    await flush()
    expect(api.startFreshBotChat).toHaveBeenCalledWith('hst_1', 'bot_nova')
    expect(onChatsChanged).toHaveBeenCalledWith('hst_1', 'bot_nova', [fresh])
  })
})

describe('BotWorkspace Bot Chat status badge', () => {
  async function openFileTabAndReadBadge(rootEl: HTMLElement): Promise<HTMLElement | null> {
    await clickButton('Files', rootEl)
    const openFile = rootEl.querySelector<HTMLButtonElement>('[data-test-open-file]')
    if (openFile === null) throw new Error('file entry missing')
    await act(async () => { openFile.click() })
    await flush()
    const homeTab = Array.from(rootEl.querySelectorAll<HTMLElement>('[role="tab"]'))
      .find((tab) => tab.textContent?.includes('Home Chat'))
    if (homeTab === undefined) throw new Error('Home Chat tab missing')
    return homeTab.querySelector<HTMLElement>('[role="img"]')
  }

  it('keeps the Home Chat badge on the Bot Chat state while workers stay in the dock', async () => {
    const chat = chatWithActivity('idle')
    const running = makeWorker({ id: 'wrk_run', title: 'Fix login', status: 'running' })
    const waiting = makeWorker({
      id: 'wrk_wait', title: 'Review PR', status: 'waiting', waitReason: 'permission',
      pendingRequest: {
        requestId: 'req_perm', kind: 'permission',
        payload: { title: 'Run the tests?', description: 'Runs in the worker.', command: 'pnpm test', tool: 'Bash' },
      },
    })
    api.ensureBotHomeChat.mockResolvedValue({ session: chat, warnings: null })
    api.listBotWorkers.mockResolvedValue({ workers: [running, waiting] })
    const { container: rootEl } = await renderWorkspace({ chats: [chat], workers: [running, waiting] })
    expect(rootEl.querySelector('[aria-label="Open worker Fix login · Working"]')).not.toBeNull()
    expect(rootEl.querySelector('[aria-label="Open worker Review PR · Needs permission"]')).not.toBeNull()
    expect(rootEl.textContent).toContain('Worker approval · Bash')

    const badge = await openFileTabAndReadBadge(rootEl)
    expect(badge?.getAttribute('aria-label')).toBe('Idle')
    expect(badge?.getAttribute('title')).toBe('Idle')
  })

  it('shows the Bot Chat own Working and Needs you states in the badge', async () => {
    for (const [state, label] of [['working', 'Working'], ['waiting', 'Needs you']] as const) {
      const chat = chatWithActivity(state)
      api.ensureBotHomeChat.mockResolvedValue({ session: chat, warnings: null })
      api.listBotWorkers.mockResolvedValue({ workers: [] })
      const { container: rootEl } = await renderWorkspace({ chats: [chat] })
      const badge = await openFileTabAndReadBadge(rootEl)
      expect(badge?.getAttribute('aria-label')).toBe(label)
      expect(badge?.getAttribute('title')).toBe(label)
      await act(async () => { root?.unmount() })
      root = null
      container?.remove()
      container = null
      window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
    }
  })
})
