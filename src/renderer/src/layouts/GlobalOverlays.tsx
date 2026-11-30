import type { ComponentProps } from 'react'
import AddRepositoryDialog from '../components/AddRepositoryDialog'
import AppCloseGuard from '../components/AppCloseGuard'
import BranchCleanupDialog from '../components/BranchCleanupDialog'
import CommandPalette from '../components/CommandPalette'
import NewSessionDialog from '../components/NewSessionDialog'
import NotificationsDrawer from '../components/NotificationsDrawer'
import QuickOpen from '../components/QuickOpen'
import SessionHistoryDialog from '../components/SessionHistoryDialog'
import WorktreeCleanupDialog from '../components/WorktreeCleanupDialog'
import UpdateRestartDialog from '../updates/UpdateRestartDialog'

type Props = {
  /** Always mounted; visibility is controlled by the drawer's `open` prop. */
  notifications: ComponentProps<typeof NotificationsDrawer>
  /** Always mounted; visibility is controlled by the palette's `open` prop. */
  palette: ComponentProps<typeof CommandPalette>
  /** Mounted only while a session owns the file palette. */
  quickOpen: ComponentProps<typeof QuickOpen> | null
  /** Mounted only while the global history is open. */
  history: ComponentProps<typeof SessionHistoryDialog> | null
  /** Open folder or clone repository, with the entry point's chosen mode. */
  addProject: ComponentProps<typeof AddRepositoryDialog> | null
  newSession: ComponentProps<typeof NewSessionDialog> | null
  sessionCleanup: ComponentProps<typeof WorktreeCleanupDialog> | null
  branchCleanup: ComponentProps<typeof BranchCleanupDialog> | null
  /** Resolves a Files scope to an owner session for the close-time save. */
  resolveFileScopeOwner: (scopeKey: string) => string | null
}

/**
 * The application's global overlays. This component owns only the mount
 * conditions and their order; open flags and busy state stay with their
 * existing owners in the composition root.
 */
export default function GlobalOverlays({
  notifications,
  palette,
  quickOpen,
  history,
  addProject,
  newSession,
  sessionCleanup,
  branchCleanup,
  resolveFileScopeOwner
}: Props): React.JSX.Element {
  return (
    <>
      <NotificationsDrawer {...notifications} />

      <CommandPalette {...palette} />

      {quickOpen !== null ? <QuickOpen {...quickOpen} /> : null}

      {history !== null ? <SessionHistoryDialog {...history} /> : null}

      {addProject !== null ? <AddRepositoryDialog {...addProject} /> : null}

      {newSession !== null ? <NewSessionDialog {...newSession} /> : null}

      {sessionCleanup !== null ? (
        <WorktreeCleanupDialog {...sessionCleanup} />
      ) : null}

      {branchCleanup !== null ? <BranchCleanupDialog {...branchCleanup} /> : null}

      <AppCloseGuard resolveOwner={resolveFileScopeOwner} />

      <UpdateRestartDialog />
    </>
  )
}
