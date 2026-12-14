import { useEffect, useId, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { Alert, Button, Dialog, Field, Input } from '@shared/ui'
import { useT } from '@shared/i18n'

export interface RenameDialogProps {
  open: boolean
  title: string
  label: string
  initialValue: string
  onClose: () => void
  onSubmit: (value: string) => Promise<void>
}

export function RenameDialog({
  open,
  title,
  label,
  initialValue,
  onClose,
  onSubmit,
}: RenameDialogProps) {  const t = useT()

  const formId = useId()
  const [value, setValue] = useState(initialValue)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setValue(initialValue)
    setSaving(false)
    setError(null)
  }, [initialValue, open])

  function close(): void {
    if (saving) return
    onClose()
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    const next = value.trim()
    if (next.length === 0) {
      setError(`${label} cannot be empty.`)
      return
    }
    if (next === initialValue) {
      onClose()
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSubmit(next)
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : `${label} could not be saved.`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={title}
      onClose={close}
      footer={(
        <>
          <Button variant="ghost" onClick={close} disabled={saving}>{t('Cancel')}</Button>
          <Button type="submit" form={formId} loading={saving}>{t('Save')}</Button>
        </>
      )}
    >
      <form id={formId} className="space-y-3" onSubmit={(event) => void submit(event)}>
        <Field label={label} required>
          <Input
            size="small"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoFocus
            disabled={saving}
          />
        </Field>
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
      </form>
    </Dialog>
  )
}
