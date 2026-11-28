import { AlertTriangle, FolderOpen, Save, Trash2 } from 'lucide-react'
import { useT, useTp } from '../i18n/use-i18n'
import { Button } from './ui/Button'
import { ConfirmDialog } from './ui/ConfirmDialog'

type UnsavedFilesDialogProps = {
  path: string
  multiple: boolean
  busy?: boolean
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
}

/** Save / Discard / Cancel when closing one tab or all tabs. */
export function UnsavedFilesDialog({
  path,
  multiple,
  busy = false,
  onSave,
  onDiscard,
  onCancel
}: UnsavedFilesDialogProps): React.JSX.Element {
  const t = useT()
  return (
    <ConfirmDialog
      label={t('files.unsaved.label')}
      testId="files-unsaved-dialog"
      title={multiple ? t('files.unsaved.title.other') : t('files.unsaved.title.one')}
      icon={AlertTriangle}
      iconClassName="text-signal"
      onClose={busy ? undefined : onCancel}
      cancel={{ onClick: onCancel, disabled: busy, testId: 'files-unsaved-cancel' }}
      middle={
        <Button
          variant="destructive-soft"
          onClick={onDiscard}
          disabled={busy}
          data-testid="files-unsaved-discard"
        >
          <Trash2 size={12} />
          {multiple ? t('files.unsaved.discardAll') : t('files.unsaved.discard')}
        </Button>
      }
      confirm={{
        label: busy
          ? t('files.saving')
          : multiple
            ? t('files.unsaved.saveAll')
            : t('files.unsaved.save'),
        icon: Save,
        onClick: onSave,
        disabled: busy,
        testId: 'files-unsaved-save'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {multiple
          ? t('files.unsaved.bodyMany')
          : t('files.unsaved.bodyOne', { path })}{' '}
        {t('files.unsaved.bodySuffix')}
      </p>
    </ConfirmDialog>
  )
}

type SaveConflictDialogProps = {
  path: string
  /** Backend detail, which distinguishes changed from deleted when known. */
  detail?: string
  busy?: boolean
  onOverwrite: () => void
  onReload: () => void
  onCancel: () => void
}

/** The file changed between the read and the save. */
export function SaveConflictDialog({
  path,
  detail,
  busy = false,
  onOverwrite,
  onReload,
  onCancel
}: SaveConflictDialogProps): React.JSX.Element {
  const t = useT()
  return (
    <ConfirmDialog
      label={t('files.conflict.label')}
      testId="files-conflict-dialog"
      title={t('files.conflict.title')}
      icon={AlertTriangle}
      iconClassName="text-signal"
      onClose={busy ? undefined : onCancel}
      cancel={{ onClick: onCancel, disabled: busy, testId: 'files-conflict-cancel' }}
      middle={
        <Button
          variant="outline"
          onClick={onReload}
          disabled={busy}
          data-testid="files-conflict-reload"
        >
          {t('files.conflict.reload')}
        </Button>
      }
      confirm={{
        label: busy ? t('files.saving') : t('files.conflict.overwrite'),
        variant: 'destructive',
        onClick: onOverwrite,
        disabled: busy,
        testId: 'files-conflict-overwrite'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {t('files.conflict.body', { path })}
        {detail ? <span className="mt-1 block text-[11px] text-signal">{detail}</span> : null}
      </p>
    </ConfirmDialog>
  )
}

type DeleteFilesDialogProps = {
  paths: readonly string[]
  dirtyCount: number
  useTrash: boolean
  busy?: boolean
  onConfirm: () => void
  onConfirmPermanent: () => void
  onCancel: () => void
}

/** One confirmation for a single file or a batch. */
export function DeleteFilesDialog({
  paths,
  dirtyCount,
  useTrash,
  busy = false,
  onConfirm,
  onConfirmPermanent,
  onCancel
}: DeleteFilesDialogProps): React.JSX.Element {
  const t = useT()
  const tp = useTp()
  const names = paths.slice(0, 10)
  return (
    <ConfirmDialog
      label={t('files.delete.label')}
      testId="files-delete-dialog"
      title={
        paths.length === 1
          ? t('files.delete.title.one')
          : t('files.delete.title.other', { count: paths.length })
      }
      icon={AlertTriangle}
      iconClassName="text-signal"
      onClose={busy ? undefined : onCancel}
      cancel={{ onClick: onCancel, disabled: busy, testId: 'files-delete-cancel' }}
      middle={
        useTrash ? (
          <Button
            variant="destructive-soft"
            onClick={onConfirmPermanent}
            disabled={busy}
            data-testid="files-delete-permanent"
          >
            {t('files.delete.permanent')}
          </Button>
        ) : undefined
      }
      confirm={{
        label: busy
          ? t('files.deleting')
          : useTrash
            ? t('files.delete.moveToTrash')
            : paths.length === 1
              ? t('files.delete.delete')
              : t('files.delete.count', { count: paths.length }),
        variant: 'destructive',
        onClick: onConfirm,
        disabled: busy,
        testId: 'files-delete-confirm'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {useTrash ? t('files.delete.bodyTrash') : t('files.delete.bodyPermanent')}{' '}
        {t('files.delete.bodySuffix')}
      </p>
      <ul className="mt-2 max-h-40 overflow-auto rounded border border-border bg-background p-2 font-mono text-[10px] text-foreground">
        {names.map((path) => (
          <li key={path} className="truncate" title={path}>
            {path}
          </li>
        ))}
        {paths.length > names.length ? (
          <li className="text-muted-foreground">
            {t('files.more', { count: paths.length - names.length })}
          </li>
        ) : null}
      </ul>
      {dirtyCount > 0 ? (
        <p className="mt-2 rounded border border-signal/40 bg-signal-weak px-2 py-1.5 text-[11px] text-signal">
          {tp('files.delete.unsaved', dirtyCount)}
        </p>
      ) : null}
    </ConfirmDialog>
  )
}

type ReplaceFilesDialogProps = {
  matches: number
  files: number
  paths: readonly string[]
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/** One confirmation before literal Replace all writes to disk. */
export function ReplaceFilesDialog({
  matches,
  files,
  paths,
  busy = false,
  onConfirm,
  onCancel
}: ReplaceFilesDialogProps): React.JSX.Element {
  const t = useT()
  const tp = useTp()
  const names = paths.slice(0, 10)
  return (
    <ConfirmDialog
      label={t('files.replace.label')}
      testId="files-replace-dialog"
      title={tp('files.replace.title', matches)}
      icon={AlertTriangle}
      iconClassName="text-signal"
      onClose={busy ? undefined : onCancel}
      cancel={{ onClick: onCancel, disabled: busy, testId: 'files-replace-cancel' }}
      confirm={{
        label: busy ? t('files.replacing') : t('files.replace.all'),
        onClick: onConfirm,
        disabled: busy,
        testId: 'files-replace-confirm'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {t('files.replace.body', { files })}
      </p>
      <ul className="mt-2 max-h-40 overflow-auto rounded border border-border bg-background p-2 font-mono text-[10px] text-foreground">
        {names.map((path) => (
          <li key={path} className="truncate" title={path}>
            {path}
          </li>
        ))}
        {paths.length > names.length ? (
          <li className="text-muted-foreground">
            {t('files.more', { count: paths.length - names.length })}
          </li>
        ) : null}
      </ul>
      <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
        {t('files.replace.skipped')}
      </p>
    </ConfirmDialog>
  )
}

type MoveFilesDialogProps = {
  paths: readonly string[]
  destination: string
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/** Drag & drop moves confirm once for the whole selection. */
export function MoveFilesDialog({
  paths,
  destination,
  busy = false,
  onConfirm,
  onCancel
}: MoveFilesDialogProps): React.JSX.Element {
  const t = useT()
  const tp = useTp()
  return (
    <ConfirmDialog
      label={t('files.move.label')}
      testId="files-move-dialog"
      title={tp('files.move.title', paths.length)}
      icon={AlertTriangle}
      iconClassName="text-signal"
      onClose={busy ? undefined : onCancel}
      cancel={{ onClick: onCancel, disabled: busy, testId: 'files-move-cancel' }}
      confirm={{
        label: busy ? t('files.moving') : t('files.move.action'),
        onClick: onConfirm,
        disabled: busy,
        testId: 'files-move-confirm'
      }}
    >
      <p className="mt-2 flex items-center gap-1.5 text-[12px] leading-relaxed text-muted-foreground">
        <FolderOpen size={13} />
        <span className="font-mono text-foreground">
          {destination === '' ? t('files.move.root') : destination}
        </span>
      </p>
      <ul className="mt-2 max-h-32 overflow-auto rounded border border-border bg-background p-2 font-mono text-[10px] text-foreground">
        {paths.slice(0, 10).map((path) => (
          <li key={path} className="truncate" title={path}>
            {path}
          </li>
        ))}
        {paths.length > 10 ? (
          <li className="text-muted-foreground">
            {t('files.more', { count: paths.length - 10 })}
          </li>
        ) : null}
      </ul>
    </ConfirmDialog>
  )
}

type AppCloseDialogProps = {
  files: number
  sessions: number
  busy?: boolean
  onSaveAll: () => void
  onDiscard: () => void
  onCancel: () => void
}

/**
 * One prompt for window close / app quit across every session. It has no
 * header close or Escape: the app cannot continue until the user answers.
 */
export function AppCloseDialog({
  files,
  sessions,
  busy = false,
  onSaveAll,
  onDiscard,
  onCancel
}: AppCloseDialogProps): React.JSX.Element {
  const t = useT()
  const tp = useTp()
  return (
    <ConfirmDialog
      label={t('files.appClose.label')}
      testId="files-app-close-dialog"
      title={t('files.appClose.title')}
      icon={AlertTriangle}
      iconClassName="text-signal"
      cancel={{ onClick: onCancel, disabled: busy, testId: 'files-app-close-cancel' }}
      middle={
        <Button
          variant="destructive-soft"
          onClick={onDiscard}
          disabled={busy}
          data-testid="files-app-close-discard"
        >
          {t('files.appClose.closeWithout')}
        </Button>
      }
      confirm={{
        label: busy ? t('files.saving') : t('files.appClose.saveAll'),
        icon: Save,
        onClick: onSaveAll,
        disabled: busy,
        testId: 'files-app-close-save'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {tp('files.appClose.body', sessions, { files })}
      </p>
    </ConfirmDialog>
  )
}
