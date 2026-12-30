import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '@shared/client/types/bot'
import type { BotGroupSummary } from '@shared/client/types/group'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import type { BotWorker } from '@shared/client/types/worker'
import { BotSidebar } from './BotSidebar'
import type { BotEntry } from './use-bot-directory'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  document.querySelectorAll('[role="menu"]').forEach((node) => node.remove())
})

function summary(overrides: Partial<BotGroupSummary> = {}): BotGroupSummary {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_local', hostName: 'Ubuntu WSL', hostOnline: true,
    folder: 'group-release-room', workspacePath: '/data/bots/group-release-room', stopped: false,
    replyMode: { kind: 'mentions' }, localMemberCount: 1,
    members: [{
      id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
      avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
      joinedAt: '2026-12-01T10:00:00Z',
    }],
    workingCount: 0, needsYouCount: 0,
    createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
    ...overrides,
  }
}

async function renderSidebar(overrides: Partial<Parameters<typeof BotSidebar>[0]> = {}) {
  const callbacks = {
    onRetry: vi.fn(),
    onSelectBot: vi.fn(),
    onOpenSettings: vi.fn(),
    onNewBot: vi.fn(),
    onRequestDelete: vi.fn(),
    onSessionUpdated: vi.fn(),
    onSelectGroup: vi.fn(),
    onRenameGroup: vi.fn(),
    onManageGroupMembers: vi.fn(),
    onStopGroup: vi.fn().mockResolvedValue(undefined),
    onRequestDeleteGroup: vi.fn(),
    onNewGroup: vi.fn(),
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotSidebar, {
      entries: [],
      loading: false,
      error: null,
      selectedKey: null,
      groups: [summary()],
      selectedGroupId: null,
      ...callbacks,
      ...overrides,
    }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
  return { ...callbacks, ...overrides } as typeof callbacks
}

function groupRow(host: HTMLElement = container!): HTMLButtonElement {
  const row = host.querySelector<HTMLButtonElement>('button.bot-row.group')
  if (row === null) throw new Error('group row missing')
  return row
}

function host(online = true): Host {
  return {
    id: 'hst_local', name: 'Ubuntu WSL', online, platform: 'linux', arch: 'x64',
    version: '1', revoked: false, lastSeenAt: null,
  }
}

function bot(id: string, name: string): Bot {
  return {
    id, name, role: 'Coordinator', avatarShape: 'orb', avatarColor: 'ink', harness: 'claude',
    providerId: '', permissionMode: 'ask', model: '', instructions: '',
    workspacePath: `/w/${id}`, workspaceManaged: true,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  }
}

function chat(overrides: Partial<Session> = {}): Session {
  return {
    id: 'ses_home', worktreeId: '', botId: 'bot_nova', botHome: true, title: 'Nova',
    kind: 'chat', harness: 'claude', providerId: '', state: 'live', exitCode: null,
    exitRequested: false, error: null, resumeAvailable: true,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    activity: {
      state: 'idle', toolName: null, unread: false, outcome: null, since: 100,
      source: 'hook', prompt: null, message: null, attentionKind: null, subagents: [],
    },
    ...overrides,
  }
}

function worker(status: BotWorker['status']): BotWorker {
  return {
    id: `wrk_${status}`, botHostId: 'hst_local', botId: 'bot_nova', botChatId: 'ses_home',
    hostId: 'hst_local', hostName: 'Ubuntu WSL', hostOnline: true, repoId: 'repo_1',
    repoName: 'iCode', title: 'Fix login', prompt: 'Fix it.', status,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  }
}

function entry(name: string, overrides: { chats?: Session[]; workers?: BotWorker[]; host?: Host } = {}): BotEntry {
  const targetHost = overrides.host ?? host()
  const targetBot = bot(`bot_${name.toLowerCase()}`, name)
  return {
    key: `${targetHost.id}:${targetBot.id}`,
    host: targetHost,
    bot: targetBot,
    chats: overrides.chats ?? [],
    workers: overrides.workers ?? [],
  }
}

function botRows(): HTMLButtonElement[] {
  return Array.from(container!.querySelectorAll<HTMLButtonElement>('button.bot-row:not(.group)'))
}

function menuItems(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'))
}

describe('BotSidebar bot rows', () => {
  it('follows only the Bot Chat and ignores worker activity', async () => {
    await renderSidebar({
      entries: [
        entry('Nova', { chats: [chat()], workers: [worker('waiting')] }),
        entry('Forge', { chats: [chat()], workers: [worker('running')] }),
        entry('Patch', {
          chats: [chat({ state: 'exited', activity: undefined })],
          workers: [worker('running')],
        }),
        entry('Relay', { workers: [worker('waiting')] }),
      ],
    })
    const rows = botRows()
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Nova, Idle',
      'Forge, Idle',
      'Patch, Stopped',
      'Relay, Idle',
    ])
    expect(rows.map((row) => row.querySelector('.bot-state-row')?.getAttribute('data-activity')))
      .toEqual(['idle', 'idle', 'stopped', 'idle'])
  })

  it('keeps Working and Needs you from the Bot Chat itself', async () => {
    await renderSidebar({
      entries: [
        entry('Nova', {
          chats: [chat({ activity: { ...chat().activity!, state: 'working' } })],
          workers: [worker('running')],
        }),
        entry('Forge', {
          chats: [chat({ activity: { ...chat().activity!, state: 'waiting', attentionKind: 'permission' } })],
          workers: [worker('running')],
        }),
        entry('Patch', { chats: [chat()], host: host(false) }),
      ],
    })
    const rows = botRows()
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Nova, Working',
      'Forge, Needs you',
      'Patch, Offline',
    ])
    expect(rows.map((row) => row.querySelector('.bot-state-row')?.getAttribute('data-activity')))
      .toEqual(['working', 'needs', 'stopped'])
  })
})

describe('BotSidebar group rooms', () => {
  it('renders rooms after bots with status and opens the group creation dialog', async () => {
    const callbacks = await renderSidebar({
      groups: [
        summary(),
        summary({ id: 'grp_2', name: 'Build watchers', workingCount: 2 }),
        summary({ id: 'grp_3', name: 'Old room', hostOnline: false }),
      ],
    })
    const rows = Array.from(container!.querySelectorAll<HTMLButtonElement>('button.bot-row.group'))
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Release room, Idle',
      'Build watchers, 2 working',
      'Old room, Offline',
    ])
    expect(rows[1]?.textContent).toContain('2 working')
    expect(rows[0]?.title).toBe('Group chat · Nova')
    await act(async () => { rows[1]?.click() })
    expect(callbacks.onSelectGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_2' }))

    const newGroup = container!.querySelector<HTMLButtonElement>('button[aria-label="New group chat"]')
    expect(newGroup).not.toBeNull()
    await act(async () => { newGroup?.click() })
    expect(callbacks.onNewGroup).toHaveBeenCalledTimes(1)
  })

  it('opens the room context menu with rename, members, stop and delete actions', async () => {
    const callbacks = await renderSidebar()
    const row = groupRow()
    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    const items = menuItems()
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      'Rename…', 'Manage members…', 'Stop room', 'Delete group…',
    ])
    await act(async () => { items[0]?.click() })
    expect(callbacks.onRenameGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))

    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    await act(async () => { menuItems()[1]?.click() })
    expect(callbacks.onManageGroupMembers).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))

    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    await act(async () => { menuItems()[2]?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(callbacks.onStopGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))
    expect(document.body.textContent).toContain('Stopped Release room')

    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    await act(async () => { menuItems()[3]?.click() })
    expect(callbacks.onRequestDeleteGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))
  })

  it('disables stop for an already stopped room and surfaces stop failures', async () => {
    await renderSidebar({ groups: [summary({ stopped: true })] })
    let row = groupRow()
    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    expect(menuItems().find((item) => item.textContent?.trim() === 'Stop room')?.disabled).toBe(true)

    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    const failing = await renderSidebar({
      groups: [summary()],
      onStopGroup: vi.fn().mockRejectedValue(new Error('The host is offline.')),
    })
    row = groupRow()
    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
    })
    await act(async () => { menuItems().find((item) => item.textContent?.trim() === 'Stop room')?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(failing.onStopGroup).toHaveBeenCalled()
    expect(document.body.textContent).toContain('The host is offline.')
  })
})
