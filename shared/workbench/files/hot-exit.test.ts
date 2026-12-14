import { describe, expect, it } from 'vitest'
import type { FileBuffer } from '@shared/workbench/files/file-buffers'
import { bufferKey } from '@shared/workbench/files/file-buffers'
import { buildHotExitSnapshot } from '@shared/workbench/files/hot-exit'
import type { WorkspaceTabsState } from '@shared/workbench/workspace-tabs'

function buffer(overrides: Partial<FileBuffer> = {}): FileBuffer {
  return {
    hostId: 'hst_1',
    repoId: 'repo_1',
    worktreeId: 'wt_1',
    path: 'src/main.ts',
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
    ...overrides,
  }
}

describe('hot exit snapshot', () => {
  it('keeps file tabs and their buffers, normalizing previews', () => {
    const state: WorkspaceTabsState = {
      activeWorktreeKey: 'worktree:hst_1:repo_1:wt_1',
      worktrees: {
        'worktree:hst_1:repo_1:wt_1': {
          key: 'worktree:hst_1:repo_1:wt_1',
          hostId: 'hst_1',
          repoId: 'repo_1',
          worktreeId: 'wt_1',
          activeTabKey: 'file:hst_1:repo_1:wt_1:src%2Fmain.ts',
          tabs: [
            {
              kind: 'file',
              key: 'file:hst_1:repo_1:wt_1:src%2Fmain.ts',
              hostId: 'hst_1',
              repoId: 'repo_1',
              worktreeId: 'wt_1',
              path: 'src/main.ts',
              title: 'main.ts',
              preview: true,
              pinned: false,
              gotoLine: 12,
            },
            {
              kind: 'session',
              key: 'session:hst_1:repo_1:wt_1:ses_1',
              hostId: 'hst_1',
              repoId: 'repo_1',
              worktreeId: 'wt_1',
              sessionId: 'ses_1',
              title: 'Agent',
              state: 'live',
              attachRevision: 0,
            },
          ],
        },
      },
    }
    const key = bufferKey('hst_1', 'repo_1', 'wt_1', 'src/main.ts')
    const snapshot = buildHotExitSnapshot(state, {
      [key]: buffer({ load: 'loading', saving: true, conflict: { missing: false } }),
    })

    expect(snapshot.version).toBe(1)
    expect(snapshot.activeWorktreeKey).toBe('worktree:hst_1:repo_1:wt_1')
    const tabs = snapshot.worktrees['worktree:hst_1:repo_1:wt_1']?.tabs ?? []
    expect(tabs).toHaveLength(1)
    expect(tabs[0]).toMatchObject({ kind: 'file', preview: false, pinned: true })
    expect(tabs[0]?.gotoLine).toBeUndefined()
    expect(snapshot.buffers[key]).toMatchObject({
      load: 'failed',
      saving: false,
      conflict: null,
      text: 'draft',
      savedText: 'saved',
    })
  })

  it('omits worktrees that only contain session tabs', () => {
    const state: WorkspaceTabsState = {
      activeWorktreeKey: null,
      worktrees: {
        'worktree:hst_1:repo_1:wt_1': {
          key: 'worktree:hst_1:repo_1:wt_1',
          hostId: 'hst_1',
          repoId: 'repo_1',
          worktreeId: 'wt_1',
          activeTabKey: 'session:hst_1:repo_1:wt_1:ses_1',
          tabs: [{
            kind: 'session',
            key: 'session:hst_1:repo_1:wt_1:ses_1',
            hostId: 'hst_1',
            repoId: 'repo_1',
            worktreeId: 'wt_1',
            sessionId: 'ses_1',
            title: 'Agent',
            state: 'live',
            attachRevision: 0,
          }],
        },
      },
    }
    const snapshot = buildHotExitSnapshot(state, {})
    expect(snapshot.worktrees).toEqual({})
  })
})
