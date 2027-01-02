import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '@shared/client/types/bot'
import type { BotGroupSummary } from '@shared/client/types/group'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import type { BotWorker } from '@shared/client/types/worker'
import { BotSidebar } from './BotSidebar'
import { setLocale } from './i18n'
import {
  BOT_FOLDERS_INVALID_KEY,
  BOT_FOLDERS_STORAGE_KEY,
  folderSlot,
  groupRoomKey,
  type BotFolderLayout,
} from './bot-folders'
import type { BotEntry } from './use-bot-directory'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  document.querySelectorAll('[role="menu"]').forEach((node) => node.remove())
  document.querySelectorAll('[role="dialog"]').forEach((node) => node.remove())
  window.localStorage.clear()
  setLocale('en')
})

const BOT_A = 'hst_local:bot_a'
const BOT_B = 'hst_local:bot_b'
const BOT_C = 'hst_local:bot_c'
const ROOM_1 = 'group:hst_local:grp_1'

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

function localHost(online = true): Host {
  return {
    id: 'hst_local', name: 'Ubuntu WSL', online, platform: 'linux', arch: 'amd64', version: 'test',
    revoked: false, lastSeenAt: null,
  }
}

function homeChat(botId: string, activity: 'needs' | 'working' | 'idle' | 'stopped'): Session {
  return {
    id: `ses_${botId}_home`, worktreeId: '', title: botId, kind: 'chat', harness: 'claude',
    providerId: '', permissionMode: 'ask',
    state: activity === 'stopped' ? 'exited' : 'live',
    exitCode: null, exitRequested: activity === 'stopped', error: null, resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    botId, botHome: true, archived: false,
    activity: {
      state: activity === 'needs' ? 'waiting' : activity === 'working' ? 'working' : activity === 'stopped' ? 'unknown' : 'idle',
      toolName: null, unread: false, outcome: null, since: 0, source: 'hook',
      prompt: null, message: null,
      attentionKind: activity === 'needs' ? 'permission' : null, subagents: [],
    },
  } as unknown as Session
}

function botEntry(
  id: string,
  name: string,
  options: { activity?: 'needs' | 'working' | 'idle' | 'stopped'; role?: string; online?: boolean } = {},
): BotEntry {
  const bot: Bot = {
    id, name, role: options.role ?? 'Helper', avatarShape: 'orb', avatarColor: 'ink',
    harness: 'claude', providerId: '', permissionMode: 'ask', model: '', instructions: '',
    workspacePath: `/home/ubuntu/.icode/bots/${id}`, workspaceManaged: true,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }
  return {
    key: `hst_local:${id}`,
    host: localHost(options.online ?? true),
    bot,
    chats: options.activity === undefined ? [] : [homeChat(id, options.activity)],
    workers: [],
  }
}

function folder(
  id: string,
  name: string,
  keys: string[] = [],
  folded = false,
  icon?: string,
) {
  return { id, name, ...(icon === undefined ? {} : { icon }), folded, keys }
}

function layout(overrides: Partial<BotFolderLayout> = {}): BotFolderLayout {
  return { version: 1, folders: [], root: [], ...overrides }
}

function seedLayout(value: BotFolderLayout | string): void {
  window.localStorage.setItem(
    BOT_FOLDERS_STORAGE_KEY,
    typeof value === 'string' ? value : JSON.stringify(value),
  )
}

function storedLayout(): BotFolderLayout {
  const raw = window.localStorage.getItem(BOT_FOLDERS_STORAGE_KEY)
  if (raw === null) throw new Error('stored layout missing')
  return JSON.parse(raw) as BotFolderLayout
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

async function unmountSidebar(): Promise<void> {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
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

function bot(id: string, name: string, role = 'Coordinator'): Bot {
  return {
    id, name, role, avatarShape: 'orb', avatarColor: 'ink', harness: 'claude',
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

function entry(
  name: string,
  overrides: { chats?: Session[]; workers?: BotWorker[]; host?: Host; role?: string } = {},
): BotEntry {
  const targetHost = overrides.host ?? host()
  const targetBot = bot(`bot_${name.toLowerCase()}`, name, overrides.role)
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
    expect(rows.map((row) => row.getAttribute('data-activity')))
      .toEqual(['idle', 'idle', 'stopped', 'idle'])
    // Quiet states print no Idle/Stopped text and draw no avatar badge.
    for (const row of rows) {
      expect(row.querySelector('.bot-state-row')).toBeNull()
      expect(row.querySelector('.bot-avatar-status')).toBeNull()
      expect(row.querySelector('.bot-needs-badge')).toBeNull()
      expect(row.textContent).not.toMatch(/Idle|Stopped/u)
    }
  })

  it('keeps Working and Needs you from the Bot Chat itself on avatar badges and needs badges', async () => {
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
    expect(rows.map((row) => row.getAttribute('data-activity')))
      .toEqual(['working', 'needs', 'offline'])
    expect(rows.map((row) => row.querySelector('.bot-avatar-status')?.getAttribute('data-activity')))
      .toEqual(['working', 'needs', 'offline'])
    expect(rows[0]?.querySelector('.bot-avatar-status')?.getAttribute('aria-label')).toBe('Working')
    expect(rows[1]?.querySelector('.bot-avatar-status')?.getAttribute('aria-label')).toBe('Needs you')
    expect(rows[2]?.querySelector('.bot-avatar-status')?.getAttribute('aria-label')).toBe('Offline')
    const needsBadge = rows[1]?.querySelector<HTMLElement>('.bot-needs-badge')
    expect(needsBadge?.textContent).toBe('1')
    expect(needsBadge?.getAttribute('aria-label')).toBe('1 needs you')
    expect(needsBadge?.getAttribute('title')).toBe('1 needs you')
    // Status words are never printed in the row body.
    expect(rows[0]?.textContent).not.toContain('Working')
    expect(rows[1]?.textContent).not.toContain('Needs you')
    expect(rows[2]?.textContent).not.toContain('Offline')
  })

  it('renders the two-line row structure with role · host and a full-name tooltip', async () => {
    const longName = 'Remy (iCode Workbench Product Engineering)'
    await renderSidebar({
      entries: [entry(longName, { chats: [chat()], role: 'Product lead' })],
      groups: [],
    })
    const row = botRows()[0]!
    const name = row.querySelector<HTMLElement>('.bot-row-name')
    expect(row.querySelector('.bot-row-body')).not.toBeNull()
    expect(row.querySelector('.bot-row-top')).not.toBeNull()
    expect(name?.textContent).toBe(longName)
    expect(name?.getAttribute('title')).toBe(longName)
    expect(row.querySelector('.bot-row-meta')?.textContent).toBe('Product lead · Ubuntu WSL')
    expect(row.querySelector('.bot-row-avatar')).not.toBeNull()
  })

  it('caps the needs badge at 999+', async () => {
    await renderSidebar({
      entries: [],
      groups: [summary({ needsYouCount: 1200 })],
    })
    const row = groupRow()
    expect(row.querySelector('.bot-needs-badge')?.textContent).toBe('999+')
  })

  it('localizes the row aria labels while keeping quiet statuses out of the text', async () => {
    setLocale('zh-CN')
    await renderSidebar({
      entries: [
        entry('Nova', { chats: [chat()], role: '产品负责人' }),
        entry('Forge', { chats: [chat()], host: host(false) }),
        entry('Patch', {
          chats: [chat({ activity: { ...chat().activity!, state: 'working' } })],
        }),
      ],
      groups: [summary({ needsYouCount: 2 })],
    })
    const rows = botRows()
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Nova，空闲',
      'Forge，离线',
      'Patch，工作中',
    ])
    expect(rows[0]?.textContent).not.toContain('空闲')
    expect(rows[1]?.textContent).not.toContain('离线')
    expect(rows[2]?.textContent).not.toContain('工作中')
    expect(rows[2]?.querySelector('.bot-avatar-status')?.getAttribute('aria-label')).toBe('工作中')
    expect(rows[1]?.querySelector('.bot-avatar-status')?.getAttribute('aria-label')).toBe('离线')
    expect(groupRow().getAttribute('aria-label')).toBe('Release room，需要你')
    expect(groupRow().querySelector('.bot-needs-badge')?.getAttribute('aria-label')).toBe('2 个需要你')
    expect(groupRow().textContent).not.toContain('需要你')
    expect(rows[0]?.querySelector('.bot-row-meta')?.textContent).toBe('产品负责人 · Ubuntu WSL')
  })
})

function menuItem(label: string): HTMLButtonElement {
  const item = menuItems().find((entry) => entry.textContent?.trim() === label)
  if (item === undefined) throw new Error(`menu item missing: ${label}`)
  return item
}

function rowByKey(host: HTMLElement, key: string): HTMLElement {
  const row = Array.from(host.querySelectorAll<HTMLElement>('[data-row-key]'))
    .find((element) => element.getAttribute('data-row-key') === key)
  if (row === undefined) throw new Error(`row missing: ${key}`)
  return row
}

function buttonByLabel(host: ParentNode, label: string): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
    .find((element) => element.getAttribute('aria-label') === label)
  if (button === undefined) throw new Error(`button missing: ${label}`)
  return button
}

function dialog(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[role="dialog"]')
  if (element === null) throw new Error('dialog missing')
  return element
}

function dialogButton(label: string): HTMLButtonElement {
  const button = Array.from(dialog().querySelectorAll<HTMLButtonElement>('button'))
    .find((element) => (
      element.getAttribute('aria-label') === label || element.textContent?.trim() === label
    ))
  if (button === undefined) throw new Error(`dialog button missing: ${label}`)
  return button
}

async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function folderNameInput(): HTMLInputElement {
  const input = dialog().querySelector<HTMLInputElement>('input[aria-label="Folder name"]')
  if (input === null) throw new Error('folder name input missing')
  return input
}

function itemCheckbox(key: string): HTMLInputElement {
  const input = dialog().querySelector<HTMLInputElement>(`input[data-item-key="${key}"]`)
  if (input === null) throw new Error(`item checkbox missing: ${key}`)
  return input
}

function makeDragEvent(
  type: string,
  init: { clientY?: number; clientX?: number; relatedTarget?: EventTarget | null } = {},
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const store = new Map<string, string>()
  const dataTransfer = {
    effectAllowed: 'all',
    dropEffect: 'none',
    setData: (format: string, value: string) => { store.set(format, value) },
    getData: (format: string) => store.get(format) ?? '',
  }
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  Object.defineProperty(event, 'clientY', { value: init.clientY ?? 0 })
  Object.defineProperty(event, 'clientX', { value: init.clientX ?? 0 })
  Object.defineProperty(event, 'relatedTarget', { value: init.relatedTarget ?? null })
  return event
}

function stubRect(element: Element, top = 100, height = 40): void {
  element.getBoundingClientRect = () => ({
    x: 0, y: top, top, left: 0, right: 320, bottom: top + height, width: 320, height,
    toJSON: () => ({}),
  }) as DOMRect
}

async function dragStart(element: HTMLElement): Promise<void> {
  await act(async () => { element.dispatchEvent(makeDragEvent('dragstart')) })
}

async function dragOver(element: HTMLElement, clientY: number, top = 100, height = 40): Promise<void> {
  stubRect(element, top, height)
  await act(async () => { element.dispatchEvent(makeDragEvent('dragover', { clientY })) })
}

async function dropOn(element: HTMLElement, clientY: number, top = 100, height = 40): Promise<void> {
  stubRect(element, top, height)
  await act(async () => { element.dispatchEvent(makeDragEvent('drop', { clientY })) })
}

async function dragEnd(element: HTMLElement): Promise<void> {
  await act(async () => { element.dispatchEvent(makeDragEvent('dragend')) })
}

async function click(element: Element): Promise<void> {
  await act(async () => { (element as HTMLElement).click() })
}

async function contextMenu(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 }))
  })
}

async function openNewMenu(): Promise<void> {
  await click(buttonByLabel(container!, 'New bot, group chat or folder'))
}

const FOLDER_TOP = 100
const FOLDER_HEIGHT = 40
const FOLDER_BEFORE_Y = FOLDER_TOP + 4
const FOLDER_MIDDLE_Y = FOLDER_TOP + FOLDER_HEIGHT / 2
const ROW_BEFORE_Y = FOLDER_TOP + 8
const ROW_AFTER_Y = FOLDER_TOP + 32

describe('BotSidebar group rooms', () => {
  it('renders rooms after bots with quiet rows, badges, and a two-line meta', async () => {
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
    // Quiet room: no status text, no badge, no status dot.
    expect(rows[0]?.textContent).not.toContain('Idle')
    expect(rows[0]?.querySelector('.bot-avatar-status')).toBeNull()
    expect(rows[0]?.querySelector('.bot-state-row')).toBeNull()
    // Working room: corner badge with tooltip/aria, never printed text.
    expect(rows[1]?.textContent).not.toContain('2 working')
    const workingBadge = rows[1]?.querySelector('.bot-avatar-status')
    expect(workingBadge?.getAttribute('data-activity')).toBe('working')
    expect(workingBadge?.getAttribute('aria-label')).toBe('2 working')
    // Offline room: corner badge only.
    expect(rows[2]?.querySelector('.bot-avatar-status')?.getAttribute('data-activity')).toBe('offline')
    expect(rows[2]?.textContent).not.toContain('Offline')
    expect(rows[0]?.querySelector('.bot-row-meta')?.textContent).toBe('1 member · Ubuntu WSL')
    expect(rows[0]?.title).toBe('Group chat · Nova')
    await act(async () => { rows[1]?.click() })
    expect(callbacks.onSelectGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_2' }))

    await openNewMenu()
    expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
      'New bot', 'New group chat', 'New folder',
    ])
    await click(menuItem('New group chat'))
    expect(callbacks.onNewGroup).toHaveBeenCalledTimes(1)
  })

  it('renders overlapping member faces with +N and an accessible name', async () => {
    const members = ['Nova', 'Patch', 'Forge', 'Scribe'].map((name, index) => ({
      id: `gmem_${index}`,
      botHostId: 'hst_local',
      botId: `bot_${name.toLowerCase()}`,
      name,
      role: 'Member',
      avatarShape: 'orb',
      avatarColor: 'ink',
      hostName: 'Ubuntu WSL',
      hostOnline: true,
      presence: 'idle' as const,
      joinedAt: '2026-12-01T10:00:00Z',
    }))
    await renderSidebar({ groups: [summary({ members })] })
    const row = groupRow()
    const faces = row.querySelector('.group-faces')
    expect(faces?.getAttribute('role')).toBe('img')
    expect(faces?.getAttribute('aria-label')).toBe('Nova, Patch, Forge +1')
    expect(faces?.querySelectorAll('.group-faces-brace')).toHaveLength(0)
    expect(faces?.querySelectorAll('.group-faces-avatar')).toHaveLength(3)
    expect(faces?.querySelector('.group-faces-more')?.textContent).toBe('+1')
    // No status text; group meta carries the member count and host.
    expect(row.querySelector('.bot-row-meta')?.textContent).toBe('4 members · Ubuntu WSL')
    expect(row.querySelector('.bot-avatar-status')).toBeNull()
  })

  it('shows a pale needs number badge with the room count', async () => {
    await renderSidebar({
      groups: [summary({ needsYouCount: 3 })],
    })
    const row = groupRow()
    expect(row.getAttribute('aria-label')).toBe('Release room, Needs you')
    const badge = row.querySelector('.bot-needs-badge')
    expect(badge?.textContent).toBe('3')
    expect(badge?.getAttribute('aria-label')).toBe('3 need you')
    expect(row.querySelector('.bot-avatar-status')?.getAttribute('data-activity')).toBe('needs')
    expect(row.textContent).not.toContain('Needs you')
  })

  it('opens the room context menu with existing and reorder actions', async () => {
    const callbacks = await renderSidebar()
    const row = groupRow()
    await contextMenu(row)
    const items = menuItems()
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      'Rename…', 'Manage members…', 'Stop room', 'Move up', 'Move down', 'Move to folder…', 'Delete group…',
    ])
    await act(async () => { items[0]?.click() })
    expect(callbacks.onRenameGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))

    await contextMenu(row)
    await act(async () => { menuItems()[1]?.click() })
    expect(callbacks.onManageGroupMembers).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))

    await contextMenu(row)
    await act(async () => { menuItems()[2]?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(callbacks.onStopGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))
    expect(document.body.textContent).toContain('Stopped Release room')

    await contextMenu(row)
    await act(async () => { menuItems()[6]?.click() })
    expect(callbacks.onRequestDeleteGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))
  })

  it('disables stop for an already stopped room and surfaces stop failures', async () => {
    await renderSidebar({ groups: [summary({ stopped: true })] })
    let row = groupRow()
    await contextMenu(row)
    expect(menuItems().find((item) => item.textContent?.trim() === 'Stop room')?.disabled).toBe(true)

    await unmountSidebar()
    const failing = await renderSidebar({
      groups: [summary()],
      onStopGroup: vi.fn().mockRejectedValue(new Error('The host is offline.')),
    })
    row = groupRow()
    await contextMenu(row)
    await act(async () => { menuItems().find((item) => item.textContent?.trim() === 'Stop room')?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(failing.onStopGroup).toHaveBeenCalled()
    expect(document.body.textContent).toContain('The host is offline.')
  })
})

describe('BotSidebar folders rendering and dialogs', () => {
  it('renders folders interleaved with bots and rooms, skips unknown keys, and shows an empty hint', async () => {
    const entries = [
      botEntry('bot_a', 'Nova', { activity: 'idle' }),
      botEntry('bot_b', 'Patch', { activity: 'idle' }),
    ]
    seedLayout(layout({
      folders: [
        folder('f1', 'Proof Folder', [BOT_B], false, '🚀'),
        folder('f2', 'Empty Folder', []),
      ],
      root: [ROOM_1, 'hst_local:bot_gone', folderSlot('f1'), BOT_A, folderSlot('f2')],
    }))
    await renderSidebar({ entries, groups: [summary()] })
    const ordered = Array.from(container!.querySelectorAll<HTMLElement>(
      'button.bot-row, [data-folder-row], [data-folder-empty]',
    )).map((element) => (
      element.getAttribute('data-row-key')
      ?? (element.hasAttribute('data-folder-empty') ? 'empty-hint' : element.textContent?.trim())
    ))
    expect(ordered).toEqual([
      ROOM_1,
      folderSlot('f1'),
      BOT_B,
      BOT_A,
      folderSlot('f2'),
      'empty-hint',
    ])
    const folderToggle = buttonByLabel(container!, 'Proof Folder, folder')
    expect(folderToggle.getAttribute('aria-expanded')).toBe('true')
    expect(folderToggle.textContent).toContain('Proof Folder')
    expect(folderToggle.textContent).toContain('🚀')
    expect(container!.querySelector('[data-folder-empty="f2"]')?.textContent).toContain('No bots or group chats')
    expect(storedLayout().folders).toHaveLength(2)
  })

  it('creates a folder with a name, icon, and members, rejecting empty and duplicate names', async () => {
    const callbacks = await renderSidebar({
      entries: [botEntry('bot_a', 'Nova', { activity: 'idle' }), botEntry('bot_b', 'Patch', { activity: 'idle' })],
      groups: [summary()],
    })
    const newMenu = buttonByLabel(container!, 'New bot, group chat or folder')
    expect(newMenu.getAttribute('aria-haspopup')).toBe('menu')
    await openNewMenu()
    await click(menuItem('New folder'))
    expect(dialog().textContent).toContain('New folder')
    expect(dialog().textContent).toContain('Folders can hold bots and group chats. Layout is synced with iCode.')

    await click(dialogButton('Create folder'))
    expect(dialog().textContent).toContain('Enter a folder name.')

    await setInputValue(folderNameInput(), 'Team')
    await click(dialog().querySelector<HTMLButtonElement>('button[aria-label="Icon: 🚀"]')!)
    await click(itemCheckbox(BOT_B))
    await click(itemCheckbox(ROOM_1))
    await click(dialogButton('Create folder'))
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    const stored = storedLayout()
    expect(stored.folders).toHaveLength(1)
    expect(stored.folders[0]).toMatchObject({ name: 'Team', icon: '🚀', folded: false, keys: [BOT_B, ROOM_1] })
    expect(stored.root).toEqual([BOT_A, folderSlot(stored.folders[0]!.id)])
    const folderToggle = buttonByLabel(container!, 'Team, folder')
    expect(folderToggle.textContent).toContain('🚀')
    const members = container!.querySelector(`[data-folder-members="${stored.folders[0]!.id}"]`)
    expect(members?.textContent).toContain('Patch')
    expect(members?.textContent).toContain('Release room')

    await openNewMenu()
    await click(menuItem('New folder'))
    await setInputValue(folderNameInput(), ' team ')
    await click(dialogButton('Create folder'))
    expect(dialog().textContent).toContain('A folder named “team” already exists.')
    expect(storedLayout().folders).toHaveLength(1)
    await click(dialogButton('Cancel'))
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await openNewMenu()
    await click(menuItem('New group chat'))
    expect(callbacks.onNewGroup).toHaveBeenCalledTimes(1)

    await openNewMenu()
    await click(menuItem('New bot'))
    expect(callbacks.onNewBot).toHaveBeenCalledTimes(1)
  })

  it('renames, changes the icon, edits members, and deletes a folder from its menu', async () => {
    seedLayout(layout({
      folders: [folder('f1', 'Team', [BOT_A], false, '🚀'), folder('f2', 'Other', [])],
      root: [folderSlot('f1'), BOT_B, folderSlot('f2'), ROOM_1],
    }))
    await renderSidebar({
      entries: [botEntry('bot_a', 'Nova', { activity: 'idle' }), botEntry('bot_b', 'Patch', { activity: 'idle' })],
      groups: [summary()],
    })

    await click(buttonByLabel(container!, 'Team folder actions'))
    expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
      'Add bots or group chats…', 'Rename folder…', 'Change icon…', 'Move up', 'Move down', 'Delete folder…',
    ])
    expect(menuItem('Move up').disabled).toBe(true)
    expect(menuItem('Move down').disabled).toBe(false)
    expect(menuItem('Delete folder…').className).toContain('text-danger')

    await click(menuItem('Rename folder…'))
    expect(folderNameInput().value).toBe('Team')
    await setInputValue(folderNameInput(), 'Squad')
    await click(dialogButton('Rename'))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(storedLayout().folders[0]?.name).toBe('Squad')
    expect(buttonByLabel(container!, 'Squad, folder')).toBeTruthy()

    await contextMenu(rowByKey(container!, folderSlot('f1')))
    await click(menuItem('Change icon…'))
    await click(dialog().querySelector<HTMLButtonElement>('button[aria-label="Icon: ⭐"]')!)
    await click(dialogButton('Save'))
    expect(storedLayout().folders[0]?.icon).toBe('⭐')
    expect(buttonByLabel(container!, 'Squad, folder').textContent).toContain('⭐')

    await click(buttonByLabel(container!, 'Squad folder actions'))
    await click(menuItem('Add bots or group chats…'))
    expect(itemCheckbox(BOT_A).checked).toBe(true)
    expect(itemCheckbox(BOT_B).checked).toBe(false)
    await click(itemCheckbox(BOT_A))
    await click(itemCheckbox(ROOM_1))
    await click(dialogButton('Save'))
    const afterMembers = storedLayout()
    expect(afterMembers.folders[0]?.keys).toEqual([ROOM_1])
    expect(afterMembers.root).toEqual([folderSlot('f1'), BOT_B, folderSlot('f2'), BOT_A])

    await click(buttonByLabel(container!, 'Squad folder actions'))
    await click(menuItem('Delete folder…'))
    expect(dialog().textContent).toContain("Only the folder is removed. Its bots and group chats stay and return to the root at this folder's position.")
    await click(dialogButton('Delete folder'))
    const afterDelete = storedLayout()
    expect(afterDelete.folders.map((entry) => entry.id)).toEqual(['f2'])
    expect(afterDelete.root).toEqual([ROOM_1, BOT_B, folderSlot('f2'), BOT_A])
    expect(container!.textContent).not.toContain('Squad')
    const folderBlock = rowByKey(container!, ROOM_1)
    expect(folderBlock.closest('[data-folder-block]')).toBeNull()
  })

  it('opens folder actions from the keyboard ContextMenu key', async () => {
    seedLayout(layout({ folders: [folder('f1', 'Team', [])], root: [folderSlot('f1')] }))
    await renderSidebar({ entries: [botEntry('bot_a', 'Nova')], groups: [] })
    const toggle = buttonByLabel(container!, 'Team, folder')
    await act(async () => {
      toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }))
    })
    expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Folder actions')
    expect(menuItems().map((item) => item.textContent?.trim())).toContain('Rename folder…')
  })
})

describe('BotSidebar menus for moves', () => {
  it('reorders folders and rows with Move up / Move down and moves keys with Move to folder…', async () => {
    seedLayout(layout({
      folders: [folder('f1', 'Alpha', [BOT_A]), folder('f2', 'Beta', [])],
      root: [folderSlot('f1'), folderSlot('f2'), BOT_B, ROOM_1],
    }))
    await renderSidebar({
      entries: [botEntry('bot_a', 'Nova', { activity: 'idle' }), botEntry('bot_b', 'Patch', { activity: 'idle' })],
      groups: [summary()],
    })

    await click(buttonByLabel(container!, 'Alpha folder actions'))
    expect(menuItem('Move up').disabled).toBe(true)
    expect(menuItem('Move down').disabled).toBe(false)
    await click(menuItem('Move down'))
    expect(storedLayout().root).toEqual([folderSlot('f2'), folderSlot('f1'), BOT_B, ROOM_1])

    await click(buttonByLabel(container!, 'Alpha folder actions'))
    expect(menuItem('Move up').disabled).toBe(false)
    await click(menuItem('Move up'))
    expect(storedLayout().root).toEqual([folderSlot('f1'), folderSlot('f2'), BOT_B, ROOM_1])

    const botRow = rowByKey(container!, BOT_B)
    await contextMenu(botRow)
    expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
      'Open chat', 'Stop', 'Bot settings', 'Copy workspace path', 'Move up', 'Move down', 'Move to folder…', 'Delete bot…',
    ])
    expect(menuItem('Move up').disabled).toBe(false)
    expect(menuItem('Move down').disabled).toBe(false)
    await click(menuItem('Move up'))
    expect(storedLayout().root).toEqual([folderSlot('f1'), BOT_B, folderSlot('f2'), ROOM_1])

    const roomRow = rowByKey(container!, ROOM_1)
    await contextMenu(roomRow)
    await click(menuItem('Move to folder…'))
    expect(dialog().textContent).toContain('Move to folder')
    expect(dialog().querySelector<HTMLElement>('button[data-move-target="none"]')?.getAttribute('aria-checked')).toBe('true')
    expect(dialog().querySelector<HTMLElement>('button[data-move-target="f1"]')?.getAttribute('aria-checked')).toBe('false')
    await click(dialog().querySelector<HTMLButtonElement>('button[data-move-target="f1"]')!)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_A, ROOM_1])
    expect(storedLayout().root).toEqual([folderSlot('f1'), BOT_B, folderSlot('f2')])

    // The picker shows the current folder and No folder moves the key back to the root end.
    await contextMenu(rowByKey(container!, ROOM_1))
    await click(menuItem('Move to folder…'))
    expect(dialog().querySelector<HTMLElement>('button[data-move-target="f1"]')?.getAttribute('aria-checked')).toBe('true')
    await click(dialog().querySelector<HTMLButtonElement>('button[data-move-target="none"]')!)
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_A])
    expect(storedLayout().root).toEqual([folderSlot('f1'), BOT_B, folderSlot('f2'), ROOM_1])

    // Move bot B into Alpha, then reorder members within the folder.
    await contextMenu(rowByKey(container!, BOT_B))
    await click(menuItem('Move to folder…'))
    await click(dialog().querySelector<HTMLButtonElement>('button[data-move-target="f1"]')!)
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_A, BOT_B])
    await contextMenu(rowByKey(container!, BOT_A))
    expect(menuItem('Move up').disabled).toBe(true)
    expect(menuItem('Move down').disabled).toBe(false)
    await click(menuItem('Move down'))
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_B, BOT_A])
    const memberKeys = Array.from(
      container!.querySelectorAll<HTMLElement>('[data-folder-members="f1"] [data-row-key]'),
    ).map((element) => element.getAttribute('data-row-key'))
    expect(memberKeys).toEqual([BOT_B, BOT_A])
  })
})

describe('BotSidebar folding and aggregates', () => {
  it('persists fold state and shows warning/info aggregate dots with counts only when folded', async () => {
    const entries = [
      botEntry('bot_a', 'Nova', { activity: 'needs' }),
      botEntry('bot_b', 'Patch', { activity: 'working' }),
      botEntry('bot_c', 'Forge', { activity: 'stopped' }),
      botEntry('bot_d', 'Draft', { activity: 'working' }),
    ]
    const groups = [
      summary({ id: 'grp_w', name: 'Build room', workingCount: 1 }),
      summary({ id: 'grp_i', name: 'Idle room' }),
    ]
    const roomWorking = groupRoomKey({ hostId: 'hst_local', id: 'grp_w' })
    const roomIdle = groupRoomKey({ hostId: 'hst_local', id: 'grp_i' })
    seedLayout(layout({
      folders: [
        folder('f1', 'Mixed', ['hst_local:bot_a', 'hst_local:bot_b'], true),
        folder('f2', 'Working', [roomWorking, 'hst_local:bot_d'], true),
        folder('f3', 'Idle', ['hst_local:bot_c', roomIdle], true),
        folder('f4', 'Empty', [], true),
      ],
      root: [folderSlot('f1'), folderSlot('f2'), folderSlot('f3'), folderSlot('f4')],
    }))

    await renderSidebar({ entries, groups })
    const mixed = rowByKey(container!, folderSlot('f1'))
    const mixedAggregate = mixed.querySelector<HTMLElement>('[data-folder-aggregate]')
    expect(mixedAggregate?.getAttribute('data-folder-aggregate')).toBe('warning')
    expect(mixedAggregate?.textContent?.trim()).toBe('1')
    expect(mixedAggregate?.querySelector('.bot-dot')?.getAttribute('data-tone')).toBe('warning')
    expect(buttonByLabel(container!, 'Mixed, folder, 1 needs you').getAttribute('aria-expanded')).toBe('false')

    const working = rowByKey(container!, folderSlot('f2'))
    const workingAggregate = working.querySelector<HTMLElement>('[data-folder-aggregate]')
    expect(workingAggregate?.getAttribute('data-folder-aggregate')).toBe('info')
    expect(workingAggregate?.textContent?.trim()).toBe('2')
    expect(workingAggregate?.querySelector('.bot-dot')?.getAttribute('data-tone')).toBe('info')

    expect(rowByKey(container!, folderSlot('f3')).querySelector('[data-folder-aggregate]')).toBeNull()
    expect(rowByKey(container!, folderSlot('f4')).querySelector('[data-folder-aggregate]')).toBeNull()
    expect(container!.querySelector('[data-folder-members="f1"]')).toBeNull()

    await click(buttonByLabel(container!, 'Mixed, folder, 1 needs you'))
    expect(buttonByLabel(container!, 'Mixed, folder').getAttribute('aria-expanded')).toBe('true')
    expect(container!.querySelector('[data-folder-members="f1"]')?.textContent).toContain('Nova')
    expect(rowByKey(container!, folderSlot('f1')).querySelector('[data-folder-aggregate]')).toBeNull()
    expect(storedLayout().folders[0]?.folded).toBe(false)

    await click(buttonByLabel(container!, 'Mixed, folder'))
    expect(buttonByLabel(container!, 'Mixed, folder, 1 needs you').getAttribute('aria-expanded')).toBe('false')
    expect(storedLayout().folders[0]?.folded).toBe(true)
    expect(rowByKey(container!, folderSlot('f1')).querySelector('[data-folder-aggregate]')?.textContent?.trim()).toBe('1')

    // Unfolding the empty folder shows the muted hint row.
    await click(buttonByLabel(container!, 'Empty, folder'))
    expect(container!.querySelector('[data-folder-empty="f4"]')?.textContent).toContain('No bots or group chats')
  })

  it('auto-expands a folded folder that contains the selected bot or room', async () => {
    const entries = [botEntry('bot_a', 'Nova', { activity: 'idle' }), botEntry('bot_b', 'Patch', { activity: 'idle' })]
    seedLayout(layout({
      folders: [folder('f1', 'Team', [BOT_A], true)],
      root: [folderSlot('f1'), BOT_B, ROOM_1],
    }))
    await renderSidebar({ entries, groups: [summary()], selectedKey: BOT_A })
    expect(buttonByLabel(container!, 'Team, folder').getAttribute('aria-expanded')).toBe('true')
    expect(container!.querySelector('[data-folder-members="f1"]')?.textContent).toContain('Nova')
    expect(storedLayout().folders[0]?.folded).toBe(false)

    // Folding the folder after the selection was handled stays folded.
    await click(buttonByLabel(container!, 'Team, folder'))
    expect(buttonByLabel(container!, 'Team, folder').getAttribute('aria-expanded')).toBe('false')
    expect(storedLayout().folders[0]?.folded).toBe(true)

    await unmountSidebar()
    seedLayout(layout({
      folders: [folder('f1', 'Team', [ROOM_1], true)],
      root: [folderSlot('f1'), BOT_A, BOT_B],
    }))
    await renderSidebar({ entries, groups: [summary()], selectedGroupId: 'grp_1' })
    expect(buttonByLabel(container!, 'Team, folder').getAttribute('aria-expanded')).toBe('true')
    expect(container!.querySelector('[data-folder-members="f1"]')?.textContent).toContain('Release room')
    expect(storedLayout().folders[0]?.folded).toBe(false)
  })
})

describe('BotSidebar drag and drop', () => {
  function baseLayout() {
    return layout({
      folders: [folder('f1', 'Team', [BOT_A, BOT_B]), folder('f2', 'Empty', [])],
      root: [folderSlot('f1'), folderSlot('f2'), BOT_C, ROOM_1],
    })
  }

  function baseProps() {
    return {
      entries: [
        botEntry('bot_a', 'Nova', { activity: 'idle' }),
        botEntry('bot_b', 'Patch', { activity: 'idle' }),
        botEntry('bot_c', 'Forge', { activity: 'stopped' }),
      ],
      groups: [summary()],
    }
  }

  it('drags a bot row into a folder with dim, highlight, and cleared indicators', async () => {
    seedLayout(baseLayout())
    await renderSidebar(baseProps())
    const source = rowByKey(container!, BOT_C)
    await dragStart(source)
    expect(rowByKey(container!, BOT_C).classList.contains('opacity-50')).toBe(true)
    const target = rowByKey(container!, folderSlot('f2'))
    await dragOver(target, FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, folderSlot('f2')).getAttribute('data-drop-into')).toBe('true')
    expect(rowByKey(container!, folderSlot('f2')).getAttribute('style') ?? '').toContain('inset 0 0 0 1px var(--ic-accent)')
    await dropOn(rowByKey(container!, folderSlot('f2')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().folders[1]?.keys).toEqual([BOT_C])
    expect(storedLayout().root).toEqual([folderSlot('f1'), folderSlot('f2'), ROOM_1])
    expect(rowByKey(container!, folderSlot('f2')).getAttribute('data-drop-into')).toBeNull()
    expect(rowByKey(container!, BOT_C).classList.contains('opacity-50')).toBe(false)
    expect(container!.querySelector('[data-folder-members="f2"]')?.textContent).toContain('Forge')
  })

  it('drags a room row into a folder and reorders members within a folder', async () => {
    seedLayout(baseLayout())
    await renderSidebar(baseProps())
    await dragStart(rowByKey(container!, ROOM_1))
    await dragOver(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, folderSlot('f1')).getAttribute('data-drop-into')).toBe('true')
    await dropOn(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_A, BOT_B, ROOM_1])

    await dragStart(rowByKey(container!, BOT_B))
    await dragOver(rowByKey(container!, BOT_A), ROW_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, BOT_A).getAttribute('data-drop-hint')).toBe('before')
    expect(rowByKey(container!, BOT_A).getAttribute('style') ?? '').toContain('inset 0 2px 0 var(--ic-accent)')
    await dropOn(rowByKey(container!, BOT_A), ROW_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_B, BOT_A, ROOM_1])
    const memberKeys = Array.from(
      container!.querySelectorAll<HTMLElement>('[data-folder-members="f1"] [data-row-key]'),
    ).map((element) => element.getAttribute('data-row-key'))
    expect(memberKeys).toEqual([BOT_B, BOT_A, ROOM_1])

    await dragStart(rowByKey(container!, BOT_B))
    await dragOver(rowByKey(container!, BOT_A), ROW_AFTER_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, BOT_A).getAttribute('data-drop-hint')).toBe('after')
    expect(rowByKey(container!, BOT_A).getAttribute('style') ?? '').toContain('inset 0 -2px 0 var(--ic-accent)')
    await dropOn(rowByKey(container!, BOT_A), ROW_AFTER_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_A, BOT_B, ROOM_1])
  })

  it('drags a root row into a folder at a member position', async () => {
    seedLayout(baseLayout())
    await renderSidebar(baseProps())
    await dragStart(rowByKey(container!, BOT_C))
    await dragOver(rowByKey(container!, BOT_A), ROW_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, BOT_A).getAttribute('data-drop-hint')).toBe('before')
    await dropOn(rowByKey(container!, BOT_A), ROW_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_C, BOT_A, BOT_B])
    expect(storedLayout().root).toEqual([folderSlot('f1'), folderSlot('f2'), ROOM_1])
    const memberKeys = Array.from(
      container!.querySelectorAll<HTMLElement>('[data-folder-members="f1"] [data-row-key]'),
    ).map((element) => element.getAttribute('data-row-key'))
    expect(memberKeys).toEqual([BOT_C, BOT_A, BOT_B])
  })

  it('drags a member out to a root row band and to the root-end zones', async () => {
    seedLayout(baseLayout())
    await renderSidebar(baseProps())
    await dragStart(rowByKey(container!, BOT_A))
    await dragOver(rowByKey(container!, BOT_C), ROW_AFTER_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, BOT_C).getAttribute('data-drop-hint')).toBe('after')
    await dropOn(rowByKey(container!, BOT_C), ROW_AFTER_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().folders[0]?.keys).toEqual([BOT_B])
    expect(storedLayout().root).toEqual([folderSlot('f1'), folderSlot('f2'), BOT_C, BOT_A, ROOM_1])
    expect(rowByKey(container!, BOT_A).closest('[data-folder-block]')).toBeNull()

    // Footer end zone: move BOT_B out to the end of root.
    const zones = Array.from(container!.querySelectorAll<HTMLElement>('[data-bots-root-drop="end"]'))
    const footerZone = zones[zones.length - 1]!
    await dragStart(rowByKey(container!, BOT_B))
    await dragOver(footerZone, 400)
    expect(footerZone.getAttribute('data-root-drop-active')).toBe('true')
    await dropOn(footerZone, 400)
    expect(storedLayout().root).toEqual([folderSlot('f1'), folderSlot('f2'), BOT_C, BOT_A, ROOM_1, BOT_B])
    expect(storedLayout().folders[0]?.keys).toEqual([])

    // Header end zone: move ROOM_1 to the end of root.
    const headerZone = zones[0]!
    await dragStart(rowByKey(container!, ROOM_1))
    await dragOver(headerZone, 12)
    expect(headerZone.getAttribute('data-root-drop-active')).toBe('true')
    await dropOn(headerZone, 12)
    expect(storedLayout().root).toEqual([folderSlot('f1'), folderSlot('f2'), BOT_C, BOT_A, BOT_B, ROOM_1])
  })

  it('reorders folders at the root, interleaves root rows with folders, and rejects folder-into-folder', async () => {
    seedLayout(baseLayout())
    await renderSidebar(baseProps())
    // Folder f2 before the room row.
    await dragStart(rowByKey(container!, folderSlot('f2')))
    expect(rowByKey(container!, folderSlot('f2')).classList.contains('opacity-50')).toBe(true)
    await dragOver(rowByKey(container!, ROOM_1), ROW_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, ROOM_1).getAttribute('data-drop-hint')).toBe('before')
    await dropOn(rowByKey(container!, ROOM_1), ROW_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().root).toEqual([folderSlot('f1'), BOT_C, folderSlot('f2'), ROOM_1])

    // Room before folder f1 (folder header top band).
    await dragStart(rowByKey(container!, ROOM_1))
    await dragOver(rowByKey(container!, folderSlot('f1')), FOLDER_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, folderSlot('f1')).getAttribute('data-drop-hint')).toBe('before')
    await dropOn(rowByKey(container!, folderSlot('f1')), FOLDER_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().root).toEqual([ROOM_1, folderSlot('f1'), BOT_C, folderSlot('f2')])

    // Drag bot C before the room row, sitting ahead of folders.
    await dragStart(rowByKey(container!, BOT_C))
    await dragOver(rowByKey(container!, ROOM_1), ROW_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    await dropOn(rowByKey(container!, ROOM_1), ROW_BEFORE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().root).toEqual([BOT_C, ROOM_1, folderSlot('f1'), folderSlot('f2')])

    // Folder f1 onto folder f2 middle: inert, no indicator, no nesting.
    const before = storedLayout()
    await dragStart(rowByKey(container!, folderSlot('f1')))
    await dragOver(rowByKey(container!, folderSlot('f2')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, folderSlot('f2')).getAttribute('data-drop-into')).toBeNull()
    expect(rowByKey(container!, folderSlot('f2')).getAttribute('data-drop-hint')).toBeNull()
    await dropOn(rowByKey(container!, folderSlot('f2')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout()).toEqual(before)
    expect(storedLayout().folders.every((entry) => entry.keys.every((key) => !key.startsWith('folder:')))).toBe(true)
  })

  it('accepts a drop into a folded folder and ignores self drops and Escape-cancelled drags', async () => {
    seedLayout(layout({
      folders: [folder('f1', 'Folded', [], true)],
      root: [folderSlot('f1'), BOT_A, BOT_B, ROOM_1],
    }))
    await renderSidebar(baseProps())
    await dragStart(rowByKey(container!, BOT_A))
    await dragOver(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, folderSlot('f1')).getAttribute('data-drop-into')).toBe('true')
    await dropOn(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout().folders[0]).toMatchObject({ id: 'f1', folded: true, keys: [BOT_A] })
    expect(container!.querySelector('[data-folder-members="f1"]')).toBeNull()

    // Dropping a row onto itself is a no-op.
    const beforeSelf = storedLayout()
    await dragStart(rowByKey(container!, BOT_B))
    await dragOver(rowByKey(container!, BOT_B), ROW_AFTER_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, BOT_B).getAttribute('data-drop-hint')).toBeNull()
    await dropOn(rowByKey(container!, BOT_B), ROW_AFTER_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout()).toEqual(beforeSelf)

    // Escape cancels an in-flight drag.
    await dragStart(rowByKey(container!, BOT_B))
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(rowByKey(container!, BOT_B).classList.contains('opacity-50')).toBe(false)
    await dragOver(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, folderSlot('f1')).getAttribute('data-drop-into')).toBeNull()
    await dropOn(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(storedLayout()).toEqual(beforeSelf)

    // dragend clears the drag state.
    await dragStart(rowByKey(container!, BOT_B))
    await dragEnd(rowByKey(container!, BOT_B))
    await dragOver(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    expect(rowByKey(container!, folderSlot('f1')).getAttribute('data-drop-into')).toBeNull()
  })
})

describe('BotSidebar folder persistence', () => {
  it('persists layout changes across remounts and syncs from storage events', async () => {
    const entries = [botEntry('bot_a', 'Nova', { activity: 'idle' }), botEntry('bot_b', 'Patch', { activity: 'idle' })]
    seedLayout(layout({
      folders: [folder('f1', 'Team', [])],
      root: [folderSlot('f1'), BOT_A, BOT_B, ROOM_1],
    }))
    await renderSidebar({ entries, groups: [summary()] })
    await dragStart(rowByKey(container!, BOT_A))
    await dragOver(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    await dropOn(rowByKey(container!, folderSlot('f1')), FOLDER_MIDDLE_Y, FOLDER_TOP, FOLDER_HEIGHT)
    const persisted = storedLayout()
    expect(persisted.folders[0]?.keys).toEqual([BOT_A])
    expect(persisted.root).toEqual([folderSlot('f1'), BOT_B, ROOM_1])

    await unmountSidebar()
    await renderSidebar({ entries, groups: [summary()] })
    expect(container!.querySelector('[data-folder-members="f1"]')?.textContent).toContain('Nova')
    expect(rowByKey(container!, folderSlot('f1')).querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true')

    // Another window rewrites the layout.
    const external = layout({
      folders: [folder('f2', 'External', [ROOM_1], true)],
      root: [folderSlot('f2'), BOT_A, BOT_B],
    })
    await act(async () => {
      const event = new Event('storage')
      Object.defineProperty(event, 'key', { value: BOT_FOLDERS_STORAGE_KEY })
      Object.defineProperty(event, 'newValue', { value: JSON.stringify(external) })
      Object.defineProperty(event, 'storageArea', { value: window.localStorage })
      window.dispatchEvent(event)
    })
    expect(buttonByLabel(container!, 'External, folder').getAttribute('aria-expanded')).toBe('false')
    expect(rowByKey(container!, folderSlot('f2'))).toBeTruthy()
  })

  it('backs up invalid stored JSON and falls back to the default visible order', async () => {
    window.localStorage.setItem(BOT_FOLDERS_STORAGE_KEY, '{not-json')
    await renderSidebar({
      entries: [botEntry('bot_a', 'Nova', { activity: 'idle' }), botEntry('bot_b', 'Patch', { activity: 'idle' })],
      groups: [summary()],
    })
    const order = Array.from(container!.querySelectorAll<HTMLElement>('button.bot-row'))
      .map((row) => row.getAttribute('data-row-key'))
    expect(order).toEqual([BOT_A, BOT_B, ROOM_1])
    expect(window.localStorage.getItem(BOT_FOLDERS_INVALID_KEY)).toBe('{not-json')
    expect(storedLayout()).toEqual({ version: 1, folders: [], root: [] })
  })
})

describe('BotSidebar folder sync errors', () => {
  it('shows a translated inline layout sync error with a retry action and hides internal messages', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'GET' && url === '/v1/workbench/layout') {
        return new Response(JSON.stringify({
          layout: { version: 1, folders: [], root: [] }, revision: 1,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (method === 'POST' && url === '/v1/workbench/layout/ops') {
        return new Response(JSON.stringify({
          error: { code: 'invalid_request', message: 'internal server detail' },
        }), { status: 400, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      await renderSidebar({
        entries: [botEntry('bot_a', 'Nova', { activity: 'idle' })],
        groups: [],
      })
      await openNewMenu()
      await click(menuItem('New folder'))
      await setInputValue(folderNameInput(), 'Team')
      await click(dialogButton('Create folder'))
      for (let index = 0; index < 6; index += 1) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
      }
      expect(document.body.textContent).toContain('The sidebar layout change was rejected.')
      expect(document.body.textContent).not.toContain('internal server detail')
      const retry = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
        .find((button) => button.textContent?.trim() === 'Retry')
      expect(retry).toBeDefined()
      await click(retry!)
      expect(document.body.textContent).not.toContain('The sidebar layout change was rejected.')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
