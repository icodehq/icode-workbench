import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { botFileMediaPath, botImagePreviewPath, listBotFiles } from '@shared/client/api/bot-files'
import type { FileEntry, WorkspaceFileSource } from '@shared/client/types/files'
import { Alert, Button } from '@shared/ui'
import { ChevronRight, Copy, ExternalLink } from '@shared/ui/icons'
import { basenameOf } from '@shared/workbench/files/file-paths'
import { FileTypeIcon } from '@shared/workbench/files/FileTypeIcon'
import { sortFileEntries } from '@shared/workbench/files/sort-entries'
import { RefreshIcon } from '@shared/workbench/icons'
import { useT } from '../i18n'
import { describeBotError } from './form'

const PAGE_SIZE = 200
const POLL_INTERVAL_MS = 3000

interface DirState {
  entries: FileEntry[]
  loaded: boolean
  loading: boolean
  loadingMore: boolean
  error: string | null
  truncated: boolean
}

function emptyDirState(loading: boolean): DirState {
  return { entries: [], loaded: false, loading, loadingMore: false, error: null, truncated: false }
}

function sameEntries(left: readonly FileEntry[], right: readonly FileEntry[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === undefined || b === undefined) return false
    if (a.name !== b.name || a.path !== b.path || a.kind !== b.kind || a.size !== b.size ||
      a.modifiedAtMillis !== b.modifiedAtMillis || a.ignored !== b.ignored) {
      return false
    }
  }
  return true
}

function mergeEntries(existing: readonly FileEntry[], page: readonly FileEntry[]): FileEntry[] {
  const seen = new Set(existing.map((entry) => entry.path))
  return [...existing, ...page.filter((entry) => !seen.has(entry.path))]
}

export interface BotFilesPanelProps {
  hostId: string
  botId: string
  botName: string
  workspacePath: string
  /** True while the Files tab is in front; polling pauses otherwise. */
  active: boolean
  activePath: string | null
  localHostId?: string | null
  onOpenFile: (path: string) => void
  onRevealPath?: (absolutePath: string) => void
  /** Override the file API (group room or remote member workspace). */
  source?: WorkspaceFileSource
  /** Override the folder name shown in the panel header. */
  headerLabel?: string
  /** Override the path line under the header. */
  pathLabel?: string
  /** Optional right-hand hint for a file row, e.g. the member who wrote it. */
  fileHint?: (path: string) => string | undefined
  /** Override the footer note. */
  note?: string
  /** Override the empty-workspace copy. */
  emptyTitle?: string
  emptyBody?: string
  /** Extra content rendered below the tree inside the scroll area. */
  sections?: ReactNode
  /** Bump to force a refresh when live room state changes. */
  refreshKey?: number
}

/**
 * The Files tab of the Bot side dock: a lazy tree over the Bot's workspace on
 * its host. It only browses and opens files; reads go through the host file
 * API confined to the Bot's workspace root.
 */
export function BotFilesPanel({
  hostId,
  botId,
  botName,
  workspacePath,
  active,
  activePath,
  localHostId = null,
  onOpenFile,
  onRevealPath,
  source,
  headerLabel,
  pathLabel,
  fileHint,
  note,
  emptyTitle,
  emptyBody,
  sections,
  refreshKey = 0,
}: BotFilesPanelProps) {
  const t = useT()
  const fileSource = useMemo<WorkspaceFileSource>(() => source ?? {
    key: `${hostId}:${botId}`,
    list: (path, options = {}) => listBotFiles(hostId, botId, path, options),
    read: () => Promise.reject(new Error('file reads are handled by the viewer')),
    previewPath: (path, version) => botImagePreviewPath(hostId, botId, path, version),
    mediaPath: (path, version) => botFileMediaPath(hostId, botId, path, version),
  }, [source, hostId, botId])
  const [dirs, setDirs] = useState<Record<string, DirState>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [refreshing, setRefreshing] = useState(false)
  const [copied, setCopied] = useState(false)
  const dirsRef = useRef(dirs)
  dirsRef.current = dirs
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const mountedRef = useRef(true)
  const copiedTimerRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  const loadDir = useCallback(async (
    dirPath: string,
    options: { silent?: boolean; append?: boolean } = {},
  ): Promise<void> => {
    const existing = dirsRef.current[dirPath]
    const append = options.append === true
    if (append && (existing === undefined || existing.loadingMore || !existing.truncated)) return
    const silent = options.silent === true
    setDirs((current) => {
      const prev = current[dirPath]
      const next: DirState = prev === undefined
        ? emptyDirState(!append)
        : {
            ...prev,
            loading: append ? false : !silent && !prev.loaded,
            loadingMore: append,
            error: append ? prev.error : null,
          }
      return { ...current, [dirPath]: next }
    })
    const offset = append ? (existing?.entries.length ?? 0) : 0
    try {
      const listing = await fileSource.list(dirPath, {
        sort: 'name',
        direction: 'asc',
        offset,
        limit: PAGE_SIZE,
      })
      if (!mountedRef.current) return
      const page = sortFileEntries(listing.entries, { order: 'name', direction: 'asc' })
      setDirs((current) => {
        const prev = current[dirPath]
        const entries = append && prev !== undefined ? mergeEntries(prev.entries, page) : page
        if (!append && prev !== undefined && prev.loaded && prev.error === null &&
          prev.truncated === listing.truncated && sameEntries(prev.entries, entries)) {
          return current
        }
        return {
          ...current,
          [dirPath]: {
            entries,
            loaded: true,
            loading: false,
            loadingMore: false,
            error: null,
            truncated: listing.truncated,
          },
        }
      })
    } catch (cause) {
      if (!mountedRef.current) return
      const message = describeBotError(cause, t('Files could not be loaded.'), t)
      setDirs((current) => {
        const prev = current[dirPath] ?? emptyDirState(false)
        return {
          ...current,
          [dirPath]: {
            ...prev,
            loaded: prev.loaded,
            loading: false,
            loadingMore: false,
            error: message,
          },
        }
      })
    }
  }, [fileSource, t])

  const refreshAll = useCallback(async (silent: boolean): Promise<void> => {
    const paths = ['', ...expandedRef.current]
    await Promise.all(paths.map((path) => loadDir(path, { silent })))
  }, [loadDir])

  useEffect(() => {
    if (!active) return
    void refreshAll(true)
  }, [active, refreshAll, refreshKey])

  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      void refreshAll(true)
    }, POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [active, refreshAll])

  function toggleDirectory(path: string): void {
    const isOpen = expanded.has(path)
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    if (!isOpen && dirsRef.current[path]?.loaded !== true) {
      void loadDir(path)
    }
  }

  async function manualRefresh(): Promise<void> {
    if (refreshing) return
    setRefreshing(true)
    try {
      await refreshAll(true)
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }

  async function copyWorkspacePath(): Promise<void> {
    try {
      if (navigator.clipboard === undefined) return
      await navigator.clipboard.writeText(workspacePath)
      setCopied(true)
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopied(false)
      }, 1500)
    } catch {
      // Clipboard permission can be denied; leave the button as-is.
    }
  }

  const canReveal = onRevealPath !== undefined && localHostId !== null && localHostId === hostId
  const rootName = headerLabel ?? (basenameOf(workspacePath) || botName)
  const shownPath = pathLabel ?? workspacePath

  function renderDir(dirPath: string, depth: number): ReactNode {
    const state = dirs[dirPath]
    const indent = 8 + depth * 14
    if (state === undefined || (!state.loaded && state.loading && state.entries.length === 0)) {
      return (
        <div className="px-1.5 py-1.5 text-[11px] text-muted" style={{ paddingLeft: indent }}>
          {t('Loading…')}
        </div>
      )
    }
    if (state.error !== null && state.entries.length === 0) {
      return (
        <div className="flex items-center gap-2 px-1.5 py-1.5 text-[11px] text-muted" style={{ paddingLeft: indent }}>
          <span className="min-w-0 flex-1 truncate" title={state.error}>{state.error}</span>
          <button
            type="button"
            className="shrink-0 text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            onClick={() => void loadDir(dirPath)}
          >
            {t('Retry')}
          </button>
        </div>
      )
    }
    if (state.loaded && state.entries.length === 0) {
      return (
        <div className="px-1.5 py-1 text-[11px] text-faint" style={{ paddingLeft: indent }}>
          {t('Empty folder')}
        </div>
      )
    }
    return (
      <div className="flex flex-col">
        {state.entries.map((entry) => {
          const directory = entry.kind === 'directory'
          const open = directory && expanded.has(entry.path)
          const selected = activePath === entry.path
          const hint = directory ? undefined : fileHint?.(entry.path)
          return (
            <Fragment key={entry.path}>
              <button
                type="button"
                title={hint !== undefined && hint !== '' ? `${entry.path} · Written by ${hint}` : entry.path}
                aria-expanded={directory ? open : undefined}
                aria-current={selected ? 'true' : undefined}
                onClick={() => {
                  if (directory) toggleDirectory(entry.path)
                  else onOpenFile(entry.path)
                }}
                style={{ paddingLeft: indent }}
                className={`flex h-7 w-full shrink-0 items-center gap-1.5 rounded pr-1.5 text-left transition-colors hover:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  selected ? 'bg-panel-raised text-ink' : 'text-ink'
                }`}
              >
                {directory ? (
                  <ChevronRight
                    className={`h-3 w-3 shrink-0 text-faint transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
                    aria-hidden="true"
                  />
                ) : (
                  <span className="h-3 w-3 shrink-0" aria-hidden="true" />
                )}
                <FileTypeIcon path={entry.path} kind={entry.kind} open={open} className="h-3.5 w-3.5 shrink-0" />
                <span className={`min-w-0 flex-1 truncate font-mono text-[11px] ${entry.ignored === true ? 'text-faint' : ''}`}>
                  {entry.name}
                </span>
                {hint !== undefined && hint !== '' ? (
                  <span className="bot-tree-hint max-w-[84px] shrink-0 truncate" aria-label={hint}>{hint}</span>
                ) : null}
              </button>
              {open ? renderDir(entry.path, depth + 1) : null}
            </Fragment>
          )
        })}
        {state.error !== null ? (
          <div className="flex items-center gap-2 px-1.5 py-1 text-[10.5px] text-muted" style={{ paddingLeft: indent + 14 }}>
            <span className="min-w-0 flex-1 truncate" title={state.error}>{state.error}</span>
            <button
              type="button"
              className="shrink-0 text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              onClick={() => void loadDir(dirPath, { silent: true })}
            >
              {t('Retry')}
            </button>
          </div>
        ) : null}
        {state.truncated ? (
          <button
            type="button"
            disabled={state.loadingMore}
            onClick={() => void loadDir(dirPath, { append: true })}
            style={{ paddingLeft: indent + 22 }}
            className="flex h-7 shrink-0 items-center text-[10.5px] text-accent hover:underline disabled:opacity-55 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            {state.loadingMore ? t('Loading…') : t('Load more')}
          </button>
        ) : null}
      </div>
    )
  }

  const root = dirs['']

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-line px-3">
        <FileTypeIcon path={workspacePath} kind="directory" open className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink" title={shownPath}>
          {rootName}
        </span>
        <Button
          variant="ghost"
          size="xs"
          aria-label={t('Copy path')}
          title={copied ? t('Copied') : t('Copy path')}
          onClick={() => void copyWorkspacePath()}
        >
          <span className="text-[10px]">{copied ? t('Copied') : <Copy className="h-3 w-3" aria-hidden="true" />}</span>
        </Button>
        {canReveal ? (
          <Button
            variant="ghost"
            size="xs"
            aria-label={t('Open in file manager')}
            title={t('Open in file manager')}
            onClick={() => onRevealPath?.(workspacePath)}
          >
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="xs"
          aria-label={t('Refresh')}
          title={t('Refresh')}
          loading={refreshing}
          onClick={() => void manualRefresh()}
        >
          <RefreshIcon className="h-3 w-3" />
        </Button>
      </div>
      <div
        className="shrink-0 truncate border-b border-line px-3 py-1.5 font-mono text-[10px] text-faint"
        title={shownPath}
      >
        {shownPath}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {root === undefined || (!root.loaded && root.loading && root.entries.length === 0) ? (
          <div className="px-1.5 py-2 text-[11px] text-muted">{t('Loading…')}</div>
        ) : root.error !== null && root.entries.length === 0 ? (
          <div className="p-2">
            <Alert
              type="error"
              showIcon
              message={root.error}
              action={<Button size="xs" variant="ghost" onClick={() => void loadDir('')}>{t('Retry')}</Button>}
            />
          </div>
        ) : root.loaded && root.entries.length === 0 && sections === undefined ? (
          <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
            <strong className="text-[12px] font-medium text-ink">{emptyTitle ?? t('No files yet')}</strong>
            <p className="text-[11px] leading-relaxed text-muted">
              {emptyBody ?? t('Files {name} writes in its workspace will appear here.', { name: botName })}
            </p>
          </div>
        ) : (
          renderDir('', 0)
        )}
        {sections}
      </div>
      <div className="shrink-0 border-t border-line px-3 py-2 text-[10.5px] leading-relaxed text-muted">
        {note ?? t('Files {name} wrote in its workspace. Click a file to open it in a tab — only files inside this folder can be opened from chat.', { name: botName })}
      </div>
    </div>
  )
}
