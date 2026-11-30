import { FolderGit2, FolderOpen, GitFork } from 'lucide-react'
import { useT } from '../../i18n/use-i18n'

type Props = {
  /** Two explicit commands: open an existing folder or clone a repository. */
  onAddProject: (mode: 'open' | 'clone') => void
}

/**
 * The only surface shown before a project exists. Projects themselves live in
 * the sidebar; there is no project wall once one is registered.
 */
export default function WorkspaceWelcome({ onAddProject }: Props): React.JSX.Element {
  const t = useT()
  return (
    <div className="flex flex-1 items-center justify-center p-8" data-testid="empty-workspace">
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-6">
        <div className="flex items-center gap-2">
          <FolderGit2 size={15} className="text-muted-foreground" />
          <h1 className="text-[14px] font-semibold">{t('projects.empty.title')}</h1>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {t('projects.empty.body')}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[11px] font-medium text-accent-ink hover:opacity-90"
            onClick={() => onAddProject('open')}
            data-testid="empty-add-repo"
          >
            <FolderOpen size={12} />
            {t('projects.openFolder')}
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => onAddProject('clone')}
            data-testid="empty-clone-repo"
          >
            <GitFork size={12} />
            {t('projects.cloneRepository')}
          </button>
        </div>
      </div>
    </div>
  )
}
