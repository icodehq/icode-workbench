import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMember } from '@shared/client/types/group'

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
  botGroupImagePreviewPath: vi.fn(),
  stopBotGroupTurn: vi.fn(),
  resumeBotGroupQueue: vi.fn(),
  sendBotGroupTurnNow: vi.fn(),
  steerBotGroupTurn: vi.fn(),
  deleteBotGroupQueuedTurn: vi.fn(),
  updateBotGroupQueuedTurn: vi.fn(),
}))
const workersApi = vi.hoisted(() => ({ stopBotWorker: vi.fn() }))
const sessionApi = vi.hoisted(() => ({ getSession: vi.fn(), updateSession: vi.fn() }))
const harnessApi = vi.hoisted(() => ({ listHarnesses: vi.fn() }))
const chatApi = vi.hoisted(() => ({
  getChatHistory: vi.fn(),
  getSubagentChatHistory: vi.fn(),
  listChatQueue: vi.fn(),
  listChatAttachments: vi.fn(),
  promptSession: vi.fn(),
  cancelChatTurn: vi.fn(),
  respondChatPermission: vi.fn(),
  respondChatQuestion: vi.fn(),
  deleteChatAttachment: vi.fn(),
  deleteQueuedChatPrompt: vi.fn(),
  listChatCommands: vi.fn(),
  resumeChatQueue: vi.fn(),
  sendQueuedChatPrompt: vi.fn(),
  steerChat: vi.fn(),
  steerQueuedChatPrompt: vi.fn(),
  stopBackgroundTask: vi.fn(),
  updateQueuedChatPrompt: vi.fn(),
  uploadChatAttachment: vi.fn(),
  chatAttachmentPreviewPath: vi.fn(() => ''),
}))

vi.mock('@shared/client/api/groups', () => groupsApi)
vi.mock('@shared/client/api/workers', () => workersApi)
vi.mock('@shared/client/api/sessions', () => sessionApi)
vi.mock('@shared/client/api/harnesses', () => harnessApi)
vi.mock('@shared/client/api/chat', () => chatApi)
vi.mock('./use-group-events', () => ({ useGroupEvents: () => false }))

vi.mock('../bot/BotFileViewer', async () => {
  const { createElement: h } = await import('react')
  return {
    BotFileViewer: (props: {
      path: string
      hostId: string
      botId: string
      rootLabel?: string
    }) => h('div', {
      'data-test-file-viewer': props.path,
      'data-test-viewer-host': props.hostId,
      'data-test-viewer-bot': props.botId,
      'data-test-viewer-label': props.rootLabel ?? '',
    }),
  }
})

vi.mock('./BotGroupFilesPanel', async () => {
  const { createElement: h } = await import('react')
  return {
    BotGroupFilesPanel: (props: {
      group: BotGroup
      activeFileKey: string | null
      onOpenGroupFile: (path: string) => void
      onOpenMemberFile: (member: BotGroupMember, path: string) => void
    }) => {
      const scribe = props.group.members.find((member) => member.id === 'gmem_scribe')
        ?? props.group.members[0]
      return h('div', { 'data-test-group-files-panel': '' },
        h('button', {
          type: 'button',
          'data-test-open-group': '',
          onClick: () => props.onOpenGroupFile('notes/plan.md'),
        }, 'Open group file'),
        h('button', {
          type: 'button',
          'data-test-open-member': '',
          onClick: () => {
            if (scribe !== undefined) props.onOpenMemberFile(scribe, 'drafts/outline.md')
          },
        }, 'Open member file'),
        h('span', { 'data-test-active-key': props.activeFileKey ?? '' }),
      )
    },
  }
})

import { BotGroupWorkspace } from './BotGroupWorkspace'
import {
  BOT_WORKSPACE_STATE_STORAGE_KEY,
  groupWorkspaceStateKey,
  readGroupWorkspaceState,
  writeGroupWorkspaceState,
  type GroupFileTab,
} from '../bot-workspace-state'
import { ApiError } from '@shared/client/api/client'

let root: Root | null = null
let container: HTMLDivElement | null = null

const STAMP = '2026-12-01T10:00:00Z'

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
})

function member(
  id: string,
  overrides: Partial<BotGroupMember> = {},
): BotGroupMember {
  return {
    id,
    botHostId: 'hst_local',
    botId: `bot_${id.replace('gmem_', '')}`,
    name: id.replace('gmem_', ''),
    role: 'Maintainer',
    avatarShape: 'orb',
    avatarColor: 'ink',
    hostName: 'Ubuntu WSL',
    hostOnline: true,
    presence: 'idle',
    joinedAt: STAMP,
    ...overrides,
  }
}

function members(): BotGroupMember[] {
  return [
    member('gmem_nova', { name: 'Nova', role: 'Coordinator' }),
    member('gmem_patch', { name: 'Patch' }),
    member('gmem_scribe', {
      name: 'Scribe', botHostId: 'hst_remote', botId: 'bot_scribe',
      hostName: 'Studio Mac', role: 'Writer',
    }),
  ]
}

function group(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp_1',
    name: 'Release room',
    hostId: 'hst_local',
    hostName: 'Ubuntu WSL',
    hostOnline: true,
    folder: 'group-release-room',
    workspacePath: '/home/u/.icode/host/hst_local/bots/group-release-room',
    stopped: false,
    replyMode: { kind: 'bot', botId: 'bot_nova' },
    localMemberCount: 2,
    createdAt: STAMP,
    updatedAt: STAMP,
    members: members(),
    posts: [],
    pendingRequests: [],
    ...overrides,
  }
}

function fakeSource() {
  return {
    key: 'group:source',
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

async function clickElement(element: Element | null | undefined): Promise<void> {
  if (element === null || element === undefined) throw new Error('element not found')
  await act(async () => { (element as HTMLElement).click() })
  await flush()
}

function tablist(host: HTMLElement): HTMLElement {
  const list = host.querySelector<HTMLElement>('[role="tablist"][aria-label="Group workspace tabs"]')
  if (list === null) throw new Error('group workspace tabs not found')
  return list
}

function tabLabels(host: HTMLElement): string[] {
  return Array.from(tablist(host).querySelectorAll<HTMLElement>('[role="tab"]'))
    .map((tab) => tab.textContent?.trim() ?? '')
}

function sidebar(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>('aside[aria-label="Group sidebar"]')
}

function sidebarTab(host: HTMLElement, label: string): HTMLButtonElement {
  const tab = Array.from(
    host.querySelectorAll<HTMLButtonElement>('aside[aria-label="Group sidebar"] [role="tab"]'),
  ).find((entry) => entry.textContent?.includes(label))
  if (tab === undefined) throw new Error(`sidebar tab not found: ${label}`)
  return tab
}

function panelToggle(host: HTMLElement): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('header button[aria-label^="Side panel:"]')
  if (button === null) throw new Error('side panel toggle not found')
  return button
}

function viewerPath(host: HTMLElement): string | null {
  return host.querySelector<HTMLElement>('[data-test-file-viewer]')
    ?.getAttribute('data-test-file-viewer') ?? null
}

function storedState(groupId = 'grp_1') {
  return readGroupWorkspaceState(groupId)
}

beforeEach(() => {
  window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
  for (const fn of Object.values(groupsApi)) fn.mockReset()
  for (const fn of Object.values(workersApi)) fn.mockReset()
  for (const fn of Object.values(sessionApi)) fn.mockReset()
  for (const fn of Object.values(harnessApi)) fn.mockReset()
  for (const fn of Object.values(chatApi)) fn.mockReset()
  groupsApi.createGroupFileSource.mockImplementation(() => fakeSource())
  groupsApi.createGroupMemberFileSource.mockImplementation(() => fakeSource())
  groupsApi.getBotGroupTranscript.mockResolvedValue({ posts: [], hasEarlier: false })
  groupsApi.getBotGroupTurnRows.mockResolvedValue({ frozen: null })
  groupsApi.getBotGroupFileIndex.mockResolvedValue({ files: [], hasMore: false })
  groupsApi.getBotGroupItems.mockResolvedValue({ workers: [], recent: [] })
  sessionApi.getSession.mockResolvedValue({})
  harnessApi.listHarnesses.mockResolvedValue({ harnesses: [] })
  chatApi.listChatQueue.mockResolvedValue({ queue: [], pause: null })
  chatApi.listChatAttachments.mockResolvedValue({ attachments: [] })
  chatApi.getSubagentChatHistory.mockResolvedValue({ items: [], hasMore: false })
  chatApi.getChatHistory.mockResolvedValue({ turns: [], items: [], requests: [], hasMore: false })
})

describe('BotGroupWorkspace workspace-state restore', () => {
  it('restores file tabs, active file and side panel synchronously on mount', async () => {
    const g = group()
    const tabs: GroupFileTab[] = [
      { kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' },
      {
        kind: 'member',
        key: 'member:gmem_scribe:drafts/outline.md',
        path: 'drafts/outline.md',
        memberId: 'gmem_scribe',
        memberName: 'Scribe',
        hostId: 'hst_remote',
        botId: 'bot_scribe',
      },
    ]
    writeGroupWorkspaceState('grp_1', {
      fileTabs: { open: tabs, activeKey: tabs[1]!.key },
      sidePanel: 'files',
    })
    const host = await renderWorkspace(g)

    expect(tabLabels(host)).toEqual(['Room Chat', 'plan.md', 'Scribe · outline.md'])
    expect(viewerPath(host)).toBe('drafts/outline.md')
    expect(host.querySelector<HTMLElement>('[data-test-file-viewer]')
      ?.getAttribute('data-test-viewer-host')).toBe('hst_remote')
    expect(host.querySelector<HTMLElement>('[data-test-file-viewer]')
      ?.getAttribute('data-test-viewer-bot')).toBe('bot_scribe')
    expect(sidebar(host)).not.toBeNull()
    expect(sidebarTab(host, 'Files').getAttribute('aria-selected')).toBe('true')
  })

  it('restores a closed side panel and defaults to chat when the stored active tab is invalid', async () => {
    const g = group()
    window.localStorage.setItem(BOT_WORKSPACE_STATE_STORAGE_KEY, JSON.stringify({
      version: 1,
      spaces: {
        [groupWorkspaceStateKey('grp_1')]: {
          fileTabs: {
            open: [{ kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' }],
            activeKey: 'group:missing.md',
          },
          sidePanel: null,
          updatedAt: 5,
        },
      },
    }))
    const host = await renderWorkspace(g)

    expect(sidebar(host)).toBeNull()
    expect(tabLabels(host)).toEqual(['Room Chat', 'plan.md'])
    expect(tablist(host).querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Room Chat')
    expect(viewerPath(host)).toBeNull()
    expect(host.querySelector('textarea')).not.toBeNull()
  })

  it('keeps per-room and per-bot state independent', async () => {
    const first = group({ id: 'grp_1' })
    const second = group({ id: 'grp_2', name: 'Second room' })
    writeGroupWorkspaceState('grp_1', {
      fileTabs: {
        open: [{ kind: 'group', key: 'group:first.md', path: 'first.md' }],
        activeKey: 'group:first.md',
      },
      sidePanel: 'files',
    })
    writeGroupWorkspaceState('grp_2', {
      fileTabs: {
        open: [{ kind: 'group', key: 'group:second.md', path: 'second.md' }],
        activeKey: null,
      },
      sidePanel: 'members',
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
    expect(tabLabels(host)).toEqual(['Room Chat', 'first.md'])
    expect(viewerPath(host)).toBe('first.md')

    await act(async () => {
      root?.render(createElement(BotGroupWorkspace, { ...props, groupId: second.id }))
    })
    await flush()
    expect(host.querySelector('header')?.textContent).toContain('Second room')
    expect(tabLabels(host)).toEqual(['Room Chat', 'second.md'])
    expect(viewerPath(host)).toBeNull()
    expect(sidebarTab(host, 'Members').getAttribute('aria-selected')).toBe('true')
  })

  it('ignores corrupted stored state without failing to render', async () => {
    window.localStorage.setItem(BOT_WORKSPACE_STATE_STORAGE_KEY, '{not-json')
    const host = await renderWorkspace(group())
    expect(host.querySelector('header')?.textContent).toContain('Release room')
    expect(sidebarTab(host, 'Items').getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[aria-label="Group workspace tabs"]')).toBeNull()
  })
})

describe('BotGroupWorkspace workspace-state write-back', () => {
  it('persists open, select, close and side-panel changes', async () => {
    const host = await renderWorkspace(group())

    await clickElement(sidebarTab(host, 'Files'))
    expect(storedState()).toMatchObject({ sidePanel: 'files' })

    await clickElement(host.querySelector('[data-test-open-group]'))
    expect(storedState().fileTabs).toEqual({
      open: [{ kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' }],
      activeKey: 'group:notes/plan.md',
    })
    expect(viewerPath(host)).toBe('notes/plan.md')

    await clickElement(host.querySelector('[data-test-open-member]'))
    expect(storedState().fileTabs.open).toEqual([
      { kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' },
      {
        kind: 'member',
        key: 'member:gmem_scribe:drafts/outline.md',
        path: 'drafts/outline.md',
        memberId: 'gmem_scribe',
        memberName: 'Scribe',
        hostId: 'hst_remote',
        botId: 'bot_scribe',
      },
    ])
    expect(storedState().fileTabs.activeKey).toBe('member:gmem_scribe:drafts/outline.md')
    expect(tabLabels(host)).toEqual(['Room Chat', 'plan.md', 'Scribe · outline.md'])

    // Home Chat clears the active file but keeps open tabs.
    await clickElement(tablist(host).querySelector('[role="tab"]'))
    expect(storedState().fileTabs.activeKey).toBeNull()
    expect(storedState().fileTabs.open).toHaveLength(2)
    expect(host.querySelector('textarea')).not.toBeNull()

    // Selecting a tab in the strip persists the active key.
    const planTab = Array.from(tablist(host).querySelectorAll<HTMLElement>('[role="tab"]'))
      .find((tab) => tab.textContent?.includes('plan.md'))
    await clickElement(planTab)
    expect(storedState().fileTabs.activeKey).toBe('group:notes/plan.md')

    // Closing an inactive tab keeps the active tab.
    await clickElement(host.querySelector('button[aria-label="Close Scribe · outline.md"]'))
    expect(storedState().fileTabs).toEqual({
      open: [{ kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' }],
      activeKey: 'group:notes/plan.md',
    })

    // Closing the active tab returns to Chat and persists the empty/open state.
    await clickElement(host.querySelector('button[aria-label="Close plan.md"]'))
    expect(storedState().fileTabs).toEqual({ open: [], activeKey: null })
    expect(viewerPath(host)).toBeNull()
    expect(host.querySelector('[aria-label="Group workspace tabs"]')).toBeNull()

    // Closing and reopening the side panel persists each state.
    await clickElement(host.querySelector('button[aria-label="Close side panel"]'))
    expect(sidebar(host)).toBeNull()
    expect(storedState().sidePanel).toBeNull()
    await clickElement(panelToggle(host))
    expect(sidebarTab(host, 'Files').getAttribute('aria-selected')).toBe('true')
    expect(storedState().sidePanel).toBe('files')

    await clickElement(sidebarTab(host, 'Members'))
    expect(storedState().sidePanel).toBe('members')
  })

  it('persists tabs opened from chat file links', async () => {
    const g = group({
      posts: [{
        id: 'gpost_1',
        groupId: 'grp_1',
        seq: 1,
        text: '@Nova see notes/remote.md',
        attachments: [],
        createdAt: STAMP,
        receipts: [],
        turns: [{
          id: 'gturn_1',
          postId: 'gpost_1',
          groupId: 'grp_1',
          memberId: 'gmem_nova',
          memberName: 'Nova',
          memberRole: 'Coordinator',
          avatarShape: 'orb',
          avatarColor: 'ink',
          depth: 0,
          attempt: 1,
          status: 'completed',
          triggerKind: 'mention',
          replyText: 'See `notes/remote.md`.',
          createdAt: STAMP,
          startedAt: STAMP,
          endedAt: STAMP,
          updatedAt: STAMP,
        }],
      }],
    })
    groupsApi.getBotGroupFileIndex.mockResolvedValue({
      files: [{
        groupId: 'grp_1',
        memberId: 'gmem_nova',
        memberName: 'Nova',
        workspaceKind: 'bot',
        hostId: 'hst_local',
        botId: 'bot_nova',
        path: 'notes/remote.md',
        change: 'created',
        updatedAt: STAMP,
      }],
      hasMore: false,
    })
    const host = await renderWorkspace(g)
    const link = host.querySelector<HTMLButtonElement>('button.chat-file-link')
    expect(link).not.toBeNull()
    await clickElement(link)
    await flush()
    expect(storedState().fileTabs).toEqual({
      open: [{
        kind: 'member',
        key: 'member:gmem_nova:notes/remote.md',
        path: 'notes/remote.md',
        memberId: 'gmem_nova',
        memberName: 'Nova',
        hostId: 'hst_local',
        botId: 'bot_nova',
      }],
      activeKey: 'member:gmem_nova:notes/remote.md',
    })
  })
})

describe('BotGroupWorkspace member tab reconciliation', () => {
  it('refreshes surviving member tabs with the latest name, host and bot on load', async () => {
    writeGroupWorkspaceState('grp_1', {
      fileTabs: {
        open: [
          { kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' },
          {
            kind: 'member',
            key: 'member:gmem_nova:notes/nova.md',
            path: 'notes/nova.md',
            memberId: 'gmem_nova',
            memberName: 'Old Nova',
            hostId: 'hst_old',
            botId: 'bot_old',
          },
        ],
        activeKey: 'member:gmem_nova:notes/nova.md',
      },
      sidePanel: 'files',
    })
    const host = await renderWorkspace(group())
    expect(storedState().fileTabs.open[1]).toEqual({
      kind: 'member',
      key: 'member:gmem_nova:notes/nova.md',
      path: 'notes/nova.md',
      memberId: 'gmem_nova',
      memberName: 'Nova',
      hostId: 'hst_local',
      botId: 'bot_nova',
    })
    expect(tabLabels(host)).toEqual(['Room Chat', 'plan.md', 'Nova · nova.md'])
    expect(viewerPath(host)).toBe('notes/nova.md')
    expect(host.querySelector<HTMLElement>('[data-test-file-viewer]')
      ?.getAttribute('data-test-viewer-host')).toBe('hst_local')
    expect(host.querySelector<HTMLElement>('[data-test-file-viewer]')
      ?.getAttribute('data-test-viewer-label')).toBe('Nova')
    expect(storedState().sidePanel).toBe('files')
  })

  it('drops a removed member tab, keeps group tabs and moves active to the adjacent tab', async () => {
    const g = group()
    const tabs: GroupFileTab[] = [
      { kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' },
      {
        kind: 'member',
        key: 'member:gmem_patch:notes/patch.md',
        path: 'notes/patch.md',
        memberId: 'gmem_patch',
        memberName: 'Patch',
        hostId: 'hst_local',
        botId: 'bot_patch',
      },
      {
        kind: 'member',
        key: 'member:gmem_scribe:drafts/outline.md',
        path: 'drafts/outline.md',
        memberId: 'gmem_scribe',
        memberName: 'Scribe',
        hostId: 'hst_remote',
        botId: 'bot_scribe',
      },
    ]
    writeGroupWorkspaceState('grp_1', {
      fileTabs: { open: tabs, activeKey: tabs[1]!.key },
      sidePanel: 'members',
    })
    const withoutPatch = group({ members: members().filter((entry) => entry.id !== 'gmem_patch') })
    groupsApi.removeBotGroupMember.mockResolvedValue({ group: withoutPatch })
    const host = await renderWorkspace(g)

    expect(tabLabels(host)).toEqual(['Room Chat', 'plan.md', 'Patch · patch.md', 'Scribe · outline.md'])
    await act(async () => {
      host.querySelector<HTMLElement>('[data-group-member="Patch"]')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    const menuItem = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === 'Remove Patch from room…')
    expect(menuItem).toBeDefined()
    await clickElement(menuItem)

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog?.textContent).toContain('Remove Patch from Release room?')
    const confirm = Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .find((button) => button.textContent?.trim() === 'Remove')
    await clickElement(confirm)
    await flush()

    expect(groupsApi.removeBotGroupMember).toHaveBeenCalledWith('grp_1', 'gmem_patch')
    expect(storedState().fileTabs.open).toEqual([
      { kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' },
      {
        kind: 'member',
        key: 'member:gmem_scribe:drafts/outline.md',
        path: 'drafts/outline.md',
        memberId: 'gmem_scribe',
        memberName: 'Scribe',
        hostId: 'hst_remote',
        botId: 'bot_scribe',
      },
    ])
    // The active tab was dropped; the next surviving tab becomes active.
    expect(storedState().fileTabs.activeKey).toBe('member:gmem_scribe:drafts/outline.md')
    expect(tabLabels(host)).toEqual(['Room Chat', 'plan.md', 'Scribe · outline.md'])
    expect(viewerPath(host)).toBe('drafts/outline.md')
  })

  it('keeps member tabs when removing a member fails', async () => {
    const g = group()
    const patchTab: GroupFileTab = {
      kind: 'member',
      key: 'member:gmem_patch:notes/patch.md',
      path: 'notes/patch.md',
      memberId: 'gmem_patch',
      memberName: 'Patch',
      hostId: 'hst_local',
      botId: 'bot_patch',
    }
    writeGroupWorkspaceState('grp_1', {
      fileTabs: { open: [patchTab], activeKey: patchTab.key },
      sidePanel: 'members',
    })
    groupsApi.removeBotGroupMember.mockRejectedValueOnce(new Error('Network down'))
    const host = await renderWorkspace(g)

    await act(async () => {
      host.querySelector<HTMLElement>('[data-group-member="Patch"]')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    })
    const menuItem = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === 'Remove Patch from room…')
    await clickElement(menuItem)
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    const confirm = Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .find((button) => button.textContent?.trim() === 'Remove')
    await clickElement(confirm)
    await flush()

    expect(groupsApi.removeBotGroupMember).toHaveBeenCalledTimes(1)
    expect(storedState().fileTabs).toEqual({ open: [patchTab], activeKey: patchTab.key })
    expect(tabLabels(host)).toEqual(['Room Chat', 'Patch · patch.md'])
    expect(viewerPath(host)).toBe('notes/patch.md')
  })

  it('preserves stored state when the room fails to load', async () => {
    const tabs: GroupFileTab[] = [{
      kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md',
    }]
    writeGroupWorkspaceState('grp_1', {
      fileTabs: { open: tabs, activeKey: tabs[0]!.key },
      sidePanel: 'files',
    })
    groupsApi.getBotGroup.mockRejectedValue(new Error('Network down'))
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(BotGroupWorkspace, workspaceProps(group())))
    })
    await flush()

    expect(container.textContent).toContain('Could not open this room.')
    expect(storedState()).toEqual({
      fileTabs: { open: tabs, activeKey: 'group:notes/plan.md' },
      sidePanel: 'files',
    })
  })

  it('preserves stored state when the room no longer exists', async () => {
    writeGroupWorkspaceState('grp_1', {
      fileTabs: {
        open: [{ kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' }],
        activeKey: null,
      },
      sidePanel: 'members',
    })
    groupsApi.getBotGroup.mockRejectedValue(new ApiError(404, 'group_not_found', 'gone'))
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(BotGroupWorkspace, workspaceProps(group())))
    })
    await flush()

    expect(container.textContent).toContain('This group is no longer available.')
    expect(storedState().fileTabs.open).toHaveLength(1)
    expect(storedState().sidePanel).toBe('members')
  })
})
