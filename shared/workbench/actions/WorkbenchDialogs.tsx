import { renameHost } from '@shared/client/api/hosts'
import { renameRepo } from '@shared/client/api/repos'
import { renameSession } from '@shared/client/api/sessions'
import type { SessionSelection } from '@shared/workbench/tree-model'
import { CloneRepositoryDialog } from './CloneRepositoryDialog'
import { NewSessionDialog } from './NewSessionDialog'
import { OpenFolderDialog } from './OpenFolderDialog'
import { RetryPreparationDialog } from './RetryPreparationDialog'
import { NewWorktreeDialog } from './NewWorktreeDialog'
import { RemoveRepositoryDialog } from './RemoveRepositoryDialog'
import { RemoveWorktreeDialog } from './RemoveWorktreeDialog'
import { RepositorySettingsDialog } from './RepositorySettingsDialog'
import { RenameDialog } from './RenameDialog'
import { RevokeHostDialog } from './RevokeHostDialog'
import type { WorkbenchDialog, WorkbenchDialogCallbacks } from './dialog-types'
import { useT } from '@shared/i18n'

export interface WorkbenchDialogsProps {
  dialog: WorkbenchDialog | null
  isAdmin: boolean
  callbacks: WorkbenchDialogCallbacks
}

export function WorkbenchDialogs({
  dialog,
  isAdmin,
  callbacks,
}: WorkbenchDialogsProps) {
  const t = useT()
  if (dialog === null) return null

  if (dialog.kind === 'open-folder') {
    return (
      <OpenFolderDialog
        open
        host={dialog.host}
        initialPath={dialog.initialPath}
        onClose={callbacks.onClose}
        onRepositoryChanged={callbacks.onRepositoryUpserted}
      />
    )
  }

  if (dialog.kind === 'clone-repository') {
    return (
      <CloneRepositoryDialog
        open
        host={dialog.host}
        onClose={callbacks.onClose}
        onRepositoryChanged={callbacks.onRepositoryUpserted}
        onAdopt={callbacks.onOpenFolder}
      />
    )
  }

  if (dialog.kind === 'remove-repository') {
    return (
      <RemoveRepositoryDialog
        open
        host={dialog.host}
        repo={dialog.repo}
        onClose={callbacks.onClose}
        onRemoved={callbacks.onRepositoryRemoved}
      />
    )
  }

  if (dialog.kind === 'retry-preparation') {
    return (
      <RetryPreparationDialog
        open
        host={dialog.host}
        repo={dialog.repo}
        onClose={callbacks.onClose}
        onRepositoryChanged={callbacks.onRepositoryUpserted}
      />
    )
  }

  if (dialog.kind === 'new-worktree') {
    return (
      <NewWorktreeDialog
        open
        host={dialog.host}
        repo={dialog.repo}
        onClose={callbacks.onClose}
        onCreated={(worktree) => callbacks.onWorktreeCreated(dialog.host, dialog.repo, worktree)}
      />
    )
  }

  if (dialog.kind === 'new-session') {
    return (
      <NewSessionDialog
        open
        host={dialog.host}
        repo={dialog.repo}
        worktree={dialog.worktree}
        isAdmin={isAdmin}
        onClose={callbacks.onClose}
        onCreated={callbacks.onSessionCreated}
      />
    )
  }

  if (dialog.kind === 'rename-host') {
    return (
      <RenameDialog
        open
        title={t('Rename host')}
        label={t('Host name')}
        initialValue={dialog.host.name}
        onClose={callbacks.onClose}
        onSubmit={async (name) => {
          const result = await renameHost(dialog.host.id, name)
          callbacks.onHostRenamed(result.host)
        }}
      />
    )
  }

  if (dialog.kind === 'rename-repo') {
    return (
      <RenameDialog
        open
        title={t('Rename repository')}
        label={t('Repository name')}
        initialValue={dialog.repo.name}
        onClose={callbacks.onClose}
        onSubmit={async (name) => {
          const result = await renameRepo(dialog.host.id, dialog.repo.id, name)
          callbacks.onRepoRenamed(dialog.host, result.repo)
        }}
      />
    )
  }

  if (dialog.kind === 'repository-settings') {
    return (
      <RepositorySettingsDialog
        open
        host={dialog.host}
        repo={dialog.repo}
        onClose={callbacks.onClose}
        onSaved={(repo) => {
          const notify = callbacks.onRepoUpdated ?? callbacks.onRepoRenamed
          notify(dialog.host, repo)
        }}
        onRemoved={(host, repo) => callbacks.onRepositoryRemoved(host, repo)}
      />
    )
  }

  if (dialog.kind === 'rename-session') {
    return (
      <RenameDialog
        open
        title={t('Rename session')}
        label={t('Session title')}
        initialValue={dialog.session.title}
        onClose={callbacks.onClose}
        onSubmit={async (title) => {
          const result = await renameSession(dialog.host.id, dialog.session.id, title)
          const selection: SessionSelection = {
            kind: 'session',
            host: dialog.host,
            repo: dialog.repo,
            worktree: dialog.worktree,
            session: result.session,
          }
          callbacks.onSessionRenamed(selection)
        }}
      />
    )
  }

  if (dialog.kind === 'remove-worktree') {
    return (
      <RemoveWorktreeDialog
        open
        hostId={dialog.host.id}
        repoLabel={dialog.repo.name || dialog.repo.path}
        worktree={dialog.worktree}
        onClose={callbacks.onClose}
        onRemoved={(branchDeleteError) => {
          callbacks.onWorktreeRemoved(
            dialog.host,
            dialog.repo,
            dialog.worktree,
            branchDeleteError,
          )
        }}
      />
    )
  }

  return (
    <RevokeHostDialog
      open
      host={dialog.host}
      onClose={callbacks.onClose}
      onRevoked={() => callbacks.onHostRevoked(dialog.host)}
      {...(callbacks.revokeHost !== undefined ? { revoke: callbacks.revokeHost } : {})}
    />
  )
}
