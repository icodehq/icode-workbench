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
  updateBotGroup: vi.fn(),
  uploadGroupAttachment: vi.fn(),
  deleteGroupAttachment: vi.fn(),
  getBotGroupTranscript: vi.fn(),
  getBotGroupTurnRows: vi.fn(),
  getBotGroupFileIndex: vi.fn(),
  getBotGroupItems: vi.fn(),
  botGroupImagePreviewPath: vi.fn((groupId: string, path: string) =>
    `/v1/groups/${encodeURIComponent(groupId)}/file/preview?path=${encodeURIComponent(path)}`),
}))
const workersApi = vi.hoisted(() => ({ stopBotWorker: vi.fn() }))
vi.mock('@shared/client/api/groups', () => groupsApi)
vi.mock('@shared/client/api/workers', () => workersApi)
vi.mock('./use-group-events', () => ({ useGroupEvents: () => false }))

import { BotGroupWorkspace } from './BotGroupWorkspace'
import { BOT_WORKSPACE_STATE_STORAGE_KEY } from '../bot-workspace-state'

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
    stopped: false, replyMode: { kind: 'bot', botId: 'bot_nova' }, localMemberCount: 1, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
    members: [{
      id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
      avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
      joinedAt: '2026-12-01T10:00:00Z',
    }],
    posts: [], pendingRequests: [],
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

function workspaceProps(
  g: BotGroup,
  overrides: Partial<Parameters<typeof BotGroupWorkspace>[0]> = {},
): Parameters<typeof BotGroupWorkspace>[0] {
  return {
    groupId: g.id,
    localHostId: 'hst_local',
    entries: [],
    hosts: [],
    onOpenBotChat: vi.fn(),
    onRequestRename: vi.fn(),
    onRequestDelete: vi.fn(),
    onBackToWorkbench: vi.fn(),
    ...overrides,
  }
}

async function renderWorkspace(
  g: BotGroup,
  overrides: Partial<Parameters<typeof BotGroupWorkspace>[0]> = {},
) {
  groupsApi.getBotGroup.mockResolvedValue({ group: g })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const props = workspaceProps(g, overrides)
  await act(async () => { root?.render(createElement(BotGroupWorkspace, props)) })
  await flush()
  return container
}

function threeMembers(): BotGroup['members'] {
  return [
    {
      id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
      avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
      joinedAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 'gmem_patch', botHostId: 'hst_local', botId: 'bot_patch', name: 'Patch', role: 'Maintainer',
      avatarShape: 'hex', avatarColor: 'cobalt', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
      joinedAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 'gmem_scribe', botHostId: 'hst_remote', botId: 'bot_scribe', name: 'Scribe', role: 'Writer',
      avatarShape: 'drop', avatarColor: 'teal', hostName: 'Studio Mac', hostOnline: true, presence: 'idle',
      joinedAt: '2026-12-01T10:00:00Z',
    },
  ]
}

function withWaitingWorker(): BotGroup['members'] {
  return threeMembers().map((entry) => entry.id !== 'gmem_nova' ? entry : {
    ...entry,
    activeWorkers: [{
      id: 'wrk_wait', title: 'Waiting worker', status: 'waiting', branch: 'icode/wrk_wait',
      hostId: 'hst_1', repoId: 'repo_1', worktreeId: 'wt_1', sessionId: 'ses_1',
      botHostId: 'hst_local', botId: 'bot_nova', createdAt: '2026-12-01T10:00:00Z',
    }],
  })
}

function panelToggle(host: HTMLElement): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('header button[aria-label^="Side panel:"]')
  if (button === null) throw new Error('side panel toggle not found')
  return button
}

function groupSidebar(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>('aside[aria-label="Group sidebar"]')
}

function sidebarTab(host: HTMLElement, label: string): HTMLButtonElement {
  const tab = Array.from(
    host.querySelectorAll<HTMLButtonElement>('aside[aria-label="Group sidebar"] [role="tab"]'),
  ).find((entry) => entry.textContent?.includes(label))
  if (tab === undefined) throw new Error(`sidebar tab not found: ${label}`)
  return tab
}

async function clickElement(element: HTMLElement | null | undefined): Promise<void> {
  if (element === null || element === undefined) throw new Error('element not found')
  await act(async () => { element.click() })
  await flush()
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(textarea, value)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

interface ScrollMetrics {
  scrollHeight: number
  clientHeight: number
}

function scrollElement(host: HTMLElement): HTMLDivElement {
  const element = host.querySelector<HTMLDivElement>('.chat-scroll')
  if (element === null) throw new Error('chat scroll not found')
  return element
}

function jumpButton(host: HTMLElement): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('.chat-viewport .chat-jump')
  if (button === null) throw new Error('jump button not found')
  return button
}

function setScrollMetrics(element: HTMLElement, metrics: ScrollMetrics): void {
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    get: () => metrics.scrollHeight,
  })
  Object.defineProperty(element, 'clientHeight', {
    configurable: true,
    get: () => metrics.clientHeight,
  })
}

async function scrollTo(element: HTMLElement, scrollTop: number): Promise<void> {
  await act(async () => {
    element.scrollTop = scrollTop
    element.dispatchEvent(new Event('scroll'))
  })
}

describe('BotGroupWorkspace', () => {
  beforeEach(() => {
    window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
    for (const fn of Object.values(groupsApi)) fn.mockReset()
    workersApi.stopBotWorker.mockReset()
    groupsApi.createGroupFileSource.mockImplementation(() => fakeSource())
    groupsApi.createGroupMemberFileSource.mockImplementation(() => fakeSource())
    groupsApi.botGroupImagePreviewPath.mockImplementation(
      (groupId: string, path: string) =>
        `/v1/groups/${encodeURIComponent(groupId)}/file/preview?path=${encodeURIComponent(path)}`,
    )
    groupsApi.getBotGroupTranscript.mockResolvedValue({ posts: [], hasEarlier: false })
    groupsApi.getBotGroupTurnRows.mockResolvedValue({ frozen: null })
    groupsApi.getBotGroupFileIndex.mockResolvedValue({ files: [], hasMore: false })
    groupsApi.getBotGroupItems.mockResolvedValue({ workers: [], recent: [] })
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
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova hello',
        attachments: [], createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
      }],
    }))
    expect(host.textContent).toContain(
      'Room host is offline. Posting is read-only and files are unavailable until it reconnects.',
    )
    const textarea = host.querySelector('textarea')
    expect(textarea?.disabled).toBe(true)
    expect(textarea?.title).toBe('The room host is offline.')
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[data-composer-mention-button]')?.disabled).toBe(true)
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
    expect(sidebarTab(host, 'Members').getAttribute('aria-selected')).toBe('true')
  })

  it('renders one header side-panel toggle and a single sidebar tablist', async () => {
    const host = await renderWorkspace(group({ members: threeMembers(), localMemberCount: 2 }))
    const header = host.querySelector('header')
    expect(header).not.toBeNull()
    for (const label of ['Items panel', 'Members panel', 'Files panel']) {
      expect(header?.querySelector(`button[aria-label="${label}"]`)).toBeNull()
    }
    const toggle = panelToggle(host)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.getAttribute('title')).toBe('Side panel: Items, Members, Files')
    expect(toggle.getAttribute('aria-label')).toBe('Side panel: Items, Members, Files')
    expect(toggle.querySelector('svg')).not.toBeNull()
    expect(header?.querySelectorAll('button')).toHaveLength(2)
    expect(header?.textContent).not.toContain('Members')
    expect(header?.textContent).not.toContain('3')
    expect(host.querySelectorAll('[role="tablist"]')).toHaveLength(1)
    const tablist = host.querySelector('[role="tablist"]')
    expect(tablist?.getAttribute('aria-label')).toBe('Group sidebar')
    const tabs = Array.from(tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])
    expect(tabs).toHaveLength(3)
    expect(tabs[0]?.textContent).toContain('Items')
    expect(tabs[1]?.textContent).toContain('Members')
    expect(tabs[1]?.textContent).toContain('3')
    expect(tabs[2]?.textContent).toContain('Files')
    const countLeaves = Array.from(host.querySelectorAll('*')).filter((element) =>
      element.children.length === 0 && element.textContent?.trim() === '3')
    expect(countLeaves).toHaveLength(1)
  })

  it('toggles the sidebar, closes from ×, and reopens on the last active tab', async () => {
    const host = await renderWorkspace(group({ members: threeMembers(), localMemberCount: 2 }))
    expect(sidebarTab(host, 'Items').getAttribute('aria-selected')).toBe('true')

    await clickElement(panelToggle(host))
    expect(groupSidebar(host)).toBeNull()
    expect(panelToggle(host).getAttribute('aria-expanded')).toBe('false')
    await clickElement(panelToggle(host))
    expect(sidebarTab(host, 'Items').getAttribute('aria-selected')).toBe('true')

    await clickElement(sidebarTab(host, 'Members'))
    expect(sidebarTab(host, 'Members').getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[role="tabpanel"][aria-label="Members"]')?.className).toContain('flex')
    await clickElement(host.querySelector('button[aria-label="Close side panel"]'))
    expect(groupSidebar(host)).toBeNull()
    await clickElement(panelToggle(host))
    expect(sidebarTab(host, 'Members').getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[role="tabpanel"][aria-label="Members"]')?.className).toContain('flex')

    await clickElement(sidebarTab(host, 'Files'))
    expect(sidebarTab(host, 'Files').getAttribute('aria-selected')).toBe('true')
    await clickElement(panelToggle(host))
    expect(groupSidebar(host)).toBeNull()
    await clickElement(panelToggle(host))
    expect(sidebarTab(host, 'Files').getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[role="tabpanel"][aria-label="Files"]')?.className).toContain('flex')
  })

  it('resets the panel to Items open when the room changes', async () => {
    const first = group({ id: 'grp_1', members: threeMembers(), localMemberCount: 2 })
    const second = group({
      id: 'grp_2', name: 'Second room', members: threeMembers(), localMemberCount: 2,
    })
    groupsApi.getBotGroup.mockImplementation((id: string) => Promise.resolve({
      group: id === second.id ? second : first,
    }))
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const props = workspaceProps(first)
    await act(async () => { root?.render(createElement(BotGroupWorkspace, props)) })
    await flush()
    const host = container
    await clickElement(sidebarTab(host, 'Files'))
    expect(sidebarTab(host, 'Files').getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      root?.render(createElement(BotGroupWorkspace, { ...props, groupId: second.id }))
    })
    await flush()
    expect(host.querySelector('header')?.textContent).toContain('Second room')
    expect(groupSidebar(host)).not.toBeNull()
    expect(sidebarTab(host, 'Items').getAttribute('aria-selected')).toBe('true')
    expect(panelToggle(host).getAttribute('aria-expanded')).toBe('true')
  })

  it('shows no needs-you dot when idle, closed or open', async () => {
    const host = await renderWorkspace(group({ members: threeMembers(), localMemberCount: 2 }))
    expect(panelToggle(host).getAttribute('aria-label')).toBe('Side panel: Items, Members, Files')
    expect(panelToggle(host).querySelector('.bg-warning')).toBeNull()
    expect(sidebarTab(host, 'Items').querySelector('.bg-warning')).toBeNull()
    await clickElement(panelToggle(host))
    expect(groupSidebar(host)).toBeNull()
    expect(panelToggle(host).getAttribute('aria-label')).toBe('Side panel: Items, Members, Files')
    expect(panelToggle(host).querySelector('.bg-warning')).toBeNull()
  })

  it('shows the needs-you dot on the toggle only while closed for a waiting worker', async () => {
    const host = await renderWorkspace(group({ members: withWaitingWorker(), localMemberCount: 2 }))
    expect(panelToggle(host).getAttribute('aria-label')).toBe('Side panel: Items, Members, Files')
    expect(panelToggle(host).querySelector('.bg-warning')).toBeNull()
    expect(sidebarTab(host, 'Items').querySelector('.bg-warning')).not.toBeNull()
    await clickElement(panelToggle(host))
    expect(groupSidebar(host)).toBeNull()
    expect(panelToggle(host).getAttribute('aria-label'))
      .toBe('Side panel: Items, Members, Files (needs you)')
    expect(panelToggle(host).getAttribute('title')).toBe('Side panel: Items, Members, Files')
    expect(panelToggle(host).getAttribute('aria-expanded')).toBe('false')
    expect(panelToggle(host).querySelector('.bg-warning')).not.toBeNull()
    await clickElement(panelToggle(host))
    expect(panelToggle(host).getAttribute('aria-label')).toBe('Side panel: Items, Members, Files')
    expect(panelToggle(host).querySelector('.bg-warning')).toBeNull()
    expect(sidebarTab(host, 'Items').querySelector('.bg-warning')).not.toBeNull()
  })

  it('shows the needs-you dot on the toggle only while closed for a pending request', async () => {
    const host = await renderWorkspace(group({
      members: threeMembers(),
      localMemberCount: 2,
      pendingRequests: [{
        turnId: 'gturn_1', postId: 'gpost_1', memberId: 'gmem_patch', memberName: 'Patch',
        request: {
          requestId: 'req_perm_1', turnId: 'trn_1', kind: 'permission', payload: { tool: 'Bash' },
        },
        createdAt: '2026-12-01T10:00:00Z',
      }],
    }))
    expect(panelToggle(host).getAttribute('aria-label')).toBe('Side panel: Items, Members, Files')
    expect(panelToggle(host).querySelector('.bg-warning')).toBeNull()
    expect(sidebarTab(host, 'Items').querySelector('.bg-warning')).not.toBeNull()
    await clickElement(panelToggle(host))
    expect(groupSidebar(host)).toBeNull()
    expect(panelToggle(host).getAttribute('aria-label'))
      .toBe('Side panel: Items, Members, Files (needs you)')
    expect(panelToggle(host).querySelector('.bg-warning')).not.toBeNull()
    await clickElement(panelToggle(host))
    expect(panelToggle(host).getAttribute('aria-label')).toBe('Side panel: Items, Members, Files')
    expect(panelToggle(host).querySelector('.bg-warning')).toBeNull()
    expect(sidebarTab(host, 'Items').querySelector('.bg-warning')).not.toBeNull()
  })

  it('opens the members panel and dialog from the header Manage members action', async () => {
    const host = await renderWorkspace(group({ members: threeMembers(), localMemberCount: 2 }))
    await clickElement(host.querySelector('header button[aria-label="Group actions"]'))
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === 'Manage members…')
    expect(item).toBeDefined()
    await clickElement(item)
    expect(sidebarTab(host, 'Members').getAttribute('aria-selected')).toBe('true')
    expect(document.body.textContent).toContain('Add or remove members')
  })

  it('opens the members panel and dialog from openMembersSignal', async () => {
    const first = group({ members: threeMembers(), localMemberCount: 2 })
    groupsApi.getBotGroup.mockResolvedValue({ group: first })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const props = workspaceProps(first)
    await act(async () => { root?.render(createElement(BotGroupWorkspace, props)) })
    await flush()
    const host = container
    await clickElement(panelToggle(host))
    expect(groupSidebar(host)).toBeNull()

    await act(async () => {
      root?.render(createElement(BotGroupWorkspace, { ...props, openMembersSignal: 1 }))
    })
    await flush()
    expect(groupSidebar(host)).not.toBeNull()
    expect(sidebarTab(host, 'Members').getAttribute('aria-selected')).toBe('true')
    expect(document.body.textContent).toContain('Add or remove members')
  })

  it('marks a failed optimistic post and lets it retry or discard', async () => {
    let rejectPost: (cause: unknown) => void = () => {}
    groupsApi.createBotGroupPost.mockImplementationOnce(() => new Promise((_, reject) => {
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
    expect(groupsApi.createBotGroupPost).toHaveBeenCalledWith('grp_1', '@Nova hello', [])

    await act(async () => { rejectPost(new Error('Network down')) })
    await flush()
    const failed = host.querySelector('[data-group-post-state="failed"]')
    expect(failed?.textContent).toContain('@Nova hello')
    expect(failed?.textContent).toContain('Network down')
    expect(failed?.querySelector('button')?.textContent).toContain('Retry')
    expect(host.querySelector('textarea')?.value).toBe('')

    const retry = Array.from(failed?.querySelectorAll('button') ?? []).find((button) => button.textContent?.trim() === 'Retry')
    groupsApi.createBotGroupPost.mockResolvedValueOnce({
      group: group({
        posts: [{
          id: 'gpost_new', groupId: 'grp_1', seq: 1, text: '@Nova hello',
          attachments: [], createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
        }],
      }),
    })
    await act(async () => { retry?.click() })
    await flush()
    expect(groupsApi.createBotGroupPost).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-group-post-state="failed"]')).toBeNull()
  })

  it('shows an optimistic image preview until the posted snapshot lands', async () => {
    groupsApi.uploadGroupAttachment.mockResolvedValue({
      attachment: {
        attachmentId: 'gatt_1', name: 'shot.png', mime: 'image/png', size: 4,
        path: '.icode/attachments/gatt_1-shot.png', createdAt: '2026-12-01T10:00:00Z',
      },
    })
    let resolvePost: (value: unknown) => void = () => {}
    groupsApi.createBotGroupPost.mockImplementation(() => new Promise((resolve) => {
      resolvePost = resolve
    }))
    const host = await renderWorkspace(group())
    const textarea = host.querySelector('textarea')!
    await act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files: [new File([new Uint8Array([1, 2, 3, 4])], 'shot.png', { type: 'image/png' })],
          getData: () => '',
        },
      })
      textarea.dispatchEvent(event)
    })
    await flush()
    expect(host.querySelector('.chat-attachment-image img[alt="shot.png"]')).not.toBeNull()
    const send = host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')
    expect(send?.disabled).toBe(false)
    await act(async () => { send?.click() })
    await flush()
    expect(groupsApi.createBotGroupPost).toHaveBeenCalledWith('grp_1', '', ['gatt_1'])
    const pending = host.querySelector('.chat-pending')
    expect(pending?.querySelector('.chat-row-attachments img[alt="shot.png"]')).not.toBeNull()

    await act(async () => {
      resolvePost({
        group: group({
          posts: [{
            id: 'gpost_new', groupId: 'grp_1', seq: 1, text: '',
            attachments: [{
              id: 'gatt_1', name: 'shot.png', mime: 'image/png', size: 4,
              path: '.icode/attachments/gatt_1-shot.png', createdAt: '2026-12-01T10:00:00Z',
            }],
            createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
          }],
        }),
      })
    })
    await flush()
    expect(host.querySelector('.chat-pending')).toBeNull()
    const persisted = host.querySelector<HTMLImageElement>(
      '.group-transcript .chat-row.chat-user .chat-row-attachments img[alt="shot.png"]',
    )
    expect(persisted).not.toBeNull()
    expect(persisted?.getAttribute('src'))
      .toBe('/v1/groups/grp_1/file/preview?path=.icode%2Fattachments%2Fgatt_1-shot.png')
  })

  it('shows the Replies picker from the room snapshot', async () => {
    const host = await renderWorkspace(group({
      replyMode: { kind: 'bot', botId: 'bot_nova' },
    }))
    const replies = host.querySelector<HTMLButtonElement>('button[data-group-replies]')
    expect(replies?.getAttribute('aria-label')).toBe('Replies: Nova')
    expect(replies?.textContent).toContain('Replies:')
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    const all = await renderWorkspace(group({ replyMode: { kind: 'all' } }))
    expect(all.querySelector('button[data-group-replies]')?.getAttribute('aria-label'))
      .toBe('Replies: All bots')
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    const mentions = await renderWorkspace(group({ replyMode: { kind: 'mentions' } }))
    expect(mentions.querySelector('button[data-group-replies]')?.getAttribute('aria-label'))
      .toBe('Replies: Only when mentioned')
  })

  it('makes a member coordinator from the member menu', async () => {
    const updated = group({
      replyMode: { kind: 'bot', botId: 'bot_patch' },
      members: [
        ...group().members,
        {
          id: 'gmem_patch', botHostId: 'hst_local', botId: 'bot_patch', name: 'Patch', role: 'Maintainer',
          avatarShape: 'hex', avatarColor: 'cobalt', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
          joinedAt: '2026-12-01T10:00:00Z',
        },
      ],
    })
    groupsApi.updateBotGroup.mockResolvedValue({ group: updated })
    const host = await renderWorkspace(group({
      members: updated.members,
      replyMode: { kind: 'bot', botId: 'bot_nova' },
    }))
    const patchRow = host.querySelector<HTMLButtonElement>('[data-group-member="Patch"]')
    await act(async () => {
      patchRow?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === 'Make coordinator')
    expect(item).toBeDefined()
    await act(async () => { item?.click() })
    await flush()
    expect(groupsApi.updateBotGroup).toHaveBeenCalledWith('grp_1', {
      replyMode: { kind: 'bot', botId: 'bot_patch' },
    })
    expect(host.querySelector('[data-group-member="Patch"]')?.getAttribute('data-group-coordinator')).toBe('')
  })

  it('renders the unasked notice under a post with no turns', async () => {
    const host = await renderWorkspace(group({
      posts: [{
        id: 'gpost_quiet', groupId: 'grp_1', seq: 1, text: 'unaddressed',
        attachments: [], unasked: true, createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
      }],
    }))
    expect(host.querySelector('[data-group-unasked]')?.textContent)
      .toBe('No bot was asked. Mention one with @Name or change Replies.')
  })

  it('opens and stops a linked worker card from the room', async () => {
    const onOpenWorker = vi.fn()
    workersApi.stopBotWorker.mockResolvedValue({ worker: {} })
    const host = await renderWorkspace(group({
      posts: [{
        id: 'gpost_worker', groupId: 'grp_1', seq: 1, text: '@Nova start the worker',
        attachments: [], createdAt: '2026-12-01T10:00:00Z',
        turns: [{
          id: 'gturn_worker', postId: 'gpost_worker', groupId: 'grp_1', memberId: 'gmem_nova',
          memberName: 'Nova', memberRole: 'Coordinator', avatarShape: 'orb', avatarColor: 'ink',
          depth: 0, attempt: 1, status: 'completed', triggerKind: 'mention',
          replyText: 'Started the worker.', createdAt: '2026-12-01T10:00:00Z',
          startedAt: '2026-12-01T10:00:01Z', endedAt: '2026-12-01T10:00:02Z',
          updatedAt: '2026-12-01T10:00:02Z',
          workers: [{
            id: 'wrk_1', title: 'IT-003 prototype', status: 'running',
            branch: 'icode/it-003-composer-prototype', hostId: 'hst_1', repoId: 'repo_1',
            worktreeId: 'wt_1', sessionId: 'ses_1', botHostId: 'hst_local', botId: 'bot_nova',
            createdAt: '2026-12-01T10:00:00Z',
          }],
        }],
        receipts: [],
      }],
    }), { onOpenWorker })
    const open = host.querySelector<HTMLButtonElement>('[data-group-worker="wrk_1"] .group-turn-worker-main')
    await act(async () => { open?.click() })
    await flush()
    expect(onOpenWorker).toHaveBeenCalledWith(expect.objectContaining({ id: 'wrk_1' }))
    const stop = host.querySelector<HTMLButtonElement>('button[aria-label="Stop worker IT-003 prototype"]')
    await act(async () => { stop?.click() })
    await flush()
    expect(workersApi.stopBotWorker).toHaveBeenCalledWith('hst_local', 'bot_nova', 'wrk_1')
  })

  it('hides Jump to latest at the bottom, follows new content, and stops following when scrolled up', async () => {
    let resolvePost: (value: unknown) => void = () => {}
    groupsApi.createBotGroupPost.mockImplementation(() => new Promise((resolve) => {
      resolvePost = resolve
    }))
    const host = await renderWorkspace(group({
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova hello',
        attachments: [], createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
      }],
    }))
    const viewport = host.querySelector('.chat-viewport')
    const jump = jumpButton(host)
    expect(jump.parentElement).toBe(viewport)
    expect(jump.className).toContain('chat-jump')
    expect(jump.getAttribute('aria-label')).toBe('Jump to latest')
    expect(jump.getAttribute('data-shown')).toBe('false')
    expect(jump.getAttribute('aria-hidden')).toBe('true')
    expect(jump.hasAttribute('inert')).toBe(true)
    expect(jump.tabIndex).toBe(-1)

    const scroll = scrollElement(host)
    const metrics: ScrollMetrics = { scrollHeight: 1200, clientHeight: 400 }
    setScrollMetrics(scroll, metrics)
    await scrollTo(scroll, 800)

    metrics.scrollHeight = 1500
    const textarea = host.querySelector('textarea')!
    await act(async () => { setTextareaValue(textarea, '@Nova pinned follow-up') })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.click() })
    await flush()
    expect(host.querySelector('.chat-pending')).not.toBeNull()
    expect(scroll.scrollTop).toBe(1500)
    expect(jump.getAttribute('data-shown')).toBe('false')

    await scrollTo(scroll, 300)
    expect(jump.getAttribute('data-shown')).toBe('true')
    expect(jump.getAttribute('aria-hidden')).toBeNull()
    expect(jump.hasAttribute('inert')).toBe(false)
    expect(jump.tabIndex).toBe(0)

    metrics.scrollHeight = 1800
    await act(async () => {
      resolvePost({
        group: group({
          posts: [
            {
              id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova hello',
              attachments: [], createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
            },
            {
              id: 'gpost_2', groupId: 'grp_1', seq: 2, text: '@Nova pinned follow-up',
              attachments: [], createdAt: '2026-12-01T10:00:01Z',
              turns: [], receipts: [],
            },
          ],
        }),
      })
    })
    await flush()
    expect(host.querySelector('.chat-pending')).toBeNull()
    expect(scroll.scrollTop).toBe(300)
    expect(jump.getAttribute('data-shown')).toBe('true')

    await act(async () => { jump.click() })
    await flush()
    expect(scroll.scrollTop).toBe(1800)
    expect(jump.getAttribute('data-shown')).toBe('false')
    expect(jump.getAttribute('aria-hidden')).toBe('true')
    expect(jump.hasAttribute('inert')).toBe(true)
    expect(jump.tabIndex).toBe(-1)
  })

  it('uses the same 90px at-bottom threshold as 1:1 chat', async () => {
    const host = await renderWorkspace(group())
    const scroll = scrollElement(host)
    const metrics: ScrollMetrics = { scrollHeight: 1000, clientHeight: 400 }
    setScrollMetrics(scroll, metrics)
    const jump = jumpButton(host)

    await scrollTo(scroll, 510)
    expect(jump.getAttribute('data-shown')).toBe('false')
    await scrollTo(scroll, 509)
    expect(jump.getAttribute('data-shown')).toBe('true')
    await scrollTo(scroll, 600)
    expect(jump.getAttribute('data-shown')).toBe('false')
  })

  it('resets to pinned and the bottom when the room changes', async () => {
    const first = group({
      id: 'grp_1',
      posts: [{
        id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Nova first room',
        attachments: [], createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
      }],
    })
    const second = group({
      id: 'grp_2', name: 'Second room',
      posts: [{
        id: 'gpost_2', groupId: 'grp_2', seq: 1, text: '@Nova second room',
        attachments: [], createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
      }],
    })
    groupsApi.getBotGroup.mockImplementation((id: string) => Promise.resolve({
      group: id === second.id ? second : first,
    }))
    let resolvePost: (value: unknown) => void = () => {}
    groupsApi.createBotGroupPost.mockImplementation(() => new Promise((resolve) => {
      resolvePost = resolve
    }))
    container = document.createElement('div')
    document.body.appendChild(container)
    const host = container
    root = createRoot(host)
    const props = workspaceProps(first)
    await act(async () => { root?.render(createElement(BotGroupWorkspace, props)) })
    await flush()
    const initialScroll = scrollElement(host)
    setScrollMetrics(initialScroll, { scrollHeight: 1000, clientHeight: 400 })
    await scrollTo(initialScroll, 200)
    expect(jumpButton(host).getAttribute('data-shown')).toBe('true')

    await act(async () => {
      root?.render(createElement(BotGroupWorkspace, { ...props, groupId: second.id }))
    })
    await flush()
    expect(host.querySelector('header')?.textContent).toContain('Second room')
    const jump = jumpButton(host)
    expect(jump.getAttribute('data-shown')).toBe('false')
    expect(jump.getAttribute('aria-hidden')).toBe('true')

    const switchedScroll = scrollElement(host)
    const metrics: ScrollMetrics = { scrollHeight: 1400, clientHeight: 400 }
    setScrollMetrics(switchedScroll, metrics)
    const textarea = host.querySelector('textarea')!
    await act(async () => { setTextareaValue(textarea, '@Nova second room follow-up') })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.click() })
    await flush()
    expect(switchedScroll.scrollTop).toBe(1400)
    expect(jump.getAttribute('data-shown')).toBe('false')
    await act(async () => {
      resolvePost({
        group: group({
          id: 'grp_2', name: 'Second room',
          posts: [
            ...second.posts,
            {
              id: 'gpost_3', groupId: 'grp_2', seq: 2, text: '@Nova second room follow-up',
              attachments: [], createdAt: '2026-12-01T10:00:01Z',
              turns: [], receipts: [],
            },
          ],
        }),
      })
    })
    await flush()
  })

  it('shows earlier-page loading errors with a retry action', async () => {
    const post = (seq: number, text: string) => ({
      id: `gpost_${seq}`, groupId: 'grp_1', seq, text,
      attachments: [], createdAt: '2026-12-01T10:00:00Z', turns: [], receipts: [],
    })
    groupsApi.getBotGroupTranscript.mockRejectedValueOnce(new Error('Network down'))
    groupsApi.getBotGroupTranscript.mockResolvedValueOnce({
      posts: [post(1, 'Older message')], hasEarlier: false, beforeSequence: 1,
    })
    const host = await renderWorkspace(group({
      hasEarlier: true,
      posts: [post(2, 'Latest message'), post(3, 'Newest message')],
    }))
    const loadEarlier = host.querySelector<HTMLButtonElement>('[data-group-load-earlier] button')
    expect(loadEarlier?.textContent).toContain('Load earlier messages')
    await act(async () => { loadEarlier?.click() })
    await flush()
    expect(host.querySelector('[data-group-load-earlier] [role="alert"]')?.textContent)
      .toContain('Network down')
    const retry = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-group-load-earlier] button'))
      .find((button) => button.textContent?.trim() === 'Retry')
    expect(retry).toBeDefined()
    await act(async () => { retry?.click() })
    await flush()
    expect(host.textContent).toContain('Older message')
    expect(groupsApi.getBotGroupTranscript).toHaveBeenCalledWith('grp_1', expect.objectContaining({
      beforeSequence: 2, limit: 40,
    }))
  })
})
