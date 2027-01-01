import { useEffect, useId, useState, type FormEvent } from 'react'

import { Alert, Button, Dialog, Field, Input } from '@shared/ui'
import { useT } from '../i18n'

export interface GroupNameTarget {
  id: string
  name: string
  hostName?: string
  folder?: string
}

export interface RenameGroupDialogProps {
  target: GroupNameTarget | null
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: (name: string) => void
}

export function RenameGroupDialog({ target, busy, error, onClose, onConfirm }: RenameGroupDialogProps) {
  const t = useT()
  const formId = useId()
  const [name, setName] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)

  useEffect(() => {
    if (target === null) return
    setName(target.name)
    setLocalError(null)
  }, [target])

  const trimmed = name.trim()
  const validation = trimmed === '' ? t('Enter a room name.') : null
  const shownError = localError ?? error

  function submit(event?: FormEvent): void {
    event?.preventDefault()
    if (busy) return
    if (validation !== null) {
      setLocalError(validation)
      return
    }
    onConfirm(trimmed)
  }

  return (
    <Dialog
      open={target !== null}
      title={t('Rename group')}
      description={target?.name}
      onClose={() => { if (!busy) onClose() }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={() => submit()}>{t('Rename')}</Button>
        </>
      )}
    >
      <form id={formId} className="space-y-3" onSubmit={submit}>
        <Field label={t('Room name')} error={shownError ?? undefined}>
          <Input
            value={name}
            maxLength={120}
            autoFocus
            disabled={busy}
            onChange={(event) => {
              setName(event.target.value)
              setLocalError(null)
            }}
          />
        </Field>
      </form>
    </Dialog>
  )
}

export interface DeleteGroupDialogProps {
  target: GroupNameTarget | null
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: () => void
}

export function DeleteGroupDialog({ target, busy, error, onClose, onConfirm }: DeleteGroupDialogProps) {
  const t = useT()
  return (
    <Dialog
      open={target !== null}
      title={t('Delete group?')}
      description={target === null
        ? undefined
        : t('This removes {name} from {host}.', {
            name: target.name,
            host: target.hostName ?? t('the room host'),
          })}
      onClose={() => { if (!busy) onClose() }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button tone="danger" loading={busy} onClick={onConfirm}>
            {error !== null ? t('Retry') : t('Delete group')}
          </Button>
        </>
      )}
    >
      <div className="space-y-3">
        <div className="rounded-md border border-line bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted">
          {target?.folder !== undefined && target.folder !== ''
            ? t('Deleting this room removes its posts and shared workspace folder {folder} on {host}. Member bots keep their own chats, files, and settings.', {
                folder: target.folder,
                host: target.hostName ?? t('the room host'),
              })
            : t('Deleting this room removes its posts and shared workspace folder. Member bots keep their own chats, files, and settings.')}
        </div>
        {error !== null ? (
          <>
            <Alert type="error" showIcon message={error} />
            <p className="text-[11px] text-muted">
              {t('The room and its messages are still intact. Fix the problem and retry.')}
            </p>
          </>
        ) : (
          <p className="text-[11px] text-muted">{t('This cannot be undone.')}</p>
        )}
      </div>
    </Dialog>
  )
}
