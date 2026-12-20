import type { ReviewThread } from '@shared/client/types/review'
import { useT } from '@shared/i18n'
import { ReviewThreadCard } from './ReviewThreadCard'
import type { ReviewIdentity } from './review-store'

export interface ReviewOutdatedThreadsProps {
  identity: ReviewIdentity
  threads: readonly ReviewThread[]
}

/** Unanchored threads that stay visible after their lines disappeared. */
export function ReviewOutdatedThreads({ identity, threads }: ReviewOutdatedThreadsProps) {
  const t = useT()
  if (threads.length === 0) return null
  return (
    <section className="mt-2 border-t border-line px-3 py-2 font-sans">
      <div className="mb-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
        {t('Outdated review threads')}
      </div>
      <div className="space-y-1.5">
        {threads.map((thread) => (
          <ReviewThreadCard
            key={thread.id}
            identity={identity}
            thread={thread}
            outdated
          />
        ))}
      </div>
    </section>
  )
}
