import { useMemo, useState } from 'react'
import type { ReviewThread } from '@shared/client/types/review'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui'
import { useT } from '@shared/i18n'
import { ReviewIcon } from '@shared/workbench/icons'
import { threadState } from './review-state'

export interface ReviewNotesIndexButtonProps {
  threads: readonly ReviewThread[]
  onOpenThread: (thread: ReviewThread) => void
}

const STATUS_ORDER: Record<ReturnType<typeof threadState>, number> = {
  pending: 0,
  sent: 1,
  resolved: 2,
}

function stateLabel(thread: ReviewThread, t: ReturnType<typeof useT>): string {
  const state = threadState(thread)
  if (state === 'pending') return t('Pending')
  if (state === 'sent') return t('Sent')
  return t('Resolved')
}

/**
 * On-demand review-note index for the ReviewBar. The persistent Notes shelf in
 * Changes remains the home; this is the quick jump list when the inspector is
 * hidden or showing another tab.
 */
export function ReviewNotesIndexButton({ threads, onOpenThread }: ReviewNotesIndexButtonProps) {
  const t = useT()
  const [open, setOpen] = useState(false)

  const groups = useMemo(() => {
    const map = new Map<string, ReviewThread[]>()
    for (const thread of threads) {
      const list = map.get(thread.filePath) ?? []
      list.push(thread)
      map.set(thread.filePath, list)
    }
    return [...map.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([filePath, list]) => ({
        filePath,
        threads: [...list].sort((left, right) =>
          STATUS_ORDER[threadState(left)] - STATUS_ORDER[threadState(right)]
          || left.line - right.line
          || left.createdAt - right.createdAt),
      }))
  }, [threads])

  if (threads.length === 0) return null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('Review notes index')}
          title={t('Review notes index')}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-line bg-panel px-2 text-[10px] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <ReviewIcon className="h-3 w-3" />
          {t('Notes')}
          <span className="font-mono text-[9.5px] font-normal text-faint">{threads.length}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="bottom" sideOffset={6} className="w-80 p-0">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[11.5px] font-semibold">
          <span>{t('Review notes')}</span>
          <span className="font-mono text-[9.5px] font-normal text-faint">{threads.length}</span>
        </div>
        <div className="max-h-80 overflow-y-auto py-1">
          {groups.map((group) => (
            <div key={group.filePath} className="px-3 py-1.5">
              <div className="mb-1 truncate font-mono text-[9.5px] text-muted" title={group.filePath}>
                {group.filePath}
              </div>
              <div className="space-y-0.5">
                {group.threads.map((thread) => {
                  const state = threadState(thread)
                  return (
                    <button
                      key={thread.id}
                      type="button"
                      className="flex w-full items-start gap-1.5 rounded px-1 py-1 text-left transition-colors hover:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      onClick={() => {
                        setOpen(false)
                        onOpenThread(thread)
                      }}
                    >
                      <span className="shrink-0 rounded bg-panel-raised px-1 py-0.5 font-mono text-[9px] leading-none text-muted">
                        {thread.side === 'old' ? `-${String(thread.line)}` : `L${String(thread.line)}`}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-medium leading-none ${
                          state === 'pending'
                            ? 'bg-warning/10 text-warning'
                            : state === 'sent'
                              ? 'bg-blue/10 text-blue'
                              : 'bg-success/10 text-success'
                        }`}
                      >
                        {stateLabel(thread, t)}
                      </span>
                      <span className="min-w-0 flex-1 line-clamp-2 text-[10.5px] leading-relaxed text-ink">
                        {thread.comments[thread.comments.length - 1]?.body ?? thread.excerpt}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="border-t border-line px-3 py-1.5 text-[10px] text-faint">
          {t('Click a thread to jump to its diff line.')}
        </div>
      </PopoverContent>
    </Popover>
  )
}
