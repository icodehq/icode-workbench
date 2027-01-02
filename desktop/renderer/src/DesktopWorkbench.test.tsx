import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '@shared/client/types/bot'
import { ApiError } from '@shared/client/api/client'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import type { WorkbenchSelection } from '@shared/workbench/tree-model'
import { sessionKey, worktreeKey } from '@shared/workbench/tree-model'
import type { InspectorMode } from '@shared/workbench/InspectorPane'
import type { WorkspaceTabsState } from '@shared/workbench/workspace-tabs'
import { fileTabKey } from '@shared/workbench/workspace-tabs'
import { bufferKey, fileBuffers, type FileBuffer } from '@shared/workbench/files/file-buffers'
import type { HotExitSnapshot } from '@shared/workbench/files/hot-exit'
import type { BotDirectory, BotEntry } from './use-bot-directory'

const hotExitMocks = vi.hoisted(() => ({
  loadHotExit: vi.fn(),
  saveHotExit: vi.fn(),
}))

const captured = vi.hoisted(() => ({
  hostTree: null as null | {
    selectedKey: string | null
    onSelect: (selection: WorkbenchSelection | null) => void
    onSelectionChange?: (selection: WorkbenchSelection | null) => void
  },
  workspace: null as null | WorkspaceTabsState,
  inspector: null as null | { mode: InspectorMode; selection: WorkbenchSelection | null },
  botSidebar: null as null | {
    entries: BotEntry[]
    onSelectBot: (entry: BotEntry) => void
    onRequestDelete: (entry: BotEntry) => void
    onRequestDeleteGroup: (group: { id: string; name: string; hostName?: string; folder?: string }) => void
  },
}))

const botDirectory = vi.hoisted(() => ({
  current: null as BotDirectory | null,
}))

const apiMocks = vi.hoisted(() => ({
  listProviders: vi.fn(),
  listHosts: vi.fn(),
  deleteBot: vi.fn(),
  removeSession: vi.fn(),
  revokeHost: vi.fn(),
}))

vi.mock('@shared/workbench/files/hot-exit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/workbench/files/hot-exit')>()
  return {
    ...actual,
    hotExitClientId: () => 'test-client',
    loadHotExit: hotExitMocks.loadHotExit,
    saveHotExit: hotExitMocks.saveHotExit,
  }
})

vi.mock('@shared/workbench/HostTree', () => ({
  HostTree: (props: {
    selectedKey: string | null
    onSelect: (selection: WorkbenchSelection | null) => void
    onSelectionChange?: (selection: WorkbenchSelection | null) => void
  }) => {
    captured.hostTree = props
    return null
  },
}))

vi.mock('@shared/workbench/WorkspaceSurface', async () => {
  const { createElement: h } = await import('react')
  return {
    WorkspaceSurface: (props: { state: WorkspaceTabsState }) => {
      captured.workspace = props.state
      return h('div', { 'data-testid': 'workspace-surface' })
    },
  }
})

vi.mock('@shared/workbench/InspectorPane', () => ({
  InspectorPane: (props: { mode: InspectorMode; selection: WorkbenchSelection | null }) => {
    captured.inspector = props
    return null
  },
}))
vi.mock('@shared/workbench/AttentionDrawer', () => ({ AttentionDrawer: () => null }))
vi.mock('@shared/workbench/files/QuickOpenDialog', () => ({ QuickOpenDialog: () => null }))
vi.mock('@shared/workbench/files/file-import-controller', () => ({
  FileImportController: class {
    dispose(): void {}
  },
}))
vi.mock('@shared/workbench/files/files-watch-controller', () => ({
  FilesWatchController: class {
    start(): void {}
    stop(): void {}
    setRoots(): void {}
  },
}))

vi.mock('@shared/client/api/providers', () => ({ listProviders: apiMocks.listProviders }))
vi.mock('@shared/client/api/hosts', () => ({
  listHosts: apiMocks.listHosts,
  revokeHost: apiMocks.revokeHost,
}))
vi.mock('@shared/client/api/bots', () => ({ deleteBot: apiMocks.deleteBot }))
const groupApiMocks = vi.hoisted(() => ({
  deleteBotGroup: vi.fn(),
  renameBotGroup: vi.fn(),
  stopBotGroup: vi.fn(),
}))
vi.mock('@shared/client/api/groups', () => groupApiMocks)
vi.mock('@shared/client/api/sessions', () => ({ removeSession: apiMocks.removeSession }))
vi.mock('@shared/session/session-lifecycle', () => ({
  describeSessionActionError: () => 'error',
  runSessionLifecycle: vi.fn(),
}))

vi.mock('./use-updates', () => ({
  useUpdates: () => ({
    state: null,
    check: () => undefined,
    download: () => undefined,
    install: () => undefined,
    setAutoCheck: () => undefined,
  }),
}))
vi.mock('./useRuntimeInfo', () => ({
  useRuntimeInfo: () => ({ embedded: false, apiOrigin: null, wsOrigin: null, localHostId: null }),
}))
vi.mock('./use-bot-directory', () => ({
  useBotDirectory: () => botDirectory.current,
}))

vi.mock('./BotSidebar', () => ({
  BotSidebar: (props: {
    entries: BotEntry[]
    onSelectBot: (entry: BotEntry) => void
    onRequestDelete: (entry: BotEntry) => void
    onRequestDeleteGroup: (group: { id: string; name: string; hostName?: string; folder?: string }) => void
  }) => {
    captured.botSidebar = props
    return null
  },
}))
vi.mock('./BotWorkspace', async () => {
  const { createElement: h } = await import('react')
  return {
    BotWorkspace: () => h('section', { 'data-testid': 'bot-workspace' }),
  }
})
vi.mock('./BotSettingsPage', () => ({ BotSettingsPage: () => null }))
vi.mock('./SettingsPage', async () => {
  const { createElement: h } = await import('react')
  return {
    SettingsPage: () => h('div', { 'data-testid': 'settings-page' }),
  }
})
vi.mock('./ProvidersDialog', () => ({ ProvidersDialog: () => null }))
vi.mock('./CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('./NewBotDialog', () => ({ NewBotDialog: () => null }))
vi.mock('./DeleteBotDialog', async () => {
  const { createElement: h } = await import('react')
  return {
    DeleteBotDialog: (props: { entry: unknown; busy: boolean; onConfirm: () => void }) =>
      props.entry === null || props.entry === undefined
        ? null
        : h('button', {
          type: 'button',
          'data-testid': 'confirm-delete-bot',
          disabled: props.busy,
          onClick: props.onConfirm,
        }, 'Delete bot'),
  }
})

import { DesktopWorkbench } from './DesktopWorkbench'
import {
  BOT_WORKSPACE_STATE_STORAGE_KEY,
  readBotWorkspaceState,
  readGroupWorkspaceState,
  writeBotWorkspaceState,
  writeGroupWorkspaceState,
} from './bot-workspace-state'

const host: Host = {
  id: 'hst_1',
  name: 'dev',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1',
  revoked: false,
  lastSeenAt: null,
}

const skyRepo: Repo = {
  id: 'repo_sky',
  path: '/repo/skydive',
  name: 'skydive',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const skyWorktree: Worktree = {
  id: 'wt_sky',
  repoId: skyRepo.id,
  kind: 'primary',
  path: '/repo/skydive',
  branch: 'main',
  baseRef: 'main',
  baseOid: 'abc',
  state: 'ready',
  locked: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const icodeRepo: Repo = {
  id: 'repo_icode',
  path: '/repo/icode-workspace',
  name: 'icode-workspace',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const icodeWorktree: Worktree = {
  id: 'wt_icode',
  repoId: icodeRepo.id,
  kind: 'managed',
  path: '/repo/icode-workspace',
  branch: 'feature/fix',
  baseRef: 'main',
  baseOid: 'abc',
  state: 'ready',
  locked: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const clickedSession: Session = {
  id: 'ses_icode',
  worktreeId: icodeWorktree.id,
  title: 'Fix hot-exit selection',
  kind: 'chat',
  harness: 'claude',
  providerId: '',
  state: 'live',
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const clickedSelection: WorkbenchSelection = {
  kind: 'session',
  host,
  repo: icodeRepo,
  worktree: icodeWorktree,
  session: clickedSession,
}

const skyWorktreeKey = worktreeKey(host.id, skyRepo.id, skyWorktree.id)
const icodeWorktreeKey = worktreeKey(host.id, icodeRepo.id, icodeWorktree.id)
const clickedSessionKey = sessionKey(
  host.id,
  icodeRepo.id,
  icodeWorktree.id,
  clickedSession.id,
)

const skyFileIdentity = {
  hostId: host.id,
  repoId: skyRepo.id,
  worktreeId: skyWorktree.id,
}
const skyFilePath = 'src/sky.ts'
const skyBufferKey = bufferKey(host.id, skyRepo.id, skyWorktree.id, skyFilePath)
const skyBuffer: FileBuffer = {
  hostId: host.id,
  repoId: skyRepo.id,
  worktreeId: skyWorktree.id,
  path: skyFilePath,
  text: 'draft',
  savedText: 'saved',
  original: null,
  etag: 'etag-1',
  disk: 'current',
  load: 'ready',
  failure: null,
  saving: false,
  size: 5,
  binary: false,
  tooLarge: false,
  conflict: null,
}

const hotExitSnapshot: HotExitSnapshot = {
  version: 1,
  activeWorktreeKey: skyWorktreeKey,
  worktrees: {
    [skyWorktreeKey]: {
      tabs: [{
        kind: 'file',
        key: fileTabKey(skyFileIdentity, skyFilePath),
        ...skyFileIdentity,
        path: skyFilePath,
        title: 'sky.ts',
        preview: false,
        pinned: true,
      }],
      activeTabKey: fileTabKey(skyFileIdentity, skyFilePath),
    },
  },
  buffers: { [skyBufferKey]: skyBuffer },
}

function botEntry(): BotEntry {
  const bot: Bot = {
    id: 'bot_yarcy',
    name: 'Yarcy',
    role: 'Assistant',
    avatarShape: 'orb',
    avatarColor: 'ink',
    harness: 'claude',
    providerId: '',
    permissionMode: 'ask',
    model: '',
    instructions: '',
    workspacePath: '/tmp/yarcy',
    workspaceManaged: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  return { key: `${host.id}:${bot.id}`, host, bot, chats: [], workers: [] }
}

function botDirectoryFor(entry: BotEntry): BotDirectory {
  return {
    hosts: [entry.host],
    botsByHost: { [entry.host.id]: [entry.bot] },
    groupsByHost: {},
    workspaceRootByHost: { [entry.host.id]: '/tmp' },
    chatsByBot: {},
    workersByBot: {},
    loading: false,
    error: null,
    entries: [entry],
    groups: [],
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshSilent: vi.fn().mockResolvedValue(undefined),
    addBot: vi.fn(),
    updateBot: vi.fn(),
    removeBot: vi.fn(),
    replaceGroup: vi.fn(),
    removeGroup: vi.fn(),
    setBotChats: vi.fn(),
    setBotWorkers: vi.fn(),
    addSession: vi.fn(),
    updateSession: vi.fn(),
  }
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  window.localStorage.removeItem(BOT_WORKSPACE_STATE_STORAGE_KEY)
  fileBuffers.resetForTests()
  captured.hostTree = null
  captured.workspace = null
  captured.inspector = null
  captured.botSidebar = null
  botDirectory.current = botDirectoryFor(botEntry())
  hotExitMocks.loadHotExit.mockReset()
  hotExitMocks.saveHotExit.mockReset()
  hotExitMocks.saveHotExit.mockResolvedValue(true)
  apiMocks.listProviders.mockResolvedValue({ providers: [] })
  apiMocks.listHosts.mockResolvedValue({ hosts: [] })
  groupApiMocks.deleteBotGroup.mockReset()
  groupApiMocks.renameBotGroup.mockReset()
  groupApiMocks.stopBotGroup.mockReset()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  fileBuffers.resetForTests()
  vi.clearAllMocks()
})

async function renderWorkbench(): Promise<void> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(DesktopWorkbench))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

async function openBotView(): Promise<void> {
  const entry = botDirectory.current?.entries[0]
  if (entry === undefined) throw new Error('missing bot entry')
  await act(async () => {
    captured.botSidebar?.onSelectBot(entry)
  })
}

async function resolveRestore(restore: Deferred<HotExitSnapshot | null>): Promise<void> {
  await act(async () => {
    restore.resolve(hotExitSnapshot)
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('DesktopWorkbench sidebar shell', () => {
  it('renders the unified sidebar shell with independent Bots and Projects scrolls', async () => {
    hotExitMocks.loadHotExit.mockResolvedValue(null)
    await renderWorkbench()
    const sidebar = container?.querySelector('aside.ic-sidebar')
    expect(sidebar).not.toBeNull()
    expect(container?.querySelector('[data-sidebar-bots-section]')).not.toBeNull()
    expect(container?.querySelector('[data-sidebar-bots-scroll]')).not.toBeNull()
    expect(container?.querySelector('[data-sidebar-projects-scroll]')).not.toBeNull()
    expect(container?.querySelector('[data-sidebar-bots-resize-handle]')).not.toBeNull()
  })

  it('widens the default rail on a 2K display while keeping stored widths clamped', async () => {
    hotExitMocks.loadHotExit.mockResolvedValue(null)
    const original = Object.getOwnPropertyDescriptor(window, 'innerWidth')
    Object.defineProperty(window, 'innerWidth', { value: 2560, configurable: true })
    try {
      await renderWorkbench()
      const rail = container?.querySelector<HTMLElement>('aside.ic-sidebar')?.parentElement
      expect(rail?.style.width).toBe('320px')
    } finally {
      if (original !== undefined) Object.defineProperty(window, 'innerWidth', original)
      else delete (window as unknown as { innerWidth?: number }).innerWidth
    }
  })
})

describe('DesktopWorkbench inspector context', () => {
  it('shows host and repository selections in the inspector context', async () => {
    hotExitMocks.loadHotExit.mockResolvedValue(null)
    await renderWorkbench()
    const expand = container?.querySelector<HTMLButtonElement>('button[aria-label="Expand inspector"]')
    if (expand !== null && expand !== undefined) {
      await act(async () => { expand.click() })
    }

    await act(async () => {
      captured.hostTree?.onSelect({ kind: 'repo', host, repo: skyRepo })
      captured.hostTree?.onSelectionChange?.({ kind: 'repo', host, repo: skyRepo })
      await Promise.resolve()
    })
    expect(captured.inspector?.mode).toBe('context')
    expect(captured.inspector?.selection).toEqual({ kind: 'repo', host, repo: skyRepo })

    await act(async () => {
      const selection: WorkbenchSelection = {
        kind: 'worktree',
        host,
        repo: skyRepo,
        worktree: skyWorktree,
      }
      captured.hostTree?.onSelect(selection)
      captured.hostTree?.onSelectionChange?.(selection)
      await Promise.resolve()
    })
    expect(captured.inspector?.mode).toBe('changes')
  })
})

describe('DesktopWorkbench hot-exit restore', () => {
  it('keeps a session click made while the Bot view is open', async () => {
    const restore = deferred<HotExitSnapshot | null>()
    hotExitMocks.loadHotExit.mockReturnValue(restore.promise)

    await renderWorkbench()
    expect(hotExitMocks.loadHotExit).toHaveBeenCalledTimes(1)
    await openBotView()
    expect(container?.querySelector('[data-testid="bot-workspace"]')).not.toBeNull()
    expect(hotExitMocks.loadHotExit).toHaveBeenCalledTimes(1)

    await act(async () => {
      captured.hostTree?.onSelect(clickedSelection)
    })
    expect(container?.querySelector('[data-testid="bot-workspace"]')).toBeNull()
    expect(captured.hostTree?.selectedKey).toBe(clickedSessionKey)
    expect(captured.workspace?.activeWorktreeKey).toBe(icodeWorktreeKey)

    await resolveRestore(restore)

    expect(captured.hostTree?.selectedKey).toBe(clickedSessionKey)
    expect(captured.workspace?.activeWorktreeKey).toBe(icodeWorktreeKey)
    expect(captured.workspace?.worktrees[icodeWorktreeKey]?.activeTabKey).toBe(clickedSessionKey)
    expect(captured.workspace?.worktrees[skyWorktreeKey]?.tabs.map((tab) => (
      tab.kind === 'file' ? tab.path : null
    ))).toEqual([skyFilePath])
    expect(fileBuffers.get(skyBufferKey)?.text).toBe('draft')
  })

  it('restores the saved active worktree when the app starts with no selection', async () => {
    const restore = deferred<HotExitSnapshot | null>()
    hotExitMocks.loadHotExit.mockReturnValue(restore.promise)

    await renderWorkbench()
    expect(captured.hostTree?.selectedKey).toBeNull()
    expect(captured.workspace?.activeWorktreeKey).toBeNull()

    await resolveRestore(restore)

    expect(captured.hostTree?.selectedKey).toBe(skyWorktreeKey)
    expect(captured.workspace?.activeWorktreeKey).toBe(skyWorktreeKey)
    expect(captured.workspace?.worktrees[skyWorktreeKey]?.tabs.map((tab) => (
      tab.kind === 'file' ? tab.path : null
    ))).toEqual([skyFilePath])
    expect(fileBuffers.get(skyBufferKey)?.text).toBe('draft')
  })

  it('does not rerun restore when switching Bot, Settings, and workbench views', async () => {
    hotExitMocks.loadHotExit.mockResolvedValue(hotExitSnapshot)

    await renderWorkbench()
    await act(async () => { await Promise.resolve() })
    expect(hotExitMocks.loadHotExit).toHaveBeenCalledTimes(1)
    expect(captured.hostTree?.selectedKey).toBe(skyWorktreeKey)
    expect(captured.workspace?.activeWorktreeKey).toBe(skyWorktreeKey)

    await openBotView()
    expect(container?.querySelector('[data-testid="bot-workspace"]')).not.toBeNull()
    expect(hotExitMocks.loadHotExit).toHaveBeenCalledTimes(1)

    const settingsButton = container?.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')
    expect(settingsButton).not.toBeNull()
    await act(async () => { settingsButton?.click() })
    expect(container?.querySelector('[data-testid="settings-page"]')).not.toBeNull()
    expect(hotExitMocks.loadHotExit).toHaveBeenCalledTimes(1)

    await act(async () => { settingsButton?.click() })
    expect(container?.querySelector('[data-testid="bot-workspace"]')).not.toBeNull()
    expect(hotExitMocks.loadHotExit).toHaveBeenCalledTimes(1)

    await act(async () => {
      captured.hostTree?.onSelect(clickedSelection)
    })
    expect(container?.querySelector('[data-testid="settings-page"]')).toBeNull()
    expect(captured.hostTree?.selectedKey).toBe(clickedSessionKey)
    expect(captured.workspace?.activeWorktreeKey).toBe(icodeWorktreeKey)
    expect(hotExitMocks.loadHotExit).toHaveBeenCalledTimes(1)
  })
})

describe('DesktopWorkbench group delete retry', () => {
  async function flush(): Promise<void> {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      await Promise.resolve()
    })
  }

  function dialog(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[role="dialog"]')
  }

  function buttonNamed(name: string): HTMLButtonElement | undefined {
    return Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .find((button) => button.textContent?.trim() === name)
  }

  it('shows the typed error and request id, keeps the room, and retries from the same dialog', async () => {
    hotExitMocks.loadHotExit.mockResolvedValue(null)
    const removeGroup = vi.fn()
    const directory = botDirectoryFor(botEntry())
    directory.removeGroup = removeGroup
    botDirectory.current = directory
    groupApiMocks.deleteBotGroup.mockReset()
    groupApiMocks.deleteBotGroup.mockRejectedValueOnce(new ApiError(
      409,
      'path_busy',
      'group workspace folder could not be removed: the folder or a file in it is in use (group-delretry-room/locked/proof.txt)',
      'req_retry_7q2z',
    ))
    groupApiMocks.deleteBotGroup.mockResolvedValueOnce({ deleted: true })

    writeGroupWorkspaceState('grp_retry', {
      fileTabs: { open: [{ kind: 'group', key: 'group:notes/plan.md', path: 'notes/plan.md' }], activeKey: null },
      sidePanel: 'files',
    })
    writeGroupWorkspaceState('grp_keep', {
      fileTabs: { open: [{ kind: 'group', key: 'group:keep.md', path: 'keep.md' }], activeKey: null },
      sidePanel: 'members',
    })
    await renderWorkbench()
    await act(async () => {
      captured.botSidebar?.onRequestDeleteGroup({
        id: 'grp_retry', name: 'DelRetry 7Q2Z', hostName: 'dev', folder: 'group-delretry-7q2z',
      })
    })
    expect(dialog()).not.toBeNull()
    expect(buttonNamed('Delete group')).not.toBeUndefined()

    await act(async () => { buttonNamed('Delete group')?.click() })
    await flush()
    expect(groupApiMocks.deleteBotGroup).toHaveBeenCalledTimes(1)
    expect(groupApiMocks.deleteBotGroup).toHaveBeenCalledWith('grp_retry')
    expect(dialog()).not.toBeNull()
    const alert = dialog()?.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(
      'group workspace folder could not be removed: the folder or a file in it is in use (group-delretry-room/locked/proof.txt)',
    )
    expect(alert?.textContent).toContain('request ID: req_retry_7q2z')
    expect(removeGroup).not.toHaveBeenCalled()
    // A failed delete keeps the room's local workspace state (and other rooms').
    expect(readGroupWorkspaceState('grp_retry').fileTabs.open).toHaveLength(1)
    expect(readGroupWorkspaceState('grp_keep').sidePanel).toBe('members')

    const retry = buttonNamed('Retry')
    expect(retry).not.toBeUndefined()
    expect(buttonNamed('Delete group')).toBeUndefined()
    await act(async () => { retry?.click() })
    await flush()
    expect(groupApiMocks.deleteBotGroup).toHaveBeenCalledTimes(2)
    expect(removeGroup).toHaveBeenCalledWith('grp_retry')
    expect(dialog()).toBeNull()
    expect(readGroupWorkspaceState('grp_retry').fileTabs).toEqual({ open: [], activeKey: null })
    expect(readGroupWorkspaceState('grp_keep').fileTabs.open).toHaveLength(1)
    expect(readGroupWorkspaceState('grp_keep').sidePanel).toBe('members')
  })
})

describe('DesktopWorkbench bot delete cleanup', () => {
  it('removes only the deleted bot workspace state and keeps it on failure', async () => {
    hotExitMocks.loadHotExit.mockResolvedValue(null)
    const entry = botEntry()
    const directory = botDirectoryFor(entry)
    botDirectory.current = directory
    writeBotWorkspaceState(entry.host.id, entry.bot.id, {
      fileTabs: { open: ['notes/plan.md'], active: 'notes/plan.md' },
      sidePanel: 'files',
    })
    writeBotWorkspaceState(entry.host.id, 'bot_keep', {
      fileTabs: { open: ['keep.md'], active: 'keep.md' },
      sidePanel: 'activity',
    })
    await renderWorkbench()
    await act(async () => { captured.botSidebar?.onRequestDelete(entry) })
    expect(container?.querySelector('[data-testid="confirm-delete-bot"]')).not.toBeNull()

    apiMocks.deleteBot.mockRejectedValueOnce(new Error('Network down'))
    await act(async () => {
      container?.querySelector<HTMLButtonElement>('[data-testid="confirm-delete-bot"]')?.click()
    })
    await act(async () => { await Promise.resolve() })
    expect(readBotWorkspaceState(entry.host.id, entry.bot.id).fileTabs.open).toEqual(['notes/plan.md'])
    expect(readBotWorkspaceState(entry.host.id, 'bot_keep').fileTabs.open).toEqual(['keep.md'])

    apiMocks.deleteBot.mockResolvedValueOnce({ deleted: true })
    await act(async () => {
      container?.querySelector<HTMLButtonElement>('[data-testid="confirm-delete-bot"]')?.click()
    })
    await act(async () => { await Promise.resolve() })
    expect(apiMocks.deleteBot).toHaveBeenCalledWith(entry.host.id, entry.bot.id)
    expect(directory.removeBot).toHaveBeenCalledWith(entry.host.id, entry.bot.id)
    expect(readBotWorkspaceState(entry.host.id, entry.bot.id)).toEqual({
      fileTabs: { open: [], active: null },
      sidePanel: null,
    })
    expect(readBotWorkspaceState(entry.host.id, 'bot_keep').fileTabs.open).toEqual(['keep.md'])
    expect(readBotWorkspaceState(entry.host.id, 'bot_keep').sidePanel).toBe('activity')
  })
})
