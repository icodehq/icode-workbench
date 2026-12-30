import { useMemo, useState, useEffect, type ReactNode } from 'react'
import type { Session, SessionState } from '@shared/client/types/session'
import { renameSession } from '@shared/client/api/sessions'
import { Alert, Button, Menu, type MenuAnchor, type MenuItem } from '@shared/ui'
import {
  WorkspaceTabs,
  workspacePanelDomId,
  workspaceTabDomId,
} from './WorkspaceTabs'
import { FilesIcon } from '@shared/workbench/icons'
import {
  activeTab,
  type SessionTabIdentity,
  type SessionWorkspaceTab,
  type WorkspaceTabsState,
  type WorktreeTabIdentity,
} from './workspace-tabs'
import { RenameDialog } from './actions/RenameDialog'
import { SessionTabPane } from '@shared/session/SessionTabPane'
import { ChatSessionPane } from '@shared/session/chat/ChatSessionPane'
import type { SessionStatusAction, SessionStatusLabels } from '@shared/session/SessionStatusView'
import type { SessionActionKind } from '@shared/session/session-status'
import { FileEditorPane } from './files/FileEditorPane'
import { DiffPane } from './files/DiffPane'
import { AllChangesPane } from './review/AllChangesPane'
import type { OpenDiffInput } from './workspace-tabs'
import { useT } from '@shared/i18n'
import { bufferKey, fileBuffers, isBufferDirty, useFileBufferVersion } from './files/file-buffers'
import { Tilly } from './Tilly'

export interface WorkspaceSurfaceProps {
  state: WorkspaceTabsState
  visible: boolean
  onActivateTab: (worktreeKey: string, tabKey: string) => void
  onReorderTab?: (worktreeKey: string, tabKey: string, toIndex: number) => void
  onCloseTab: (worktreeKey: string, tabKey: string) => void
  onCloseTabs?: (
    worktreeKey: string,
    tabKeys: string[],
    activeTabKey?: string | null,
  ) => void
  onTabState: (worktreeKey: string, tabKey: string, state: SessionState) => void
  onBrowseFiles?: (identity: WorktreeTabIdentity) => void
  onPinTab?: (worktreeKey: string, tabKey: string) => void
  onFilesChanged?: () => void
  onShowHistory?: (path: string) => void
  onOpenFile?: (
    identity: WorktreeTabIdentity,
    path: string,
    options?: { preview?: boolean; line?: number | null },
  ) => void
  onOpenDiff?: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
  /** Sidebar-selected session, used as the Finish review target hint. */
  activeSessionId?: string | null
  /** Open a local absolute path with the OS default application. */
  onOpenPath?: (absolutePath: string) => void
  /** Reveal a local absolute path in the OS file manager. */
  onRevealPath?: (absolutePath: string) => void
  localHostId?: string | null
  scmRefreshKey?: number
  isAdmin?: boolean
  onSessionAction?: (
    action: SessionStatusAction,
    identity: SessionTabIdentity,
    title: string,
  ) => void
  onSessionSnapshot?: (identity: SessionTabIdentity, session: Session) => void
  pendingSessionId?: string | null
  pendingAction?: SessionActionKind | 'close' | null
  statusIllustration?: ReactNode
}

function EmptyState({
  title,
  body,
  action,
}: {
  title: string
  body: string
  action?: ReactNode
}) {
  return (
    <div className="auth-enter flex min-h-0 flex-1 items-center justify-center p-8">
      <div className="flex max-w-[22rem] flex-col items-center gap-4 text-center">
        <Tilly className="h-16 w-16" />
        <h1 className="text-balance text-[18px] font-semibold tracking-[-0.015em]">{title}</h1>
        <p className="text-pretty text-[12.5px] leading-relaxed text-muted">{body}</p>
        {action}
      </div>
    </div>
  )
}

function sessionIdentity(tab: SessionWorkspaceTab): SessionTabIdentity {
  return {
    hostId: tab.hostId,
    repoId: tab.repoId,
    worktreeId: tab.worktreeId,
    sessionId: tab.sessionId,
  }
}

export function WorkspaceSurface({
  state,
  visible,
  onActivateTab,
  onReorderTab,
  onCloseTab,
  onCloseTabs,
  onTabState,
  onBrowseFiles,
  onPinTab,
  onFilesChanged,
  onShowHistory,
  onOpenFile,
  onOpenDiff,
  activeSessionId = null,
  onOpenPath,
  onRevealPath,
  localHostId = null,
  scmRefreshKey = 0,
  isAdmin = false,
  onSessionAction,
  onSessionSnapshot,
  pendingSessionId = null,
  pendingAction = null,
  statusIllustration,
}: WorkspaceSurfaceProps) {
  const t = useT()
  const sessionLabels = useMemo<SessionStatusLabels>(() => ({
    loading: t('Loading session…'),
    loadFailedTitle: t('Session details could not be loaded.'),
    restartFresh: t('Restart fresh'),
    closeTab: t('Close tab'),
    moreActions: t('More actions'),
    retry: t('Retry'),
    remove: t('Remove…'),
    stop: t('Stop'),
    resume: t('Resume'),
    hostOffline: t('The host is offline.'),
  }), [t])
  const bufferVersion = useFileBufferVersion()
  const [saveNotice, setSaveNotice] = useState<string | null>(null)
  const [tabMenu, setTabMenu] = useState<{
    worktreeKey: string
    tab: SessionWorkspaceTab
    anchor: MenuAnchor
  } | null>(null)
  const [renameTab, setRenameTab] = useState<SessionWorkspaceTab | null>(null)
  const worktree = state.activeWorktreeKey === null
    ? null
    : state.worktrees[state.activeWorktreeKey] ?? null
  const current = activeTab(state)
  const empty = worktree === null || worktree.tabs.length === 0 || current === null

  const dirtyKeys = new Set<string>()
  for (const entry of Object.values(state.worktrees)) {
    for (const tab of entry.tabs) {
      if (tab.kind !== 'file') continue
      const buffer = fileBuffers.get(bufferKey(tab.hostId, tab.repoId, tab.worktreeId, tab.path))
      if (isBufferDirty(buffer)) dirtyKeys.add(tab.key)
    }
  }

  async function saveAll(): Promise<void> {
    const result = await fileBuffers.saveAll()
    setSaveNotice(result.message ?? null)
  }

  // Editing a preview pins it immediately, so the next preview cannot replace
  // a buffer the user has already changed.
  useEffect(() => {
    for (const entry of Object.values(state.worktrees)) {
      for (const tab of entry.tabs) {
        if (tab.kind !== 'file' || !tab.preview) continue
        const buffer = fileBuffers.get(bufferKey(tab.hostId, tab.repoId, tab.worktreeId, tab.path))
        if (isBufferDirty(buffer)) onPinTab?.(entry.key, tab.key)
      }
    }
  }, [bufferVersion, onPinTab, state])

  const menuWorktree = tabMenu === null ? null : state.worktrees[tabMenu.worktreeKey] ?? null
  const menuIndex = tabMenu === null || menuWorktree === null
    ? -1
    : menuWorktree.tabs.findIndex((entry) => entry.key === tabMenu.tab.key)
  const otherSessionKeys = tabMenu === null || menuWorktree === null
    ? []
    : menuWorktree.tabs
      .filter((entry) => entry.kind === 'session' && entry.key !== tabMenu.tab.key)
      .map((entry) => entry.key)
  const rightSessionKeys = menuWorktree === null || menuIndex < 0
    ? []
    : menuWorktree.tabs
      .slice(menuIndex + 1)
      .filter((entry) => entry.kind === 'session')
      .map((entry) => entry.key)
  const tabMenuItems: MenuItem[] = tabMenu === null
    ? []
    : [
        {
          key: 'close',
          label: t('Close tab'),
          onSelect: () => onCloseTab(tabMenu.worktreeKey, tabMenu.tab.key),
        },
        {
          key: 'close-others',
          label: t('Close other sessions'),
          disabled: otherSessionKeys.length === 0 || onCloseTabs === undefined,
          onSelect: () => onCloseTabs?.(
            tabMenu.worktreeKey,
            otherSessionKeys,
            tabMenu.tab.key,
          ),
        },
        {
          key: 'close-right',
          label: t('Close sessions to the right'),
          disabled: rightSessionKeys.length === 0 || onCloseTabs === undefined,
          onSelect: () => onCloseTabs?.(
            tabMenu.worktreeKey,
            rightSessionKeys,
            tabMenu.tab.key,
          ),
        },
        {
          key: 'rename',
          label: t('Rename session'),
          separatorBefore: true,
          disabled: pendingSessionId === tabMenu.tab.sessionId && pendingAction !== null,
          onSelect: () => setRenameTab(tabMenu.tab),
        },
        ...(tabMenu.tab.state === 'live' ? [{
          key: 'stop',
          label: t('Stop session'),
          separatorBefore: true,
          disabled: pendingSessionId === tabMenu.tab.sessionId && pendingAction !== null,
          onSelect: () => onSessionAction?.(
            'stop',
            sessionIdentity(tabMenu.tab),
            tabMenu.tab.title,
          ),
        }] : []),
        ...(tabMenu.tab.state === 'exited'
          || tabMenu.tab.state === 'failed'
          || tabMenu.tab.state === 'unavailable' ? [{
          key: 'remove',
          label: t('Remove session…'),
          danger: true,
          separatorBefore: true,
          disabled: pendingSessionId === tabMenu.tab.sessionId && pendingAction !== null,
          onSelect: () => onSessionAction?.(
            'remove',
            sessionIdentity(tabMenu.tab),
            tabMenu.tab.title,
          ),
        }] : []),
      ]

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      {worktree && worktree.tabs.length > 0 ? (
        <WorkspaceTabs
          tabs={worktree.tabs}
          activeKey={worktree.activeTabKey}
          dirtyKeys={dirtyKeys}
          onActivate={(tabKey) => onActivateTab(worktree.key, tabKey)}
          onReorder={(tabKey, toIndex) => onReorderTab?.(worktree.key, tabKey, toIndex)}
          onClose={(tabKey) => onCloseTab(worktree.key, tabKey)}
          onPin={(tabKey) => onPinTab?.(worktree.key, tabKey)}
          onSaveAll={() => void saveAll()}
          onTabContextMenu={(tab, anchor) => setTabMenu({
            worktreeKey: worktree.key,
            tab,
            anchor,
          })}
        />
      ) : null}
      {saveNotice !== null ? (
        <div className="shrink-0 px-3 py-1.5">
          <Alert
            type="error"
            showIcon
            message={saveNotice}
            closable
            onClose={() => setSaveNotice(null)}
          />
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {Object.values(state.worktrees).flatMap((entry) => {
          const chatTargets = entry.tabs
            .filter((tab): tab is SessionWorkspaceTab => tab.kind === 'session' && tab.sessionKind === 'chat')
            .map((tab) => ({ tabKey: tab.key, sessionId: tab.sessionId, title: tab.title }))
          return entry.tabs.map((tab) => {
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
                {tab.kind === 'session' ? (
                  tab.sessionKind === 'chat' ? (
                    <ChatSessionPane
                      hostId={tab.hostId}
                      sessionId={tab.sessionId}
                      title={tab.title}
                      visible={paneVisible}
                      isAdmin={isAdmin}
                      sessionState={tab.state}
                      {...(tab.worktreePath === undefined ? {} : { workspaceRoot: tab.worktreePath })}
                      pendingAction={pendingSessionId === tab.sessionId ? pendingAction : null}
                      labels={sessionLabels}
                      translate={t}
                      onSessionSnapshot={(session) => onSessionSnapshot?.(
                        {
                          hostId: tab.hostId,
                          repoId: tab.repoId,
                          worktreeId: tab.worktreeId,
                          sessionId: tab.sessionId,
                        },
                        session,
                      )}
                      onAction={(action) => onSessionAction?.(
                        action,
                        {
                          hostId: tab.hostId,
                          repoId: tab.repoId,
                          worktreeId: tab.worktreeId,
                          sessionId: tab.sessionId,
                        },
                        tab.title,
                      )}
                    />
                  ) : (
                    <SessionTabPane
                      key={`${tab.key}:${tab.attachRevision}`}
                      tab={tab}
                      visible={paneVisible}
                      isAdmin={isAdmin}
                      pendingAction={pendingSessionId === tab.sessionId ? pendingAction : null}
                      labels={sessionLabels}
                      translate={t}
                      illustration={statusIllustration}
                      onOpenFile={(target) => onOpenFile?.(
                        {
                          hostId: tab.hostId,
                          repoId: tab.repoId,
                          worktreeId: tab.worktreeId,
                        },
                        target.relativePath,
                        { line: target.line },
                      )}
                      onOpenPath={
                        onOpenPath !== undefined &&
                        localHostId !== null &&
                        tab.hostId === localHostId
                          ? onOpenPath
                          : undefined
                      }
                      onRevealPath={
                        onRevealPath !== undefined &&
                        localHostId !== null &&
                        tab.hostId === localHostId
                          ? onRevealPath
                          : undefined
                      }
                      onSessionState={(next) => onTabState(entry.key, tab.key, next)}
                      onSessionSnapshot={(session) => onSessionSnapshot?.(
                        {
                          hostId: tab.hostId,
                          repoId: tab.repoId,
                          worktreeId: tab.worktreeId,
                          sessionId: tab.sessionId,
                        },
                        session,
                      )}
                      onAction={(action) => onSessionAction?.(
                        action,
                        {
                          hostId: tab.hostId,
                          repoId: tab.repoId,
                          worktreeId: tab.worktreeId,
                          sessionId: tab.sessionId,
                        },
                        tab.title,
                      )}
                    />
                  )
                ) : tab.kind === 'diff' ? (
                  <DiffPane
                    hostId={tab.hostId}
                    worktreeId={tab.worktreeId}
                    path={tab.path}
                    oldPath={tab.oldPath}
                    from={tab.from}
                    to={tab.to}
                    scope={tab.scope}
                    revisionLabel={tab.revisionLabel}
                    refreshKey={tab.scope !== undefined ? scmRefreshKey : 0}
                    preferredSessionId={activeSessionId}
                    onChanged={onFilesChanged}
                    onClose={() => onCloseTab(entry.key, tab.key)}
                    onOpenThread={(thread) => onOpenDiff?.({
                      hostId: tab.hostId,
                      repoId: tab.repoId,
                      worktreeId: tab.worktreeId,
                    }, {
                      from: '',
                      to: '',
                      scope: thread.scope,
                      path: thread.filePath,
                      ...(thread.oldPath !== undefined ? { oldPath: thread.oldPath } : {}),
                    })}
                  />
                ) : tab.kind === 'review' ? (
                  <AllChangesPane
                    identity={{
                      hostId: tab.hostId,
                      repoId: tab.repoId,
                      worktreeId: tab.worktreeId,
                    }}
                    refreshKey={scmRefreshKey}
                    activeSessionId={activeSessionId}
                    onOpenDiff={onOpenDiff}
                    onChanged={onFilesChanged}
                    onClose={() => onCloseTab(entry.key, tab.key)}
                  />
                ) : (
                  <FileEditorPane
                    hostId={tab.hostId}
                    repoId={tab.repoId}
                    worktreeId={tab.worktreeId}
                    path={tab.path}
                    onClose={() => onCloseTab(entry.key, tab.key)}
                    gotoLine={tab.gotoLine ?? null}
                    onGitChanged={onFilesChanged}
                    onShowHistory={onShowHistory}
                    onOpenFile={(target) => onOpenFile?.({
                      hostId: tab.hostId,
                      repoId: tab.repoId,
                      worktreeId: tab.worktreeId,
                    }, target)}
                    chatTargets={chatTargets}
                    onActivateChatTab={(tabKey) => onActivateTab(entry.key, tabKey)}
                  />
                )}
              </div>
            )
          })
        })}
        {empty ? (
          <EmptyState
            title={worktree === null ? t('No workspace open') : t('No session open')}
            body={worktree === null
              ? t('Select a worktree or session in the sidebar.')
              : worktree.tabs.length === 0
                ? t('Start a session or browse the files in this worktree.')
                : t('Select a session or file tab above.')}
            action={worktree !== null && onBrowseFiles !== undefined ? (
              <Button
                size="sm"
                icon={<FilesIcon className="h-3.5 w-3.5" />}
                onClick={() => onBrowseFiles({
                  hostId: worktree.hostId,
                  repoId: worktree.repoId,
                  worktreeId: worktree.worktreeId,
                })}
              >
                {t('Browse files')}
              </Button>
            ) : undefined}
          />
        ) : null}
      </div>
      <Menu
        open={tabMenu !== null}
        anchor={tabMenu?.anchor ?? null}
        items={tabMenuItems}
        onClose={() => setTabMenu(null)}
        ariaLabel={t('Session tab actions')}
      />
      {renameTab !== null ? (
        <RenameDialog
          open
          title={t('Rename session')}
          label={t('Session title')}
          initialValue={renameTab.title}
          onClose={() => setRenameTab(null)}
          onSubmit={async (title) => {
            const result = await renameSession(
              renameTab.hostId,
              renameTab.sessionId,
              title,
            )
            onSessionSnapshot?.(sessionIdentity(renameTab), result.session)
          }}
        />
      ) : null}
    </section>
  )
}
