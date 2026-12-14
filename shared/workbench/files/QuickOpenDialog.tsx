import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Dialog, Input } from '@shared/ui'
import {
  loadFileIndex,
  rankQuickOpenWithHistory,
} from '@shared/workbench/files/quick-open'
import {
  readQuickOpenHistory,
  recordQuickOpenHistory,
} from '@shared/files/quick-open-history'
import { useT } from '@shared/i18n'

interface QuickOpenDialogProps {
  open: boolean
  hostId: string
  worktreeId: string
  onOpen: (path: string, line: number | null) => void
  onClose: () => void
}

export function QuickOpenDialog({
  open,
  hostId,
  worktreeId,
  onOpen,
  onClose,
}: QuickOpenDialogProps) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [paths, setPaths] = useState<string[]>([])
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setPaths([])
    setTruncated(false)
    setError(null)
    setActive(0)
    setLoading(true)
    let cancelled = false
    void loadFileIndex(hostId, worktreeId)
      .then((result) => {
        if (cancelled) return
        setPaths(result.paths)
        setTruncated(result.truncated)
      })
      .catch(() => {
        if (!cancelled) setError(t('Unable to index this worktree.'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [hostId, open, worktreeId])

  const results = useMemo(
    () => rankQuickOpenWithHistory(paths, query, readQuickOpenHistory(hostId, worktreeId)),
    [hostId, paths, query, worktreeId],
  )

  useEffect(() => {
    setActive(0)
  }, [query])

  function openResult(index: number): void {
    const result = results[index]
    if (result === undefined) return
    recordQuickOpenHistory(hostId, worktreeId, result.path)
    onOpen(result.path, result.line)
    onClose()
  }

  function move(delta: number): void {
    if (results.length === 0) return
    const next = Math.max(0, Math.min(results.length - 1, active + delta))
    setActive(next)
    const element = list.current?.querySelector<HTMLElement>(`[data-quick-index="${String(next)}"]`)
    element?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <Dialog
      open={open}
      title={t('Quick Open')}
      description={t('Type a file path. Add :line to jump to a line.')}
      onClose={onClose}
    >
      <div className="space-y-2">
        <Input
          value={query}
          placeholder={t('Search files')}
          aria-label={t('Search files')}
          autoFocus
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              move(1)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              move(-1)
            } else if (event.key === 'Enter') {
              event.preventDefault()
              openResult(active)
            }
          }}
        />
        {error !== null ? <Alert type="error" showIcon message={error} /> : null}
        <div ref={list} className="max-h-[320px] overflow-y-auto" role="listbox" aria-label={t('Files')}>
          {loading && paths.length === 0 ? (
            <p className="px-2 py-3 text-[11px] text-muted">{t('Indexing files…')}</p>
          ) : results.length === 0 ? (
            <p className="px-2 py-3 text-[11px] text-muted">
              {query.length === 0 ? t('Start typing to find a file.') : t('No matching files.')}
            </p>
          ) : (
            results.map((result, index) => (
              <button
                key={result.path}
                type="button"
                role="option"
                aria-selected={index === active}
                data-quick-index={index}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${index === active ? 'bg-accent/15 text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'}`}
                onMouseEnter={() => setActive(index)}
                onClick={() => openResult(index)}
              >
                <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                  {result.path}
                </span>
                {result.line !== null ? (
                  <span className="shrink-0 text-[10px] tabular-nums text-muted">
                    :{result.line}
                  </span>
                ) : null}
              </button>
            ))
          )}
        </div>
        <p className="text-[10px] text-muted">
          {truncated
            ? t('Index truncated to 5,000 files.')
            : loading
              ? t('Indexing… {count} files', { count: paths.length })
              : t('{count} files indexed', { count: paths.length })}
        </p>
      </div>
    </Dialog>
  )
}
