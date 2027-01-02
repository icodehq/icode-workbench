import { describe, expect, it, vi } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import {
  menuItemsForSelection,
  type NodeMenuAction,
  type NodeMenuOptions,
} from '@shared/workbench/node-menu'
import type {
  HostSelection,
  RepoSelection,
  SessionSelection,
  WorktreeSelection,
} from '@shared/workbench/tree-model'

const onlineHost: Host = {
  id: 'hst_1',
  name: 'dev',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1',
  revoked: false,
  lastSeenAt: null,
}

const repo: Repo = {
  id: 'repo_1',
  path: '/repo',
  name: 'atlas',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const worktree: Worktree = {
  id: 'wt_1',
  repoId: repo.id,
  kind: 'managed',
  path: '/repo/wt_1',
  branch: 'feature/x',
  baseRef: 'main',
  baseOid: 'abc',
  state: 'ready',
  locked: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const session: Session = {
  id: 'ses_1',
  worktreeId: worktree.id,
  title: 'Fix sidebar',
  harness: 'claude',
  providerId: 'prv_1',
  state: 'exited',
  exitCode: 0,
  exitRequested: false,
  error: null,
  resumeAvailable: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const hostSelection: HostSelection = { kind: 'host', host: onlineHost }
const repoSelection: RepoSelection = { kind: 'repo', host: onlineHost, repo }
const worktreeSelection: WorktreeSelection = {
  kind: 'worktree',
  host: onlineHost,
  repo,
  worktree,
}
const sessionSelection: SessionSelection = {
  kind: 'session',
  host: onlineHost,
  repo,
  worktree,
  session,
}

function options(overrides: Partial<NodeMenuOptions> = {}): NodeMenuOptions {
  return {
    isAdmin: false,
    pending: false,
    onAction: () => {},
    ...overrides,
  }
}

function keys(selection: Parameters<typeof menuItemsForSelection>[0], extra: Partial<NodeMenuOptions> = {}) {
  return menuItemsForSelection(selection, options(extra)).map((entry) => entry.key)
}

describe('node menu items', () => {
  it('offers host refresh and copy to everyone', () => {
    expect(keys(hostSelection)).toEqual(['refresh', 'copy-id', 'open-folder', 'clone-repository'])
    expect(keys(hostSelection, { isAdmin: true })).toEqual([
      'refresh',
      'copy-id',
      'open-folder',
      'clone-repository',
      'rename-host',
      'revoke-host',
    ])
  })

  it('hides add repository while the host is offline', () => {
    const offline: HostSelection = {
      kind: 'host',
      host: { ...onlineHost, online: false },
    }
    expect(keys(offline, { isAdmin: true })).not.toContain('open-folder')
    expect(keys(offline, { isAdmin: true })).not.toContain('clone-repository')
    expect(keys(offline, { isAdmin: true })).toContain('revoke-host')
  })

  it('marks host revocation as destructive', () => {
    const items = menuItemsForSelection(hostSelection, options({ isAdmin: true }))
    expect(items.find((entry) => entry.key === 'revoke-host')?.danger).toBe(true)
    expect(items.find((entry) => entry.key === 'rename-host')?.danger).toBeUndefined()
  })

  it('offers new worktree only for an available repository', () => {
    expect(keys(repoSelection)).toEqual([
      'repository-settings', 'refresh', 'copy-path', 'new-worktree', 'rename-repo',
      'remove-repository',
    ])
    const unavailable: RepoSelection = {
      kind: 'repo',
      host: onlineHost,
      repo: { ...repo, available: false },
    }
    expect(keys(unavailable)).toEqual([
      'repository-settings', 'refresh', 'copy-path', 'rename-repo', 'remove-repository',
    ])
  })

  it('offers new session and worktree removal on a ready managed worktree', () => {
    expect(keys(worktreeSelection)).toEqual([
      'open',
      'refresh',
      'copy-path',
      'files',
      'new-session',
      'remove-worktree',
    ])
    // Removal stays offered even while sessions are attached; the dialog
    // reports them and the host stops and deletes them with the worktree.
    expect(keys(worktreeSelection)).toContain('remove-worktree')
  })

  it('offers retry after a failed preparation and hides creation meanwhile', () => {
    const failed: RepoSelection = {
      kind: 'repo',
      host: onlineHost,
      repo: {
        ...repo,
        preparation: {
          state: 'failed',
          phase: 'committing',
          detail: '',
          error: 'boom',
          attempts: 1,
        },
      },
    }
    expect(keys(failed)).toEqual([
      'repository-settings',
      'refresh',
      'copy-path',
      'rename-repo',
      'retry-preparation',
      'remove-repository',
    ])

    const preparing: RepoSelection = {
      kind: 'repo',
      host: onlineHost,
      repo: {
        ...repo,
        preparation: {
          state: 'preparing',
          phase: 'staging',
          detail: '',
          attempts: 1,
        },
      },
    }
    expect(keys(preparing)).toEqual([
      'repository-settings',
      'refresh',
      'copy-path',
      'rename-repo',
    ])
  })

  it('hides worktree removal for primary and non-ready worktrees', () => {
    const primary: WorktreeSelection = {
      kind: 'worktree',
      host: onlineHost,
      repo,
      worktree: { ...worktree, kind: 'primary' },
    }
    expect(keys(primary)).not.toContain('remove-worktree')

    const creating: WorktreeSelection = {
      kind: 'worktree',
      host: onlineHost,
      repo,
      worktree: { ...worktree, state: 'creating' },
    }
    expect(keys(creating)).toEqual([
      'open',
      'refresh',
      'copy-path',
    ])
  })

  it('offers removal for a managed missing worktree but not an inconsistent one', () => {
    const missing: WorktreeSelection = {
      kind: 'worktree',
      host: onlineHost,
      repo,
      worktree: { ...worktree, state: 'missing' },
    }
    expect(keys(missing)).toContain('remove-worktree')

    const inconsistent: WorktreeSelection = {
      kind: 'worktree',
      host: onlineHost,
      repo,
      worktree: { ...worktree, state: 'inconsistent' },
    }
    expect(keys(inconsistent)).not.toContain('remove-worktree')

    const primaryMissing: WorktreeSelection = {
      kind: 'worktree',
      host: onlineHost,
      repo,
      worktree: { ...worktree, kind: 'primary', state: 'missing' },
    }
    expect(keys(primaryMissing)).not.toContain('remove-worktree')
  })

  it('offers only open and rename while a session starts', () => {
    const starting: SessionSelection = {
      ...sessionSelection,
      session: { ...session, state: 'starting' },
    }
    expect(keys(starting)).toEqual(['open', 'rename'])
  })

  it('offers stop for a live session', () => {
    const live: SessionSelection = {
      ...sessionSelection,
      session: { ...session, state: 'live' },
    }
    expect(keys(live)).toEqual(['open', 'stop', 'rename'])
  })

  it('offers resume, restart, and remove for a terminal session', () => {
    expect(keys(sessionSelection, { isAdmin: true })).toEqual([
      'open',
      'resume',
      'restart',
      'rename',
      'remove',
    ])
    expect(
      menuItemsForSelection(sessionSelection, options({ isAdmin: true }))
        .find((entry) => entry.key === 'remove')?.danger,
    ).toBe(true)
  })

  it('hides unattended resume and restart from members', () => {
    const unattended: SessionSelection = {
      ...sessionSelection,
      session: { ...session, approvalMode: 'unattended' },
    }
    expect(keys(unattended)).toEqual(['open', 'rename', 'remove'])
    expect(keys(unattended, { isAdmin: true })).toEqual([
      'open',
      'resume',
      'restart',
      'rename',
      'remove',
    ])
  })

  it('hides resume when it is unavailable', () => {
    const notResumable: SessionSelection = {
      ...sessionSelection,
      session: { ...session, resumeAvailable: false },
    }
    expect(keys(notResumable)).toEqual(['open', 'restart', 'rename', 'remove'])
  })

  it('disables every item while an action is pending', () => {
    for (const entry of menuItemsForSelection(hostSelection, options({
      isAdmin: true,
      pending: true,
    }))) {
      expect(entry.disabled).toBe(true)
    }
  })

  it('keeps Open and other sessions available while one session is pending', () => {
    const live: SessionSelection = {
      ...sessionSelection,
      session: { ...session, state: 'live' },
    }
    const busy = menuItemsForSelection(
      live,
      options({ pending: true, pendingSessionId: live.session.id }),
    )
    expect(busy.find((entry) => entry.key === 'open')?.disabled).toBe(false)
    expect(busy.find((entry) => entry.key === 'stop')?.disabled).toBe(true)
    expect(busy.find((entry) => entry.key === 'rename')?.disabled).toBe(true)

    const other: SessionSelection = {
      ...live,
      session: { ...live.session, id: 'ses_other' },
    }
    const idle = menuItemsForSelection(
      other,
      options({ pending: true, pendingSessionId: live.session.id }),
    )
    expect(idle.find((entry) => entry.key === 'open')?.disabled).toBe(false)
    expect(idle.find((entry) => entry.key === 'stop')?.disabled).toBe(false)
    expect(idle.find((entry) => entry.key === 'rename')?.disabled).toBe(false)
  })

  it('reports the selected action', () => {
    const onAction = vi.fn()
    const items = menuItemsForSelection(sessionSelection, options({ onAction }))
    items.find((entry) => entry.key === 'restart')?.onSelect()
    expect(onAction).toHaveBeenCalledWith({
      kind: 'session',
      action: 'restart',
      selection: sessionSelection,
    })

    const hostItems = menuItemsForSelection(hostSelection, options({ onAction }))
    hostItems.find((entry) => entry.key === 'copy-id')?.onSelect()
    expect(onAction).toHaveBeenCalledWith({
      kind: 'copy',
      text: onlineHost.id,
      notice: 'Host ID copied.',
    })
  })

  it('puts Repository settings first on the repository menu', () => {
    const onAction = vi.fn<(action: NodeMenuAction) => void>()
    const items = menuItemsForSelection(repoSelection, options({ onAction }))
    expect(items[0]).toMatchObject({
      key: 'repository-settings',
      label: 'Repository settings…',
    })
    items[0]?.onSelect()
    expect(onAction).toHaveBeenCalledWith({
      kind: 'repository-settings',
      selection: repoSelection,
    })
    // The existing rename shortcut stays in place.
    expect(items.map((entry) => entry.key)).toContain('rename-repo')
  })

  it('carries action payloads for creation and opening', () => {
    const onAction = vi.fn<(action: NodeMenuAction) => void>()
    menuItemsForSelection(worktreeSelection, options({ onAction }))
      .find((entry) => entry.key === 'open')?.onSelect()
    expect(onAction).toHaveBeenCalledWith({
      kind: 'open-worktree',
      selection: worktreeSelection,
    })

    menuItemsForSelection(repoSelection, options({ onAction }))
      .find((entry) => entry.key === 'new-worktree')?.onSelect()
    expect(onAction).toHaveBeenCalledWith({
      kind: 'new-worktree',
      selection: repoSelection,
    })
  })
})