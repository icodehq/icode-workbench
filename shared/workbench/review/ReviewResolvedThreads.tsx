import { useState } from 'react'
import type { ReviewThread } from '@shared/client/types/review'
import { useT } from '@shared/i18n'
import { ReviewThreadCard } from './ReviewThreadCard'
import type { ReviewIdentity } from './review-store'

export interface ReviewResolvedThreadsProps {
  identity: ReviewIdentity
  threads: readonly ReviewThread[]
  className?: string
}

/** Resolved threads stay reachable at the bottom of a file without cluttering the diff. */
export function ReviewResolvedThreads({ identity, threads, className = '' }: ReviewResolvedThreadsProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  if (threads.length === 0) return null
  return (
    <section
      className={`border-t border-line px-3 py-2 font-sans ${className}`}
      data-review-resolved-threads=""
    >
      <button
        type="button"
        data-review-resolved-toggle=""
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-sm text-[10px] font-medium uppercase tracking-[0.08em] text-muted transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        onClick={() => setOpen((current) => !current)}
      >
        <svg
          className={`h-3 w-3 transition-transform duration-150 ease-out ${open ? '' : '-rotate-90'}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
        {t('Resolved')}
        <span className="font-mono text-[10px] font-normal normal-case tracking-normal text-faint">
          {threads.length}
        </span>
      </button>
      {open ? (
        <div className="mt-1.5 space-y-1.5">
          {threads.map((thread) => (
            <ReviewThreadCard key={thread.id} identity={identity} thread={thread} />
          ))}
        </div>
      ) : null}
    </section>
  )
}
