import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroupSummary } from '@shared/client/types/group'
import { BotSidebar } from './BotSidebar'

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

function menuItems(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'))
}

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
