import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '@shared/client/types/bot'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'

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
  const { createElement: h } = await import('react')
  return {
    ChatSessionPane: ({ containerDock }: { containerDock?: ReactNode }) =>
      h('div', { 'data-test-chat-pane': '' }, containerDock),
  }
})
vi.mock('@shared/workbench/RightSidebar', async () => {
  const { createElement: h } = await import('react')
  return {
    RightSidebar: (props: {
      active: string | null
      content: Record<string, ReactNode>
      onSelect: (key: string) => void
      onClose: () => void
    }) => h('aside', { 'data-test-bot-sidebar': props.active ?? 'closed' },
      props.active === null ? null : h('div', null,
        h('button', {
          type: 'button',
          'data-test-sidebar-close': '',
          onClick: props.onClose,
        }, 'close'),
        h('button', {
          type: 'button',
          'data-test-sidebar-select-activity': '',
          onClick: () => props.onSelect('activity'),
        }, 'activity'),
        props.content[props.active] ?? null,
      )),
  }
})
vi.mock('./bot/BotFileViewer', async () => {
  const { createElement: h } = await import('react')
  return {
    BotFileViewer: (props: { path: string; onOpenFile: (path: string) => void }) =>
      h('div', { 'data-test-bot-viewer': props.path },
        h('button', {
          type: 'button',
          'data-test-viewer-open-next': '',
          onClick: () => props.onOpenFile('docs/next.md'),
        }, 'open next'),
      ),
  }
})
vi.mock('./bot/BotFilesPanel', async () => {
  const { createElement: h } = await import('react')
  return {
    BotFilesPanel: (props: { onOpenFile: (path: string) => void }) =>
      h('button', {
        type: 'button',
        'data-test-open-bot-file': '',
        onClick: () => props.onOpenFile('notes/plan.md'),
      }, 'plan.md'),
  }
})
vi.mock('@shared/workbench/actions/RemoveWorktreeDialog', () => ({ RemoveWorktreeDialog: () => null }))

import { BotWorkspace } from './BotWorkspace'
import { setLocale } from './i18n'
import {
  BOT_WORKSPACE_STATE_STORAGE_KEY,
  botWorkspaceStateKey,
  readBotWorkspaceState,
  writeBotWorkspaceState,
} from './bot-workspace-state'

let root: Root | null = null
let container: HTMLDivElement | null = null

const host: Host = {
  id: 'hst_1', name: 'Host', online: true, platform: 'linux', arch: 'amd64',
  version: 'test', revoked: false, lastSeenAt: null,
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot_nova', name: 'Nova', role: 'Chief of Staff', avatarShape: 'orb', avatarColor: 'ink',
    harness: 'claude', providerId: '', permissionMode: 'ask', model: '', instructions: '',
    workspacePath: '/data/bots/bot_nova', workspaceManaged: true,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function makeSession(id = 'ses_home', botId = 'bot_nova'): Session {
  return {
    id, worktreeId: '', botId, botHome: true, archived: false,
    title: 'Nova', kind: 'chat', harness: 'claude', providerId: '', permissionMode: 'ask',
    state: 'live', exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

async function renderWorkspace(options: {
  host?: Host
  bot?: Bot
  chats?: Session[]
} = {}) {
  const workspaceHost = options.host ?? host
  const bot = options.bot ?? makeBot()
  const chats = options.chats ?? [makeSession('ses_home', bot.id)]
  api.ensureBotHomeChat.mockResolvedValue({ session: chats[0], warnings: null })
  api.listBotWorkers.mockResolvedValue({ workers: [] })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotWorkspace, {
      host: workspaceHost,
      bot,
      chats,
      workers: [],
      onChatsChanged: vi.fn(),
      onSessionUpdated: vi.fn(),
      onWorkersChanged: vi.fn(),
      onOpenWorker: vi.fn().mockResolvedValue(undefined),
      localHostId: workspaceHost.id,
    }))
  })
  await flush()
  return container
}

async function click(element: Element | null | undefined): Promise<void> {
  if (element === null || element === undefined) throw new Error('element not found')
  await act(async () => { (element as HTMLElement).click() })
  await flush()
}

function tablist(hostEl: HTMLElement): HTMLElement {
  const list = hostEl.querySelector<HTMLElement>('[role="tablist"][aria-label="Bot workspace tabs"]')
  if (list === null) throw new Error('bot workspace tabs not found')
  return list
}

function tabLabels(hostEl: HTMLElement): string[] {
  return Array.from(tablist(hostEl).querySelectorAll<HTMLElement>('[role="tab"]'))
    .map((tab) => tab.textContent?.trim() ?? '')
}

function headerButton(hostEl: HTMLElement, label: string): HTMLButtonElement {
  const button = hostEl.querySelector<HTMLButtonElement>(`header button[aria-label="${label}"]`)
  if (button === null) throw new Error(`header button not found: ${label}`)
  return button
}

function viewerPath(hostEl: HTMLElement): string | null {
  return hostEl.querySelector<HTMLElement>('[data-test-bot-viewer]')
    ?.getAttribute('data-test-bot-viewer') ?? null
}

function sidebarActive(hostEl: HTMLElement): string | null {
  return hostEl.querySelector<HTMLElement>('[data-test-bot-sidebar]')
    ?.getAttribute('data-test-bot-sidebar') ?? null
}

function storedState(hostId = 'hst_1', botId = 'bot_nova') {
  return readBotWorkspaceState(hostId, botId)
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
  window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
})

describe('BotWorkspace workspace-state restore', () => {
  it('restores open file tabs, the active file and the Files side panel', async () => {
    writeBotWorkspaceState('hst_1', 'bot_nova', {
      fileTabs: { open: ['notes/plan.md', 'notes/checklist.md'], active: 'notes/checklist.md' },
      sidePanel: 'files',
    })
    const hostEl = await renderWorkspace()
    expect(tabLabels(hostEl)).toEqual(['Home Chat', 'plan.md', 'checklist.md'])
    expect(tablist(hostEl).querySelector('[role="tab"][aria-selected="true"]')?.textContent)
      .toContain('checklist.md')
    expect(viewerPath(hostEl)).toBe('notes/checklist.md')
    expect(sidebarActive(hostEl)).toBe('files')
  })

  it('restores the Activity side panel and keeps a closed panel closed', async () => {
    writeBotWorkspaceState('hst_1', 'bot_nova', {
      fileTabs: { open: ['notes/plan.md'], active: null },
      sidePanel: 'activity',
    })
    const hostEl = await renderWorkspace()
    expect(sidebarActive(hostEl)).toBe('activity')
    expect(viewerPath(hostEl)).toBeNull()
    expect(tabLabels(hostEl)).toEqual(['Home Chat', 'plan.md'])

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null
    writeBotWorkspaceState('hst_1', 'bot_nova', {
      fileTabs: { open: ['notes/plan.md'], active: null },
      sidePanel: null,
    })
    const closedEl = await renderWorkspace()
    expect(sidebarActive(closedEl)).toBeNull()
    expect(tabLabels(closedEl)).toEqual(['Home Chat', 'plan.md'])
  })

  it('treats an invalid stored active path as chat and ignores corrupt storage', async () => {
    window.localStorage.setItem(BOT_WORKSPACE_STATE_STORAGE_KEY, JSON.stringify({
      version: 1,
      spaces: {
        [botWorkspaceStateKey('hst_1', 'bot_nova')]: {
          fileTabs: { open: ['notes/plan.md'], active: 'notes/missing.md' },
          sidePanel: 'files',
          updatedAt: 1,
        },
      },
    }))
    const hostEl = await renderWorkspace()
    expect(tabLabels(hostEl)).toEqual(['Home Chat', 'plan.md'])
    expect(viewerPath(hostEl)).toBeNull()
    expect(hostEl.querySelector('[data-test-chat-pane]')).not.toBeNull()
    expect(sidebarActive(hostEl)).toBe('files')

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null
    window.localStorage.setItem(BOT_WORKSPACE_STATE_STORAGE_KEY, '{bad json')
    const corruptEl = await renderWorkspace()
    expect(corruptEl.querySelector('[data-test-chat-pane]')).not.toBeNull()
    expect(sidebarActive(corruptEl)).toBeNull()
    expect(corruptEl.querySelector('[role="tablist"]')).toBeNull()
  })

  it('keeps bots independent and does not leak state to another bot', async () => {
    writeBotWorkspaceState('hst_1', 'bot_nova', {
      fileTabs: { open: ['notes/plan.md'], active: 'notes/plan.md' },
      sidePanel: 'files',
    })
    const novaEl = await renderWorkspace({ bot: makeBot({ id: 'bot_nova' }) })
    expect(tabLabels(novaEl)).toEqual(['Home Chat', 'plan.md'])
    expect(sidebarActive(novaEl)).toBe('files')

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null
    const patchEl = await renderWorkspace({ bot: makeBot({ id: 'bot_patch', name: 'Patch' }) })
    expect(patchEl.querySelector('[role="tablist"]')).toBeNull()
    expect(sidebarActive(patchEl)).toBeNull()
  })

  it('switches restored state when host or bot props change without remounting', async () => {
    writeBotWorkspaceState('hst_1', 'bot_nova', {
      fileTabs: { open: ['nova.md'], active: 'nova.md' },
      sidePanel: 'activity',
    })
    writeBotWorkspaceState('hst_1', 'bot_patch', {
      fileTabs: { open: ['patch.md'], active: null },
      sidePanel: 'files',
    })
    const nova = makeBot({ id: 'bot_nova' })
    const patch = makeBot({ id: 'bot_patch', name: 'Patch' })
    const hostEl = await renderWorkspace({ bot: nova })
    expect(tabLabels(hostEl)).toEqual(['Home Chat', 'nova.md'])
    expect(sidebarActive(hostEl)).toBe('activity')

    await act(async () => {
      root?.render(createElement(BotWorkspace, {
        host,
        bot: patch,
        chats: [makeSession('ses_home', patch.id)],
        workers: [],
        onChatsChanged: vi.fn(),
        onSessionUpdated: vi.fn(),
        onWorkersChanged: vi.fn(),
        onOpenWorker: vi.fn().mockResolvedValue(undefined),
        localHostId: host.id,
      }))
    })
    await flush()
    expect(tabLabels(hostEl)).toEqual(['Home Chat', 'patch.md'])
    expect(sidebarActive(hostEl)).toBe('files')
  })
})

describe('BotWorkspace workspace-state write-back', () => {
  it('persists open, switch, close, chat, and side-panel actions', async () => {
    const hostEl = await renderWorkspace()
    expect(sidebarActive(hostEl)).toBeNull()

    await click(headerButton(hostEl, 'Activity'))
    expect(sidebarActive(hostEl)).toBe('activity')
    expect(storedState().sidePanel).toBe('activity')

    await click(headerButton(hostEl, 'Files'))
    expect(sidebarActive(hostEl)).toBe('files')
    expect(storedState().sidePanel).toBe('files')

    await click(hostEl.querySelector('[data-test-open-bot-file]'))
    expect(storedState().fileTabs).toEqual({
      open: ['notes/plan.md'],
      active: 'notes/plan.md',
    })
    expect(tabLabels(hostEl)).toEqual(['Home Chat', 'plan.md'])
    expect(viewerPath(hostEl)).toBe('notes/plan.md')

    await click(hostEl.querySelector('[data-test-viewer-open-next]'))
    expect(storedState().fileTabs).toEqual({
      open: ['notes/plan.md', 'docs/next.md'],
      active: 'docs/next.md',
    })
    expect(tabLabels(hostEl)).toEqual(['Home Chat', 'plan.md', 'next.md'])

    // Home Chat clears the active file but keeps the tabs.
    await click(tablist(hostEl).querySelector('[role="tab"]'))
    expect(storedState().fileTabs).toEqual({
      open: ['notes/plan.md', 'docs/next.md'],
      active: null,
    })
    expect(viewerPath(hostEl)).toBeNull()
    expect(hostEl.querySelector('[data-test-chat-pane]')).not.toBeNull()

    const planTab = Array.from(tablist(hostEl).querySelectorAll<HTMLElement>('[role="tab"]'))
      .find((tab) => tab.textContent?.includes('plan.md'))
    await click(planTab)
    expect(storedState().fileTabs.active).toBe('notes/plan.md')

    // Closing the active tab falls back to its neighbor and persists.
    await click(hostEl.querySelector('button[aria-label="Close plan.md"]'))
    expect(storedState().fileTabs).toEqual({
      open: ['docs/next.md'],
      active: 'docs/next.md',
    })
    expect(viewerPath(hostEl)).toBe('docs/next.md')

    // Closing the last tab persists an empty open list and returns to chat.
    await click(hostEl.querySelector('button[aria-label="Close next.md"]'))
    expect(storedState().fileTabs).toEqual({ open: [], active: null })
    expect(hostEl.querySelector('[role="tablist"]')).toBeNull()
    expect(hostEl.querySelector('[data-test-chat-pane]')).not.toBeNull()

    // Sidebar header toggle and sidebar close both persist.
    await click(headerButton(hostEl, 'Files'))
    expect(sidebarActive(hostEl)).toBeNull()
    expect(storedState().sidePanel).toBeNull()
    await click(headerButton(hostEl, 'Files'))
    await click(hostEl.querySelector('[data-test-sidebar-close]'))
    expect(sidebarActive(hostEl)).toBeNull()
    expect(storedState().sidePanel).toBeNull()
    await click(headerButton(hostEl, 'Activity'))
    await click(hostEl.querySelector('[data-test-sidebar-select-activity]'))
    expect(storedState().sidePanel).toBe('activity')
  })

  it('restores the same state after unmount and remount', async () => {
    const hostEl = await renderWorkspace()
    await click(headerButton(hostEl, 'Files'))
    await click(hostEl.querySelector('[data-test-open-bot-file]'))
    await click(hostEl.querySelector('[data-test-viewer-open-next]'))
    expect(storedState().fileTabs.active).toBe('docs/next.md')

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null
    const again = await renderWorkspace()
    expect(tabLabels(again)).toEqual(['Home Chat', 'plan.md', 'next.md'])
    expect(tablist(again).querySelector('[role="tab"][aria-selected="true"]')?.textContent)
      .toContain('next.md')
    expect(viewerPath(again)).toBe('docs/next.md')
    expect(sidebarActive(again)).toBe('files')
  })

  it('keeps stored state when the home chat fails to open', async () => {
    writeBotWorkspaceState('hst_1', 'bot_nova', {
      fileTabs: { open: ['notes/plan.md'], active: 'notes/plan.md' },
      sidePanel: 'files',
    })
    api.ensureBotHomeChat.mockRejectedValue(new Error('host offline'))
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(BotWorkspace, {
        host,
        bot: makeBot(),
        chats: [],
        workers: [],
        onChatsChanged: vi.fn(),
        onSessionUpdated: vi.fn(),
        onWorkersChanged: vi.fn(),
        onOpenWorker: vi.fn().mockResolvedValue(undefined),
        localHostId: host.id,
      }))
    })
    await flush()
    expect(container.textContent).toContain('Could not open this bot chat.')
    expect(storedState()).toEqual({
      fileTabs: { open: ['notes/plan.md'], active: 'notes/plan.md' },
      sidePanel: 'files',
    })
  })
})
