import type { ReactNode } from 'react'
import { Button } from '@shared/ui'
import { useT } from '@shared/i18n'
import { useHasReviewDrafts } from './review-draft-store'
import type { ReviewCounts } from './review-state'

export interface ReviewBarProps {
  counts: ReviewCounts
  totalFiles?: number
  viewedFiles?: number
  notice?: string | null
  onFinishReview: () => void
  notesIndex?: ReactNode
}

export function ReviewBar({
  counts,
  totalFiles,
  viewedFiles,
  notice = null,
  onFinishReview,
  notesIndex = null,
}: ReviewBarProps) {
  const t = useT()
  const hasDrafts = useHasReviewDrafts()
  if (counts.openThreads === 0 && counts.resolvedThreads === 0) return null

  let tone: 'pending' | 'working' | 'finished' = 'pending'
  let dotClass = 'bg-warning'
  let title = ''
  let sub = ''

  const viewedSummary = viewedFiles !== undefined && totalFiles !== undefined
    ? t('{viewed} of {total} files viewed', { viewed: viewedFiles, total: totalFiles })
    : null

  if (counts.pendingComments > 0) {
    tone = 'pending'
    dotClass = 'bg-warning'
    const files = totalFiles !== undefined
      ? t('{files} of {total} files', { files: counts.filesWithPending, total: totalFiles })
      : counts.filesWithPending === 1
        ? t('1 file')
        : t('{count} files', { count: counts.filesWithPending })
    title = counts.pendingComments === 1
      ? t('Review in progress · 1 comment')
      : t('Review in progress · {count} comments', { count: counts.pendingComments })
    sub = `${viewedSummary ?? files} · ${t('Nothing sent yet')}`
  } else if (counts.openThreads > 0) {
    tone = 'working'
    dotClass = 'bg-blue'
    title = counts.openThreads === 1
      ? t('Changes requested · 1 open thread')
      : t('Changes requested · {count} open threads', { count: counts.openThreads })
    if (viewedSummary !== null) {
      sub = `${viewedSummary} · ${t('Resolve fixed threads or reply with a follow-up')}`
    } else {
      sub = counts.filesWithOpen === 1
        ? t('1 file · Resolve fixed threads or reply with a follow-up')
        : t('{count} files · Resolve fixed threads or reply with a follow-up', { count: counts.filesWithOpen })
    }
  } else {
    tone = 'finished'
    dotClass = 'bg-success'
    title = t('All comments resolved')
    sub = viewedSummary !== null ? `${viewedSummary} · ${t('Ready to commit')}` : t('Ready to commit')
  }
  if (notice !== null && notice !== '') sub = notice

  const toneClass = tone === 'pending'
    ? 'border-warning/25 bg-warning/5'
    : tone === 'working'
      ? 'border-blue/20 bg-blue/5'
      : 'border-success/20 bg-success/5'

  return (
    <div
      className={`flex min-h-9 shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[11.5px] ${toneClass}`}
      data-review-bar={tone}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
      <span className="shrink-0 font-medium text-ink">{title}</span>
      <span className="min-w-0 flex-1 truncate text-[11px] text-muted">{sub}</span>
      {notesIndex}
      {counts.pendingComments > 0 ? (
        <Button
          size="sm"
          variant="primary"
          disabled={hasDrafts}
          title={hasDrafts ? t('Save or discard your note edit first.') : undefined}
          onClick={onFinishReview}
        >
          {t('Finish review')}
        </Button>
      ) : null}
    </div>
  )
}
