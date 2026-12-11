import { useEffect, useRef } from 'react'

import type { OfficeLabels } from './types'

interface OfficeFindBarProps {
  open: boolean
  labels: OfficeLabels
  query: string
  current: number
  total: number
  onQueryChange: (query: string) => void
  onPrevious: () => void
  onNext: () => void
  onClose: () => void
}

function IconChevron({ direction }: { direction: 'up' | 'down' }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
      <path
        d={direction === 'up' ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function OfficeFindBar({
  open,
  labels,
  query,
  current,
  total,
  onQueryChange,
  onPrevious,
  onNext,
  onClose,
}: OfficeFindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [open])

  if (!open) return null

  return (
    <div className="office-findbar" role="search">
      <input
        ref={inputRef}
        type="text"
        className="office-findbar-input"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={labels.findPlaceholder}
        aria-label={labels.find}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape') onClose()
          else if (event.key === 'Enter' && event.shiftKey) onPrevious()
          else if (event.key === 'Enter') onNext()
        }}
      />
      {query !== '' ? (
        <span className="office-findbar-count">
          {total > 0 ? labels.matchCount(current, total) : labels.noMatches}
        </span>
      ) : null}
      <button
        type="button"
        className="office-icon-button"
        onClick={onPrevious}
        disabled={total === 0}
        title={labels.previousMatch}
        aria-label={labels.previousMatch}
      >
        <IconChevron direction="up" />
      </button>
      <button
        type="button"
        className="office-icon-button"
        onClick={onNext}
        disabled={total === 0}
        title={labels.nextMatch}
        aria-label={labels.nextMatch}
      >
        <IconChevron direction="down" />
      </button>
      <span className="office-findbar-divider" />
      <button
        type="button"
        className="office-icon-button"
        onClick={onClose}
        title={labels.closeFind}
        aria-label={labels.closeFind}
      >
        ×
      </button>
    </div>
  )
}
