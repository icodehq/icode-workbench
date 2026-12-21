import { useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import { DiffPane } from '@shared/workbench/files/DiffPane'
import { InspectorPane, type InspectorMode } from '@shared/workbench/InspectorPane'
import { AllChangesPane } from '@shared/workbench/review/AllChangesPane'
import type { OpenDiffInput, WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import '../src/styles.css'
import './harness.css'

const host: Host = {
  id: 'hst_e2e',
  name: 'e2e',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1',
  revoked: false,
  lastSeenAt: null,
}

const repo: Repo = {
  id: 'repo_e2e',
  path: '/src/atlas',
  name: 'atlas',
  defaultBranch: 'main',
  available: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const worktree: Worktree = {
  id: 'wt_e2e',
  repoId: 'repo_e2e',
  kind: 'managed',
  path: '/src/atlas-feature',
  branch: 'feature/review',
  baseRef: 'main',
  baseOid: 'abcdef1234567890',
  state: 'ready',
  locked: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const identity: WorktreeTabIdentity = {
  hostId: host.id,
  repoId: repo.id,
  worktreeId: worktree.id,
}

function ReviewHarness() {
  const [mode, setMode] = useState<InspectorMode>('changes')
  const [view, setView] = useState<'diff' | 'all'>('diff')
  const [path, setPath] = useState('src/auth/session.ts')
  const [scope, setScope] = useState<OpenDiffInput['scope']>('unstaged')
  const [refreshKey, setRefreshKey] = useState(0)

  function openDiff(_identity: WorktreeTabIdentity, input: OpenDiffInput): void {
    setPath(input.path)
    if (input.scope !== undefined) setScope(input.scope)
    setView('diff')
  }

  return (
    <div className="flex h-dvh min-h-0 bg-canvas text-ink" data-review-harness="">
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
          <button
            type="button"
            data-e2e-view="diff"
            aria-pressed={view === 'diff'}
            className={`rounded px-2 py-1 text-[11px] ${view === 'diff' ? 'bg-panel-raised text-ink' : 'text-muted'}`}
            onClick={() => setView('diff')}
          >
            Diff
          </button>
          <button
            type="button"
            data-e2e-view="all"
            aria-pressed={view === 'all'}
            className={`rounded px-2 py-1 text-[11px] ${view === 'all' ? 'bg-panel-raised text-ink' : 'text-muted'}`}
            onClick={() => setView('all')}
          >
            All changes
          </button>
          <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-muted">{path}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {view === 'diff' ? (
            <DiffPane
              key={`${path}:${scope ?? 'rev'}`}
              hostId={host.id}
              worktreeId={worktree.id}
              path={path}
              from=""
              to=""
              scope={scope}
              refreshKey={refreshKey}
              preferredSessionId="ses_e2e"
              onChanged={() => setRefreshKey((current) => current + 1)}
              onOpenThread={(thread) => {
                setPath(thread.filePath)
                setScope(thread.scope)
                setView('diff')
              }}
            />
          ) : (
            <AllChangesPane
              identity={identity}
              refreshKey={refreshKey}
              activeSessionId="ses_e2e"
              onOpenDiff={openDiff}
              onChanged={() => setRefreshKey((current) => current + 1)}
              onClose={() => setView('diff')}
            />
          )}
        </div>
      </main>
      <div
        className="flex min-h-0 shrink-0"
        style={{ '--inspector-width': '332px' } as CSSProperties}
      >
        <InspectorPane
          selection={{ kind: 'worktree', host, repo, worktree }}
          providers={[]}
          mode={mode}
          onModeChange={setMode}
          onOpenFile={() => undefined}
          onOpenDiff={openDiff}
          onReviewAll={() => setView('all')}
          onShowHistory={() => setMode('history')}
          onClose={() => undefined}
        />
      </div>
    </div>
  )
}

const root = document.getElementById('root')
if (root === null) throw new Error('missing #root')
createRoot(root).render(<ReviewHarness />)
