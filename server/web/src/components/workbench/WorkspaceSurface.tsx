import type { SessionState } from '../../types/session'
import {
  WorkspaceTabs,
  workspacePanelDomId,
  workspaceTabDomId,
} from './WorkspaceTabs'
import { SessionIcon } from './icons'
import { activeTab, type WorkspaceTabsState } from './workspace-tabs'
import { TerminalPane } from './terminal/TerminalPane'

export interface WorkspaceSurfaceProps {
  state: WorkspaceTabsState
  visible: boolean
  onActivateTab: (worktreeKey: string, tabKey: string) => void
  onCloseTab: (worktreeKey: string, tabKey: string) => void
  onTabState: (worktreeKey: string, tabKey: string, state: SessionState) => void
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="auth-enter flex min-h-0 flex-1 items-center justify-center p-8">
      <div className="max-w-sm space-y-3 text-center">
        <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-panel-raised text-muted">
          <SessionIcon className="h-[18px] w-[18px]" />
        </span>
        <h1 className="text-balance text-xl font-semibold tracking-tight">{title}</h1>
        <p className="text-pretty text-xs leading-relaxed text-muted">{body}</p>
      </div>
    </div>
  )
}

export function WorkspaceSurface({
  state,
  visible,
  onActivateTab,
  onCloseTab,
  onTabState,
}: WorkspaceSurfaceProps) {
  const worktree = state.activeWorktreeKey === null
    ? null
    : state.worktrees[state.activeWorktreeKey] ?? null
  const current = activeTab(state)
  const empty = worktree === null || worktree.tabs.length === 0 || current === null

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      {worktree && worktree.tabs.length > 0 ? (
        <WorkspaceTabs
          tabs={worktree.tabs}
          activeKey={worktree.activeTabKey}
          onActivate={(tabKey) => onActivateTab(worktree.key, tabKey)}
          onClose={(tabKey) => onCloseTab(worktree.key, tabKey)}
        />
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {Object.values(state.worktrees).flatMap((entry) => (
          entry.tabs.map((tab) => {
            const paneVisible = visible
              && entry.key === state.activeWorktreeKey
              && tab.key === entry.activeTabKey
            return (
              <div
                key={tab.key}
                id={workspacePanelDomId(tab.key)}
                role="tabpanel"
                aria-labelledby={workspaceTabDomId(tab.key)}
                hidden={!paneVisible}
                className={paneVisible
                  ? 'absolute inset-0 flex min-h-0 flex-col'
                  : 'hidden'}
              >
                <TerminalPane
                  key={`${tab.key}:${tab.attachRevision}`}
                  hostId={tab.hostId}
                  sessionId={tab.sessionId}
                  title={tab.title}
                  visible={paneVisible}
                  onSessionState={(next) => onTabState(entry.key, tab.key, next)}
                />
              </div>
            )
          })
        ))}
        {empty ? (
          <EmptyState
            title={worktree === null ? 'No workspace open' : 'No session open'}
            body={worktree === null
              ? 'Select a worktree or session in the sidebar.'
              : 'Select a session in this worktree.'}
          />
        ) : null}
      </div>
    </section>
  )
}
