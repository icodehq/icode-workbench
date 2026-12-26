import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '@shared/client/types/group'

const groupsApi = vi.hoisted(() => ({
  getBotGroup: vi.fn(),
  createGroupFileSource: vi.fn(),
  createGroupMemberFileSource: vi.fn(),
  removeBotGroupMember: vi.fn(),
  respondBotGroupRequest: vi.fn(),
  retryBotGroupTurn: vi.fn(),
  stopBotGroup: vi.fn(),
  createBotGroupPost: vi.fn(),
  addBotGroupMember: vi.fn(),
}))
vi.mock('@shared/client/api/groups', () => groupsApi)
vi.mock('./use-group-events', () => ({ useGroupEvents: () => false }))

import { BotGroupWorkspace } from './BotGroupWorkspace'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function group(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_local', hostName: 'Ubuntu WSL', hostOnline: true,
    folder: 'group-release-room', workspacePath: '/home/u/.icode/host/hst_local/bots/group-release-room',
    stopped: false, localMemberCount: 1, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
    members: [{
      id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
      avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
      joinedAt: '2026-12-01T10:00:00Z',
    }],
    posts: [], pendingRequests: [], files: [],
    ...overrides,
  }
}

function fakeSource() {
  return {
    key: 'group:grp_1',
    list: vi.fn().mockResolvedValue({ path: '', entries: [], truncated: false }),
    read: vi.fn().mockRejectedValue(new Error('unused')),
    previewPath: vi.fn(() => ''),
  }
}

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)) })
}

async function renderWorkspace(g: BotGroup) {
  groupsApi.getBotGroup.mockResolvedValue({ group: g })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const props: Parameters<typeof BotGroupWorkspace>[0] = {
    groupId: g.id,
    localHostId: 'hst_local',
    entries: [],
    hosts: [],
    onOpenBotChat: vi.fn(),
    onRequestRename: vi.fn(),
    onRequestDelete: vi.fn(),
    onBackToWorkbench: vi.fn(),
  }
  await act(async () => { root?.render(createElement(BotGroupWorkspace, props)) })
  await flush()
  return container
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(textarea, value)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('BotGroupWorkspace', () => {
  beforeEach(() => {
    for (const fn of Object.values(groupsApi)) fn.mockReset()
    groupsApi.createGroupFileSource.mockImplementation(() => fakeSource())
    groupsApi.createGroupMemberFileSource.mockImplementation(() => fakeSource())
  })

  it('renders an offline room host read-only with a banner', async () => {
    const host = await renderWorkspace(group({
      hostOnline: false,
      members: [{
        id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
        avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: false, presence: 'offline',
        joinedAt: '2026-12-01T10:00:00Z',
      }],
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova hello', handoffLimitReached: false,
        createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
      }],
    }))
    expect(host.textContent).toContain(
      'Room host is offline. Posting is read-only and files are unavailable until it reconnects.',
    )
    const textarea = host.querySelector('textarea')
    expect(textarea?.disabled).toBe(true)
    expect(textarea?.title).toBe('The room host is offline.')
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[data-group-mention="@Nova"]')?.disabled).toBe(true)
  })

  it('shows the no-local-member banner and opens the add members dialog', async () => {
    const host = await renderWorkspace(group({
      localMemberCount: 0,
      members: [{
        id: 'gmem_scribe', botHostId: 'hst_remote', botId: 'bot_scribe', name: 'Scribe', role: 'Writer',
        avatarShape: 'drop', avatarColor: 'teal', hostName: 'Studio Mac', hostOnline: true, presence: 'idle',
        joinedAt: '2026-12-01T10:00:00Z',
      }],
    }))
    expect(host.textContent).toContain('This room has no bot on this computer. Add one to keep posting.')
    expect(host.querySelector('textarea')?.disabled).toBe(true)
    const add = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Add members')
    expect(add).toBeDefined()
    await act(async () => { add?.click() })
    await flush()
    expect(document.body.textContent).toContain('Add or remove members')
  })

  it('shows an optimistic post and rolls it back with an error when posting fails', async () => {
    let rejectPost: (cause: unknown) => void = () => {}
    groupsApi.createBotGroupPost.mockImplementation(() => new Promise((_, reject) => {
      rejectPost = reject
    }))
    const host = await renderWorkspace(group())
    expect(host.textContent).toContain('Start the conversation in Release room')
    const textarea = host.querySelector('textarea')!
    await act(async () => { setTextareaValue(textarea, '@Nova hello') })
    const send = host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')
    expect(send?.disabled).toBe(false)
    await act(async () => { send?.click() })
    await flush()
    expect(host.querySelector('.chat-pending')?.textContent).toContain('@Nova hello')
    expect(groupsApi.createBotGroupPost).toHaveBeenCalledWith('grp_1', '@Nova hello')

    await act(async () => { rejectPost(new Error('Network down')) })
    await flush()
    expect(host.querySelector('.chat-pending')).toBeNull()
    expect(host.textContent).toContain('Network down')
    expect(host.querySelector('textarea')?.value).toBe('@Nova hello')
  })
})
