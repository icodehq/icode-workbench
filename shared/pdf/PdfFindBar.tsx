// Adapted from Orca (MIT, Lovecast Inc.) PdfFind.tsx: the pdf.js find events
// and match counts are theirs; the field and chrome are iCode's.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { EventBus } from 'pdfjs-dist/web/pdf_viewer.mjs'

import type { PdfLabels } from './types'

interface PdfFindBarProps {
  open: boolean
  eventBus: EventBus | null
  labels: PdfLabels
  onClose: () => void
}

interface FindCountEvent {
  matchesCount?: { current: number; total: number }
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

export function PdfFindBar({ open, eventBus, labels, onClose }: PdfFindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState(0)
  const [total, setTotal] = useState(0)
  const requestQuery = query.trim()

  const dispatchFind = useCallback(
    (type: string, findPrevious = false): void => {
      if (eventBus === null || requestQuery === '') return
      eventBus.dispatch('find', {
        source: null,
        type,
        query: requestQuery,
        highlightAll: true,
        caseSensitive: false,
        entireWord: false,
        findPrevious,
      })
    },
    [eventBus, requestQuery],
  )

  useEffect(() => {
    if (!open) return
    const input = inputRef.current
    input?.focus()
    input?.select()
  }, [open])

  // Subscribe before dispatching: pdf.js can report cached counts synchronously.
  useEffect(() => {
    if (eventBus === null || !open) return
    const handleCount = (evt: FindCountEvent): void => {
      setCurrent(evt.matchesCount?.current ?? 0)
      setTotal(evt.matchesCount?.total ?? 0)
    }
    eventBus.on('updatefindmatchescount', handleCount)
    eventBus.on('updatefindcontrolstate', handleCount)
    return () => {
      eventBus.off('updatefindmatchescount', handleCount)
      eventBus.off('updatefindcontrolstate', handleCount)
    }
  }, [eventBus, open])

  useEffect(() => {
    if (!open) return
    if (requestQuery === '') {
      setCurrent(0)
      setTotal(0)
      eventBus?.dispatch('findbarclose', { source: null })
      return
    }
    dispatchFind('')
  }, [dispatchFind, eventBus, open, requestQuery])

  const findNext = (): void => {
    if (requestQuery !== '') dispatchFind('again', false)
  }
  const findPrevious = (): void => {
    if (requestQuery !== '') dispatchFind('again', true)
  }

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    // The app's global shortcuts must not fire while typing in the find bar.
    event.stopPropagation()
    if (event.key === 'Escape') {
      onClose()
    } else if (event.key === 'Enter' && event.shiftKey) {
      findPrevious()
    } else if (event.key === 'Enter') {
      findNext()
    }
  }

  if (!open) return null

  return (
    <div className="pdf-findbar" role="search" onKeyDown={handleKeyDown}>
      <input
        ref={inputRef}
        type="text"
        className="pdf-findbar-input"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={labels.findPlaceholder}
        aria-label={labels.find}
      />
      {query !== '' ? (
        <span className="pdf-findbar-count">
          {total > 0 ? labels.matchCount(current, total) : labels.noMatches}
        </span>
      ) : null}
      <button
        type="button"
        className="pdf-icon-button"
        onClick={findPrevious}
        disabled={total === 0}
        title={labels.previousMatch}
        aria-label={labels.previousMatch}
      >
        <IconChevron direction="up" />
      </button>
      <button
        type="button"
        className="pdf-icon-button"
        onClick={findNext}
        disabled={total === 0}
        title={labels.nextMatch}
        aria-label={labels.nextMatch}
      >
        <IconChevron direction="down" />
      </button>
      <span className="pdf-findbar-divider" />
      <button
        type="button"
        className="pdf-icon-button"
        onClick={onClose}
        title={labels.closeFind}
        aria-label={labels.closeFind}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
          <path
            d="M4 4l8 8M12 4l-8 8"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  )
}
