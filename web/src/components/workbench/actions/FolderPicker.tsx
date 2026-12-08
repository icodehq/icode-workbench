import { useEffect, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { browseDirectories } from '@shared/client/api/repos'
import type { BrowseResult } from '@shared/client/types/onboarding'
import { Alert, Button, Checkbox, Input } from '../../ui'
import { translate as tr, useT } from '../../../i18n'

export interface FolderPickerProps {
  hostId: string
  hostName: string
  /** Folder to open first; empty starts at the host home directory. */
  initialPath?: string
  /** Test seam; defaults to the host browse API. */
  browse?: (options: {
    path?: string
    showHidden?: boolean
    signal?: AbortSignal
  }) => Promise<BrowseResult>
  onSelect: (path: string) => void
  onCancel?: () => void
}

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.message : tr('Unable to open this folder.')
}

/**
 * A host-side directory browser rendered inline inside the add-repository
 * dialog. It only lists directories; selecting a row enters it, and the footer
 * selects the folder currently open.
 */
export function FolderPicker({
  hostId,
  hostName,
  initialPath = '',
  browse,
  onSelect,
  onCancel,
}: FolderPickerProps) {  const t = useT()

  const [pathInput, setPathInput] = useState(initialPath)
  const [listing, setListing] = useState<BrowseResult | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)
  const browseRef = useRef(browse)
  browseRef.current = browse

  async function navigate(target: string | undefined, hidden = showHidden): Promise<void> {
    const request = ++requestRef.current
    setLoading(true)
    setError(null)
    try {
      const call = browseRef.current
        ?? ((options: { path?: string; showHidden?: boolean }) => browseDirectories(hostId, options))
      const result = await call({ path: target, showHidden: hidden })
      if (request !== requestRef.current) return
      setListing(result)
      setPathInput(result.path)
    } catch (cause) {
      if (request !== requestRef.current) return
      setListing(null)
      setError(errorText(cause))
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    void navigate(initialPath.length > 0 ? initialPath : '', false)
    return () => {
      requestRef.current += 1
    }
    // The picker is mounted when browsing starts; host/path changes remount it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId])

  function toggleHidden(next: boolean): void {
    setShowHidden(next)
    void navigate(listing?.path ?? pathInput, next)
  }

  return (
    <div className="space-y-2">
      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          void navigate(pathInput.trim())
        }}
      >
        <Input
          size="small"
          value={pathInput}
          onChange={(event) => setPathInput(event.target.value)}
          placeholder={`Folder path on ${hostName}`}
          aria-label={t('Folder path')}
          spellCheck={false}
          disabled={loading}
        />
        <Button
          size="small"
          type="text"
          htmlType="submit"
          loading={loading}
          disabled={loading || pathInput.trim().length === 0}
        >
          Go
        </Button>
      </form>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            size="small"
            type="text"
            disabled={loading || listing === null || listing.home.length === 0}
            onClick={() => void navigate(listing?.home ?? '')}
          >
            Home
          </Button>
          <Button
            size="small"
            type="text"
            disabled={loading || listing === null || listing.parent.length === 0}
            onClick={() => void navigate(listing?.parent ?? '')}
          >
            Up
          </Button>
        </div>
        <Checkbox
          checked={showHidden}
          onChange={(event) => toggleHidden(event.target.checked)}
          disabled={loading}
        >
          Show hidden
        </Checkbox>
      </div>

      <div
        className="relative max-h-56 min-h-24 overflow-y-auto rounded-md border border-line bg-canvas"
        aria-label={t('Folders')}
        aria-busy={loading || undefined}
      >
        {loading && listing === null ? (
          <div className="space-y-1 p-1.5" aria-hidden="true">
            {[0, 1, 2].map((row) => (
              <div key={row} className="h-9 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" />
            ))}
          </div>
        ) : error !== null ? (
          <div className="p-2">
            <Alert type="error" showIcon message={error} />
          </div>
        ) : listing === null || listing.entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 px-3 py-6 text-center">
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-panel-raised text-muted">
              <FolderIcon className="h-4 w-4" />
            </span>
            <p className="text-[11.5px] text-ink">{t('No folders here.')}</p>
            <p className="text-[10.5px] text-muted">{t('Go up to choose a different folder.')}</p>
          </div>
        ) : (
          <ul role="list">
            {listing.entries.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11.5px] text-ink transition-colors hover:bg-panel-raised focus-visible:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  onClick={() => void navigate(entry.path)}
                >
                  <FolderIcon />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  {entry.hasGit ? (
                    <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] font-medium uppercase tracking-[0.04em] text-muted">
                      Git
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {listing?.truncated === true ? (
        <p className="text-[10.5px] text-muted">{t('Showing the first 1,000 folders.')}</p>
      ) : null}
      <p className="truncate text-[10.5px] text-muted" title={listing?.path ?? pathInput}>
        {listing?.path ?? pathInput}
      </p>

      <div className="flex items-center justify-end gap-2 pt-1">
        {onCancel !== undefined ? (
          <Button type="text" size="small" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button
          size="small"
          disabled={loading || listing === null}
          onClick={() => {
            if (listing !== null) onSelect(listing.path)
          }}
        >
          Use this folder
        </Button>
      </div>
    </div>
  )
}

function FolderIcon({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 text-muted`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </svg>
  )
}
