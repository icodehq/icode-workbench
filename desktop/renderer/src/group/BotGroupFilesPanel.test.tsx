import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '@shared/client/types/group'
import type { FileEntry, FileListing, WorkspaceFileSource } from '@shared/client/types/files'

const groupSource = vi.hoisted(() => ({
  source: null as WorkspaceFileSource | null,
  createGroupFileSource: vi.fn(),
}))
vi.mock('@shared/client/api/groups', () => ({
  createGroupFileSource: groupSource.createGroupFileSource,
}))

import { BotGroupFilesPanel } from './BotGroupFilesPanel'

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
    folder: 'group-release-room', workspacePath: '/home/olive/.icode/host/hst_local/bots/group-release-room',
    stopped: false, replyMode: { kind: 'mentions' }, localMemberCount: 1, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
    members: [
      {
        id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
        avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
        joinedAt: '2026-12-01T10:00:00Z',
      },
      {
        id: 'gmem_scribe', botHostId: 'hst_remote', botId: 'bot_scribe', name: 'Scribe', role: 'Writer',
        avatarShape: 'drop', avatarColor: 'teal', hostName: 'Studio Mac', hostOnline: true, presence: 'idle',
        joinedAt: '2026-12-01T10:00:00Z',
      },
    ],
    posts: [], pendingRequests: [],
    ...overrides,
  }
}

const groupFiles = [
  { groupId: 'grp_1', memberId: 'gmem_nova', memberName: 'Nova', workspaceKind: 'group', hostId: 'hst_local', botId: 'bot_nova', path: 'notes/plan.md', change: 'created', updatedAt: '2026-12-01T10:00:00Z' },
  { groupId: 'grp_1', memberId: 'gmem_scribe', memberName: 'Scribe', workspaceKind: 'bot', hostId: 'hst_remote', botId: 'bot_scribe', path: 'drafts/outline.md', change: 'created', updatedAt: '2026-12-01T10:01:00Z' },
  { groupId: 'grp_1', memberId: 'gmem_removed', memberName: 'Old', workspaceKind: 'bot', hostId: 'hst_remote', botId: 'bot_old', path: 'gone.md', change: 'created', updatedAt: '2026-12-01T10:01:00Z' },
]

function listing(path: string, entries: FileEntry[]): FileListing {
  return { path, entries, truncated: false }
}

function defaultListing(path: string): FileListing {
  if (path === 'notes') {
    return listing('notes', [{ name: 'plan.md', path: 'notes/plan.md', kind: 'file' }])
  }
  return listing('', [{ name: 'notes', path: 'notes', kind: 'directory' }])
}

function makeSource(list = vi.fn((path: string) => Promise.resolve(defaultListing(path)))): WorkspaceFileSource & { list: typeof list } {
  return {
    key: 'group:grp_1',
    list,
    read: vi.fn(() => Promise.reject(new Error('not used'))),
    previewPath: vi.fn(() => ''),
  }
}

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)) })
}

async function renderPanel(overrides: Partial<Parameters<typeof BotGroupFilesPanel>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const props: Parameters<typeof BotGroupFilesPanel>[0] = {
    group: group(),
    files: groupFiles,
    active: true,
    activeFileKey: null,
    localHostId: 'hst_local',
    refreshKey: 0,
    onOpenGroupFile: vi.fn(),
    onOpenMemberFile: vi.fn(),
    onRevealPath: vi.fn(),
    ...overrides,
  }
  await act(async () => { root?.render(createElement(BotGroupFilesPanel, props)) })
  await flush()
  return props
}

function buttonWithText(host: HTMLDivElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === text)
}

describe('BotGroupFilesPanel', () => {
  beforeEach(() => {
    groupSource.createGroupFileSource.mockReset()
    groupSource.source = makeSource()
    groupSource.createGroupFileSource.mockImplementation(() => groupSource.source)
  })

  it('shows the shared folder header, tilde path, writer hints and remote member sections', async () => {
    const source = makeSource()
    groupSource.createGroupFileSource.mockReturnValue(source)
    const { onOpenMemberFile } = await renderPanel()
    expect(groupSource.createGroupFileSource).toHaveBeenCalledWith('grp_1')
    expect(container?.textContent).toContain('group-release-room')
    expect(container?.textContent).toContain('~/.icode/host/hst_local/bots/group-release-room')
    expect(container?.textContent).toContain('notes')
    const notesButton = buttonWithText(container!, 'notes')
    expect(notesButton).toBeDefined()
    await act(async () => { notesButton?.click() })
    await flush()
    const planButton = Array.from(container!.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.title.startsWith('notes/plan.md'))
    expect(planButton?.title).toBe('notes/plan.md · Written by Nova')
    expect(planButton?.querySelector('.bot-tree-hint[aria-label="Nova"]')).not.toBeNull()
    expect(container?.textContent).toContain('Studio Mac · Scribe')
    expect(container?.textContent).toContain('drafts')
    expect(container?.textContent).not.toContain('gone.md')
    // Remote files are opened through the member API callback.
    const remoteRow = container?.querySelector<HTMLButtonElement>('.group-remote-file-row')
    expect(remoteRow?.textContent).toContain('outline.md')
    expect(remoteRow?.title).toContain('drafts/outline.md')
    await act(async () => { remoteRow?.click() })
    expect(onOpenMemberFile).toHaveBeenCalledWith(expect.objectContaining({ name: 'Scribe' }), 'drafts/outline.md')
  })

  it('reveals the room workspace only when the room host is local', async () => {
    await renderPanel()
    expect(container?.querySelector('button[aria-label="Open in file manager"]')).not.toBeNull()
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    await renderPanel({ localHostId: 'hst_other' })
    expect(container?.querySelector('button[aria-label="Open in file manager"]')).toBeNull()
  })

  it('reloads the tree when the live refresh key changes', async () => {
    const source = makeSource()
    groupSource.createGroupFileSource.mockReturnValue(source)
    await renderPanel()
    const calls = source.list.mock.calls.length
    await act(async () => { root?.render(createElement(BotGroupFilesPanel, {
      group: group(), files: groupFiles, active: true, activeFileKey: null, localHostId: 'hst_local', refreshKey: 1,
      onOpenGroupFile: vi.fn(), onOpenMemberFile: vi.fn(), onRevealPath: vi.fn(),
    })) })
    await flush()
    expect(source.list.mock.calls.length).toBeGreaterThan(calls)
  })

  it('shows an error with retry and recovers', async () => {
    const source = makeSource()
    source.list
      .mockRejectedValueOnce(new Error('The host is offline.'))
      .mockResolvedValue(listing('', [{ name: 'README.md', path: 'README.md', kind: 'file' }]))
    groupSource.createGroupFileSource.mockReturnValue(source)
    await renderPanel()
    expect(container?.textContent).toContain('The host is offline.')
    const retry = buttonWithText(container!, 'Retry')
    expect(retry).toBeDefined()
    await act(async () => { retry?.click() })
    await flush()
    expect(container?.textContent).toContain('README.md')
  })
})
