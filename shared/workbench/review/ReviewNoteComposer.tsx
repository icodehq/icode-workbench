import { useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import type { ReviewScope, ReviewSide } from '@shared/client/types/review'
import { Button, Textarea } from '@shared/ui'
import { useT } from '@shared/i18n'
import { createReviewThread, type ReviewIdentity } from './review-store'

export interface ReviewNoteComposerProps {
  identity: ReviewIdentity
  filePath: string
  oldPath?: string
  scope: ReviewScope
  anchor: { side: ReviewSide; line: number; excerpt: string }
  onClose: () => void
  className?: string
}

export function ReviewNoteComposer({
  identity,
  filePath,
  oldPath,
  scope,
  anchor,
  onClose,
  className = '',
}: ReviewNoteComposerProps) {
  const t = useT()
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save(): Promise<void> {
    const trimmed = body.trim()
    if (trimmed === '' || saving) return
    setSaving(true)
    setError(null)
    try {
      await createReviewThread(identity, {
        filePath,
        ...(oldPath !== undefined ? { oldPath } : {}),
        side: anchor.side,
        line: anchor.line,
        excerpt: anchor.excerpt,
        scope,
        body: trimmed,
      })
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : t('Unable to add the comment.'))
      setSaving(false)
    }
  }

  const location = anchor.side === 'old'
    ? t('{path} · removed line {line}', { path: filePath, line: anchor.line })
    : t('{path}:{line}', { path: filePath, line: anchor.line })

  return (
    <div
      className={`rounded-md border border-line-strong bg-panel p-2 font-sans ${className}`}
      data-review-composer={anchor.line}
    >
      <Textarea
        autoSize={{ minRows: 2, maxRows: 8 }}
        value={body}
        disabled={saving}
        maxLength={2000}
        placeholder={t('What should change on this line?')}
        aria-label={t('Review comment')}
        className="rounded border border-line bg-panel px-2 py-1.5 text-[11.5px]"
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault()
            void save()
          }
          if (event.key === 'Escape') onClose()
        }}
        autoFocus
      />
      {error !== null ? <div className="mt-1 text-[10.5px] text-danger">{error}</div> : null}
      <div className="mt-1.5 flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-faint" title={location}>
          {location} · {t('Cmd/Ctrl+Enter')}
        </span>
        <Button size="xs" variant="ghost" disabled={saving} onClick={onClose}>
          {t('Cancel')}
        </Button>
        <Button
          size="xs"
          variant="primary"
          loading={saving}
          disabled={body.trim() === '' || saving}
          onClick={() => void save()}
        >
          {t('Add comment')}
        </Button>
      </div>
    </div>
  )
}
