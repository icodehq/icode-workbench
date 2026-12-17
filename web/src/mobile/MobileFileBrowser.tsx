import { useEffect, useRef, useState } from 'react'
import { listFiles } from '@shared/client/api/files'
import { Alert, Button } from '../components/ui'
import { FileIcon, FilesIcon, RefreshIcon } from '@shared/workbench/icons'
import { DEFAULT_ENTRY_SORT, sortFileEntries } from '@shared/workbench/files/sort-entries'
import { useT } from '../i18n'
import type { FileEntry } from '@shared/client/types/files'
import type { GitStatusEntry } from '@shared/client/types/git'
import { statusLetter, statusTone, type ChangeTone } from './review-model'

interface MobileFileBrowserProps {
  hostId: string
  worktreeId: string
  rootLabel: string
  filter: string
  path: string
  onPathChange: (path: string) => void
  changes: ReadonlyMap<string, GitStatusEntry>
  changeDirs: ReadonlySet<string>
  onOpenFile: (path: string) => void
}

const TONE_TEXT: Record<ChangeTone, string> = {
  success: 'text-success',
  danger: 'text-danger',
  warning: 'text-warning',
  accent: 'text-accent',
  muted: 'text-muted',
}

/** Drill-down directory listing for the sheet's All files mode. */
export function MobileFileBrowser({
  hostId,
  worktreeId,
  rootLabel,
  filter,
  path,
  onPathChange,
  changes,
  changeDirs,
  onOpenFile,
}: MobileFileBrowserProps) {
  const t = useT()
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [nonce, setNonce] = useState(0)
  const cache = useRef(new Map<string, FileEntry[]>())
  const cacheRepo = useRef(`${hostId}:${worktreeId}`)

  if (cacheRepo.current !== `${hostId}:${worktreeId}`) {
    cacheRepo.current = `${hostId}:${worktreeId}`
    cache.current.clear()
  }

  useEffect(() => {
    const cached = cache.current.get(path)
    if (cached !== undefined) {
      setEntries(cached)
      setLoading(false)
      setError(null)
      setTruncated(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setEntries(null)
    setTruncated(false)
    void listFiles(hostId, worktreeId, path, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return
        const sorted = sortFileEntries(result.entries, DEFAULT_ENTRY_SORT)
        cache.current.set(path, sorted)
        setEntries(sorted)
        setTruncated(result.truncated)
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : t('Unable to read this folder.'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [hostId, nonce, path, t, worktreeId])

  const parts = path === '' ? [] : path.split('/')
  const query = filter.trim().toLowerCase()
  const visible = (entries ?? []).filter((entry) =>
    query === '' || entry.name.toLowerCase().includes(query))

  function refresh(): void {
    cache.current.delete(path)
    setNonce((value) => value + 1)
  }

  return (
    <div className="pb-4">
      <div className="flex items-center gap-1 border-b border-line px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button
            type="button"
            onClick={() => onPathChange('')}
            className="shrink-0 rounded px-1 py-0.5 text-[11px] font-medium text-ink active:bg-panel-raised"
          >
            {rootLabel}
          </button>
          {parts.map((part, index) => (
            <span key={`${String(index)}:${part}`} className="flex shrink-0 items-center gap-1">
              <span className="text-[11px] text-muted">/</span>
              <button
                type="button"
                onClick={() => onPathChange(parts.slice(0, index + 1).join('/'))}
                className="max-w-[140px] truncate rounded px-1 py-0.5 text-[11px] text-muted active:bg-panel-raised active:text-ink"
              >
                {part}
              </button>
            </span>
          ))}
        </div>
        <button
          type="button"
          aria-label={t('Refresh')}
          onClick={refresh}
          disabled={loading}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted active:bg-panel-raised disabled:opacity-40"
        >
          <span className={loading ? 'animate-spin motion-reduce:animate-none' : undefined}>
            <RefreshIcon className="h-4 w-4" />
          </span>
        </button>
      </div>

      {error !== null ? (
        <div className="px-3 py-3">
          <Alert
            type="error"
            showIcon
            message={error}
            action={(
              <Button size="sm" variant="ghost" onClick={refresh}>
                {t('Retry')}
              </Button>
            )}
          />
        </div>
      ) : loading && entries === null ? (
        <div className="space-y-2 px-3 py-3" aria-label={t('Loading…')}>
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <div key={row} className="h-9 animate-pulse rounded-lg bg-panel-raised/60 motion-reduce:animate-none" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <p className="px-6 py-8 text-center text-[11.5px] text-muted">
          {query !== ''
            ? t('No matching files.')
            : t('This folder is empty.')}
        </p>
      ) : (
        <div>
          {visible.map((entry) => {
            const change = changes.get(entry.path)
            const directory = entry.kind === 'directory'
            return (
              <button
                key={`${entry.kind}:${entry.path}`}
                type="button"
                onClick={() => {
                  if (directory) onPathChange(entry.path)
                  else onOpenFile(entry.path)
                }}
                className="flex min-h-12 w-full items-center gap-3 border-t border-line px-4 py-2 text-left active:bg-panel-raised first:border-t-0"
              >
                {directory
                  ? <FilesIcon className="h-4 w-4 shrink-0 text-accent/80" />
                  : <FileIcon className="h-4 w-4 shrink-0 text-muted" />}
                <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink">{entry.name}</span>
                {directory && changeDirs.has(entry.path) ? (
                  <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                ) : null}
                {!directory && change !== undefined ? (
                  <span className={`shrink-0 font-mono text-[10px] ${TONE_TEXT[statusTone(change)]}`}>
                    {statusLetter(change)}
                  </span>
                ) : null}
                {directory ? (
                  <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">›</span>
                ) : null}
              </button>
            )
          })}
        </div>
      )}

      {truncated ? (
        <p className="px-4 py-2 text-center text-[10px] text-muted">
          {t('Showing the first entries in this folder.')}
        </p>
      ) : null}
    </div>
  )
}
