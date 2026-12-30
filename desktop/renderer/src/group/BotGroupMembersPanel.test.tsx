import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMember } from '@shared/client/types/group'
import { BotGroupMembersPanel } from './BotGroupMembersPanel'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  document.querySelectorAll('[role="menu"]').forEach((node) => node.remove())
})

function member(overrides: Partial<BotGroupMember> = {}): BotGroupMember {
  return {
    id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
    avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true,
    presence: 'idle', joinedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  }
}

function group(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_local', hostName: 'Ubuntu WSL',
    hostOnline: true, folder: 'group-release-room', workspacePath: '/data/bots/group-release-room',
    stopped: false, replyMode: { kind: 'bot', botId: 'bot_nova' }, localMemberCount: 1,
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    members: [
      member(),
      member({ id: 'gmem_scribe', botHostId: 'hst_remote', botId: 'bot_scribe', name: 'Scribe', role: 'Writer', hostName: 'Studio Mac', presence: 'offline' }),
    ],
    posts: [], pendingRequests: [], files: [],
    ...overrides,
  }
}

async function renderPanel(props: Partial<Parameters<typeof BotGroupMembersPanel>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const element = createElement(BotGroupMembersPanel, {
    group: group(),
    localHostId: 'hst_local',
    onOpenBotChat: vi.fn(),
    onMentionMember: vi.fn(),
    onMakeCoordinator: vi.fn(),
    onRequestRemove: vi.fn(),
    onManageMembers: vi.fn(),
    ...props,
  } as Parameters<typeof BotGroupMembersPanel>[0])
  await act(async () => { root?.render(element) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
  return container
}

function menuButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]'))
}

describe('BotGroupMembersPanel', () => {
  it('lists members with role, computer label and presence dots', async () => {
    const host = await renderPanel()
    expect(host.textContent).toContain('2 bots · mention with @Name')
    expect(host.textContent).toContain('Coordinator · Ubuntu WSL')
    expect(host.textContent).toContain('Writer · Studio Mac (paired)')
    const rows = Array.from(host.querySelectorAll<HTMLButtonElement>('.group-member-row'))
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Nova, Coordinator · Ubuntu WSL, Idle',
      'Scribe, Writer · Studio Mac (paired), Offline',
    ])
    const scribeDot = rows[1]?.querySelector('.group-presence-dot')
    expect(scribeDot?.getAttribute('title')).toBe('Offline')
  })

  it('shows active background workers on a member row', async () => {
    const groupValue = group({
      members: [
        member({
          presence: 'working',
          activeWorkers: [{ id: 'wrk_1', title: 'IT-002 paste images', status: 'running' }],
        }),
      ],
    })
    const host = await renderPanel({ group: groupValue })
    expect(host.textContent).toContain('1 worker')
    const row = host.querySelector<HTMLButtonElement>('[data-group-member="Nova"]')
    expect(row?.getAttribute('title')).toContain('IT-002 paste images')
    expect(row?.getAttribute('aria-label')).toBe('Nova, Coordinator · Ubuntu WSL, 1 worker, Working')
    expect(row?.querySelector('[data-group-member-workers="1"]')?.textContent).toBe('1 worker')
  })

  it('opens the member context menu with open, mention and remove actions', async () => {
    const onOpenBotChat = vi.fn()
    const onMentionMember = vi.fn()
    const onMakeCoordinator = vi.fn()
    const onRequestRemove = vi.fn()
    const host = await renderPanel({ group: group({
      members: [
        member(),
        member({ id: 'gmem_patch', botId: 'bot_patch', name: 'Patch', role: 'Maintainer' }),
      ],
    }), onOpenBotChat, onMentionMember, onMakeCoordinator, onRequestRemove })
    const rows = Array.from(host.querySelectorAll<HTMLButtonElement>('.group-member-row'))
    await act(async () => {
      rows[1]?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    const items = menuButtons()
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      'Open Patch’s chat',
      'Mention @Patch',
      'Make coordinator',
      'Stop member',
      'Remove Patch from room…',
    ])
    await act(async () => { items[0]?.click() })
    expect(onOpenBotChat).toHaveBeenCalledWith(expect.objectContaining({ name: 'Patch' }))
    await act(async () => {
      rows[1]?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    await act(async () => { menuButtons()[1]?.click() })
    expect(onMentionMember).toHaveBeenCalledWith(expect.objectContaining({ name: 'Patch' }))
    await act(async () => {
      rows[1]?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    await act(async () => { menuButtons()[2]?.click() })
    expect(onMakeCoordinator).toHaveBeenCalledWith(expect.objectContaining({ name: 'Patch' }))
    await act(async () => {
      rows[1]?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    await act(async () => { menuButtons()[4]?.click() })
    expect(onRequestRemove).toHaveBeenCalledWith(expect.objectContaining({ name: 'Patch' }))
  })

  it('marks the coordinator and disables Make coordinator for that member', async () => {
    const onMakeCoordinator = vi.fn()
    const host = await renderPanel({ onMakeCoordinator })
    const rows = Array.from(host.querySelectorAll<HTMLButtonElement>('.group-member-row'))
    expect(rows[0]?.getAttribute('data-group-coordinator')).toBe('')
    expect(rows[0]?.textContent).toContain('Coordinator')
    expect(rows[1]?.getAttribute('data-group-coordinator')).toBeNull()
    await act(async () => {
      rows[0]?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    const make = menuButtons().find((item) => item.textContent?.includes('Make coordinator'))
    expect(make?.disabled).toBe(true)
    expect(make?.title).toBe('Already coordinator')
    onMakeCoordinator.mockClear()
    await act(async () => { make?.click() })
    expect(onMakeCoordinator).not.toHaveBeenCalled()
  })

  it('disables removing the last local member with the rule tooltip', async () => {
    const host = await renderPanel({ group: group({ localMemberCount: 1 }) })
    const row = host.querySelector<HTMLButtonElement>('.group-member-row')
    await act(async () => {
      row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    const remove = menuButtons().find((item) => item.textContent?.includes('Remove Nova'))
    expect(remove?.disabled).toBe(true)
    expect(remove?.title).toBe('A group needs at least one bot on this computer')
  })
})
