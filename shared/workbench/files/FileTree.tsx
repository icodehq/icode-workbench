import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { ApiError } from '@shared/client/api/client'
import {
  copyFiles,
  copyFilePaths,
  createFile,
  getFileIndex,
  listFiles,
  type FileIndexResult,
  listTrash,
  moveFiles,
  removeFiles,
  renameFile,
  restoreTrash,
  trashFiles,
} from '@shared/client/api/files'
import type { FileEntry, FilePair, FileTrashOperation, FileTrashResult } from '@shared/client/types/files'
import type { FilesWatchBatch } from '@shared/workbench/files/files-watch-controller'
import type { FileTreeSync } from '@shared/workbench/files/file-tree-sync'
import type { WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { Alert, Button, Dialog, Input, Menu, type MenuItem } from '@shared/ui'
import { CollapseAllIcon, FilesIcon, MoreIcon, NewFileIcon, NewFolderIcon, RefreshIcon, SearchIcon } from '@shared/workbench/icons'
import {
  buildFileDecorations,
  type FileDecorations,
} from '@shared/workbench/files/file-decorations'
import {
  absolutePathOf,
  ancestorsOf,
  basenameOf,
  isUnder,
  parentPathOf,
} from '@shared/workbench/files/file-paths'
import { checkEntryName, nameSelectionRange } from '@shared/workbench/files/name-validation'
import { updateWorkbenchPreferences, useWorkbenchPreferences } from '../preferences'
import {
  EMPTY_SELECTION,
  collapseSelectedPaths,
  compactDirectoryEntry,
  flattenVisibleRows,
  pruneSelection,
  selectAll,
  selectRow,
  type SelectionState,
  type TreeRow,
} from '@shared/workbench/files/tree-selection'
import { buildFilteredFileTree } from '@shared/workbench/files/file-filter'
import { dragEdgeScrollSpeed } from '@shared/workbench/files/drag-scroll'
import { mapLimit } from '@shared/workbench/files/async-pool'
import { planWatchRefresh } from '@shared/workbench/files/watch-refresh'
import { FileTypeIcon } from '@shared/workbench/files/FileTypeIcon'
import {
  getWorktreeStatusStore,
  useWorktreeStatus,
} from '@shared/workbench/worktree-status-store'
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_FILES,
  MAX_UPLOAD_FILE_BYTES,
  snapshotDrop,
} from '@shared/workbench/files/file-import'
import {
  FileImportController,
  type ImportJobView,
} from '@shared/workbench/files/file-import-controller'
import {
  fileClipboardStore,
  nativeFileClipboard,
  useFileClipboard,
  type NativeClipboardBridge,
  type NativeClipboardImportSnapshot,
} from '@shared/workbench/files/file-clipboard'
import { computeVirtualWindow, scrollTopForRow } from '@shared/workbench/files/virtual-window'
import { useT } from '@shared/i18n'

interface FileTreeProps {
  hostId: string
  repoId: string
  worktreeId: string
  rootLabel?: string
  activePath?: string | null
  onOpenFile: (path: string, options?: { preview?: boolean }) => void
  onPathRenamed?: (identity: WorktreeTabIdentity, from: string, to: string) => void
  onPathsRemoved?: (identity: WorktreeTabIdentity, paths: string[]) => void
  onShowHistory?: (path: string) => void
  onSearch?: (scopePath?: string) => void
  onRootsChange?: (roots: string[]) => void
  onSyncReady?: (sync: FileTreeSync | null) => void
  /** Hides the tree while another inspector tab is showing; state stays alive. */
  visible?: boolean
  rootPath?: string
  /** Host id of the desktop machine; only it can publish files to the OS clipboard. */
  localHostId?: string | null
  onRevealInOs?: (absolutePath: string) => void
  /** Long-lived import controller shared across worktree switches. */
  importController?: FileImportController
  /** Overrides the desktop system clipboard bridge (tests). */
  clipboardBridge?: NativeClipboardBridge | null
  /** Opens a shell terminal rooted at a worktree-relative folder. */
  onOpenTerminal?: (cwd: string) => void
}

type EditState = {
  kind: 'create-file' | 'create-directory' | 'rename'
  parent: string
  path?: string
  value: string
  error: string | null
  warning: string | null
}

type HistoryEntry =
  | { kind: 'move'; pairs: FilePair[] }
  | { kind: 'copy'; pairs: FilePair[] }
  | { kind: 'create'; entries: Array<{ path: string; kind: FileEntry['kind'] }> }
  | {
      kind: 'trash'
      operationId: string
      entries: Array<{ path: string; kind: FileEntry['kind'] }>
    }

type ListingPage = {
  loaded: number
  total?: number
  truncated: boolean
  revision?: string
}

type DisplayRow =
  | { kind: 'entry'; row: TreeRow }
  | { kind: 'edit'; depth: number }
  | { kind: 'more'; directory: string; depth: number; page: ListingPage; loading: boolean }
  | { kind: 'empty'; key: string; depth: number }
  | { kind: 'error'; path: string; depth: number; message: string }

const EMPTY_TREE_ROWS: TreeRow[] = []
const EMPTY_PATH_SET: ReadonlySet<string> = new Set()
const FILTER_QUERY_DEBOUNCE_MS = 60
const FILTER_QUERY_LIMIT = 500

const WATCH_REFRESH_DEBOUNCE_MS = 120

function expandedStorageKey(worktreeId: string): string {
  return `icode.web.files.expanded.${worktreeId}`
}

function readExpanded(worktreeId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(expandedStorageKey(worktreeId))
    if (raw === null) return new Set()
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((value): value is string => typeof value === 'string'))
  } catch {
    return new Set()
  }
}

function writeExpanded(worktreeId: string, expanded: Set<string>): void {
  try {
    window.localStorage.setItem(expandedStorageKey(worktreeId), JSON.stringify([...expanded]))
  } catch {
    // Storage can be unavailable; expansion still works for this session.
  }
}

function scopeStorageKey(worktreeId: string): string {
  return `icode.web.files.scope.${worktreeId}`
}

export function normalizeScopePath(value: string): string {
  const trimmed = value.replace(/^\/+|\/+$/gu, '')
  if (trimmed === '') return ''
  const segments = trimmed.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return ''
  }
  return segments.join('/')
}

export function isWithinScope(path: string, scope: string): boolean {
  return scope === '' || path === scope || path.startsWith(`${scope}/`)
}

function readScope(worktreeId: string): string {
  try {
    const raw = window.localStorage.getItem(scopeStorageKey(worktreeId))
    return raw === null ? '' : normalizeScopePath(raw)
  } catch {
    return ''
  }
}

function writeScope(worktreeId: string, scope: string): void {
  try {
    window.localStorage.setItem(scopeStorageKey(worktreeId), scope)
  } catch {
    // Storage can be unavailable; the scope still works for this session.
  }
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

/** Drop a directory that disappeared (and any nested expansions) from the restored tree. */
export function pruneExpandedPath(current: Set<string>, missing: string): Set<string> {
  const prefix = `${missing}/`
  let changed = false
  const next = new Set<string>()
  for (const path of current) {
    if (path === missing || path.startsWith(prefix)) {
      changed = true
      continue
    }
    next.add(path)
  }
  return changed ? next : current
}

function conflictCode(cause: unknown): string | undefined {
  return cause instanceof ApiError ? cause.code : undefined
}

function uniqueName(name: string, siblingNames: ReadonlySet<string>): string {
  if (!siblingNames.has(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${stem} ${suffix}${extension}`
    if (!siblingNames.has(candidate)) return candidate
  }
  return `${stem} ${Date.now()}${extension}`
}

function duplicateName(name: string, siblingNames: ReadonlySet<string>): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  for (let suffix = 1; suffix < 1000; suffix += 1) {
    const candidate = `${stem} copy${suffix === 1 ? '' : ` ${suffix}`}${extension}`
    if (!siblingNames.has(candidate)) return candidate
  }
  return `${stem} copy ${Date.now()}${extension}`
}

function importBytesLabel(bytes: number): string {
  const gb = bytes / 1024 ** 3
  return `${Number.isInteger(gb) ? String(gb) : gb.toFixed(1)} GB`
}

function importJobErrorText(job: ImportJobView, t: ReturnType<typeof useT>): string | null {
  switch (job.errorCode) {
    case 'too_many_files':
      return t('Too many files. The limit is {count} files.', {
        count: MAX_IMPORT_FILES.toLocaleString(),
      })
    case 'too_many_items':
      return t('Too many items. Try dropping a smaller selection.')
    case 'file_too_large':
      return t('A file is larger than {size}.', { size: importBytesLabel(MAX_UPLOAD_FILE_BYTES) })
    case 'too_large':
      return t('The selection is larger than {size}.', { size: importBytesLabel(MAX_IMPORT_BYTES) })
    default:
      break
  }
  if (job.error === 'Nothing to import.') return t('Nothing to import.')
  if (job.error === 'Could not prepare the import.') return t('Could not prepare the import.')
  return job.error
}

function ImportStatusRow({
  job,
  onCancel,
  onRetry,
  onUndo,
  onDismiss,
}: {
  job: ImportJobView
  onCancel: () => void
  onRetry: () => void
  onUndo: () => void
  onDismiss: () => void
}) {
  const t = useT()
  const percent = Math.round(job.progress * 100)
  const active = job.phase === 'preparing' || job.phase === 'uploading' ||
    job.phase === 'cancelling' || job.phase === 'rolling-back'
  const indeterminate = active && job.phase !== 'uploading'
  let summary: string
  switch (job.phase) {
    case 'preparing':
      summary = t('Preparing import…')
      break
    case 'uploading':
      summary = t('Copying {count} file(s) · {percent}%', {
        count: job.totalFiles,
        percent,
      })
      break
    case 'cancelling':
      summary = t('Cancelling import…')
      break
    case 'rolling-back':
      summary = t('Cleaning up…')
      break
    case 'done':
      summary = job.renamedCount > 0
        ? t('Copied {count} file(s) · {renamed} renamed', {
            count: job.completedFiles,
            renamed: job.renamedCount,
          })
        : t('Copied {count} file(s)', { count: job.completedFiles })
      break
    case 'failed':
      summary = job.completedFiles > 0 && job.failedFiles > 0
        ? t('Imported {done} file(s) · {failed} failed', {
            done: job.completedFiles,
            failed: job.failedFiles,
          })
        : t('Import failed')
      break
    case 'cancelled':
      summary = t('Import cancelled')
      break
    case 'undone':
      summary = t('Import undone')
      break
    default:
      summary = ''
  }
  const error = importJobErrorText(job, t)
  const buttonClass = 'shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] text-ink transition-colors hover:bg-panel-raised disabled:opacity-40'
  return (
    <div className="rounded px-0.5 py-0.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 text-[11px] text-ink">{summary}</span>
            {error !== null && job.phase !== 'uploading' && job.phase !== 'preparing' ? (
              <span className="min-w-0 truncate text-[10px] text-danger" title={error}>
                {error}
              </span>
            ) : null}
          </div>
          {active ? (
            <div
              className="mt-1 h-1 overflow-hidden rounded-full bg-panel-raised"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={indeterminate ? undefined : percent}
            >
              <div
                className={`h-full rounded-full bg-accent motion-reduce:animate-none ${
                  indeterminate
                    ? 'w-1/3 animate-pulse'
                    : 'transition-[width] duration-150 ease-out motion-reduce:transition-none'
                }`}
                style={indeterminate ? undefined : { width: `${String(percent)}%` }}
              />
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {job.canCancel ? (
            <button type="button" className={buttonClass} onClick={onCancel}>{t('Cancel')}</button>
          ) : null}
          {job.canRetry ? (
            <button type="button" className={buttonClass} onClick={onRetry}>{t('Retry')}</button>
          ) : null}
          {job.canUndo ? (
            <button type="button" className={buttonClass} onClick={onUndo}>{t('Undo')}</button>
          ) : null}
          {!active ? (
            <button type="button" className={buttonClass} onClick={onDismiss}>{t('Dismiss')}</button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/**
 * The worktree file tree in the right inspector. It lazily loads directories,
 * keeps selection/keyboard state over the visible rows, and hosts the file
 * manager actions (create, rename, trash, copy/move, undo).
 */
export function FileTree({
  hostId,
  repoId,
  worktreeId,
  rootLabel,
  activePath = null,
  onOpenFile,
  onPathRenamed,
  onPathsRemoved,
  onShowHistory,
  onSearch,
  onRootsChange,
  onSyncReady,
  visible = true,
  rootPath,
  localHostId = null,
  onRevealInOs,
  importController: sharedImportController,
  clipboardBridge,
  onOpenTerminal,
}: FileTreeProps) {
  const t = useT()
  const preferences = useWorkbenchPreferences()
  const clipboard = useFileClipboard()
  const resolvedClipboardBridge = useMemo(
    () => clipboardBridge === undefined ? nativeFileClipboard() : clipboardBridge,
    [clipboardBridge],
  )
  const identity: WorktreeTabIdentity = { hostId, repoId, worktreeId }
  const [children, setChildren] = useState<Record<string, FileEntry[]>>({})
  const [scopeRoot, setScopeRoot] = useState<string>(() => readScope(worktreeId))
  const [expanded, setExpanded] = useState<Set<string>>(() => readExpanded(worktreeId))
  const [loading, setLoading] = useState<Set<string>>(new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashOperations, setTrashOperations] = useState<FileTrashOperation[]>([])
  const [lastTrash, setLastTrash] = useState<FileTrashResult | null>(null)
  const [permanentPrompt, setPermanentPrompt] = useState<{ paths: string[]; message: string } | null>(null)
  const [context, setContext] = useState<{ x: number; y: number; path: string } | null>(null)
  const [toolbarMenu, setToolbarMenu] = useState<{ x: number; y: number; element: HTMLElement } | null>(null)
  const [edit, setEdit] = useState<EditState | null>(null)
  const [history, setHistory] = useState<{ past: HistoryEntry[]; future: HistoryEntry[] }>({
    past: [],
    future: [],
  })
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 400 })
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [osDropTarget, setOsDropTarget] = useState<string | null>(null)
  const [pages, setPages] = useState<Record<string, ListingPage>>({})
  const [loadingMore, setLoadingMore] = useState<Set<string>>(new Set())
  const [filterQuery, setFilterQuery] = useState('')
  const [filterCollapsed, setFilterCollapsed] = useState<Set<string>>(new Set())
  const [fileIndex, setFileIndex] = useState<FileIndexResult | null>(null)
  const [fileIndexKey, setFileIndexKey] = useState<string | null>(null)
  const [legacyIndexKey, setLegacyIndexKey] = useState<string | null>(null)
  const [fileIndexLoading, setFileIndexLoading] = useState(false)
  const [fileIndexError, setFileIndexError] = useState<string | null>(null)
  const [fileIndexRequest, setFileIndexRequest] = useState(0)
  const forceFileIndexRef = useRef(false)
  const treeRef = useRef<HTMLDivElement | null>(null)
  const editInput = useRef<HTMLInputElement | null>(null)
  const typeahead = useRef<{ text: string; at: number } | null>(null)
  const dragging = useRef<string[]>([])
  const osDragRef = useRef(false)
  const dragExpandRef = useRef<{ path: string; timer: number } | null>(null)
  const dragScrollRef = useRef<{ frame: number | null; speed: number }>({ frame: null, speed: 0 })
  const directoryRequestsRef = useRef<Map<string, {
    controller: AbortController
    quiet: boolean
    append: boolean
  }>>(new Map())
  const scrollFrameRef = useRef<number | null>(null)
  const refreshRef = useRef<(() => Promise<void>) | null>(null)
  const applyWatchRef = useRef<(batch: FilesWatchBatch) => void>(() => {})
  const flushWatchRef = useRef<() => Promise<void>>(async () => {})
  const watchBufferRef = useRef<{ paths: Set<string>; rescan: boolean }>({
    paths: new Set(),
    rescan: false,
  })
  const watchTimerRef = useRef<number | null>(null)
  const watchFlushingRef = useRef(false)
  const childrenRef = useRef<Record<string, FileEntry[]>>({})
  childrenRef.current = children
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const preloadedDirectories = useRef<Set<string>>(new Set())
  const compactFoldersRef = useRef(preferences.compactFolders)
  compactFoldersRef.current = preferences.compactFolders
  const compactFoldersWasEnabled = useRef(preferences.compactFolders)
  const generation = useRef(0)
  const scrollBeforeFilter = useRef(0)
  const wasFiltering = useRef(false)
  const fileVisibilityRef = useRef({
    showDotfiles: preferences.showDotfiles,
    showIgnoredFiles: preferences.showIgnoredFiles,
  })
  const statusSnapshot = useWorktreeStatus(
    { hostId, worktreeId },
    { includeStats: false, enabled: preferences.showDecorations },
  )
  const decorations = useMemo<FileDecorations>(
    () => buildFileDecorations(preferences.showDecorations ? statusSnapshot.status : null),
    [preferences.showDecorations, statusSnapshot.status],
  )
  const fallbackImportController = useRef<FileImportController | null>(null)
  if (fallbackImportController.current === null) {
    fallbackImportController.current = new FileImportController()
  }
  const importController = sharedImportController ?? fallbackImportController.current
  const importVersion = useSyncExternalStore(
    importController.subscribe,
    importController.getVersion,
    importController.getVersion,
  )
  const importJobs = useMemo(
    () => importController.jobsFor(hostId, worktreeId),
    [hostId, importController, importVersion, worktreeId],
  )
  const handledImportsRef = useRef<Set<string>>(new Set())

  const filterActive = filterQuery.trim() !== ''
  const filterVisibilityKey = `${preferences.showIgnoredFiles ? '1' : '0'}\u0000${preferences.showDotfiles ? '1' : '0'}`
  const filterRequestKey = filterActive
    ? `${filterQuery.trim()}\u0000${scopeRoot}\u0000${filterVisibilityKey}`
    : ''
  const filterIndexCurrent = filterActive && fileIndex !== null && fileIndexKey === filterRequestKey
    ? fileIndex
    : null
  const filteredTree = useMemo(
    () => filterActive && fileIndex !== null
      ? buildFilteredFileTree(
          fileIndex.paths,
          filterQuery,
          filterCollapsed,
          {
            order: preferences.fileSortOrder,
            direction: preferences.fileSortDirection,
          },
          scopeRoot,
          preferences.compactFolders,
        )
      : null,
    [
      filterActive,
      fileIndex,
      filterCollapsed,
      filterQuery,
      preferences.compactFolders,
      preferences.fileSortDirection,
      preferences.fileSortOrder,
      scopeRoot,
    ],
  )
  const truncatedDirectories = useMemo(
    () => new Set(
      Object.entries(pages)
        .filter(([, page]) => page.truncated)
        .map(([path]) => path),
    ),
    [pages],
  )
  const createParentPath = edit !== null && edit.kind !== 'rename' ? edit.parent : null
  const baseRows = useMemo(
    () => flattenVisibleRows(children, expanded, scopeRoot, {
      compactFolders: preferences.compactFolders,
      truncatedDirectories,
      stopAtPath: createParentPath,
    }),
    [
      children,
      createParentPath,
      expanded,
      preferences.compactFolders,
      scopeRoot,
      truncatedDirectories,
    ],
  )
  const rows = filterActive ? (filteredTree?.rows ?? EMPTY_TREE_ROWS) : baseRows
  const activeExpanded = filterActive
    ? (filteredTree?.expanded ?? EMPTY_PATH_SET)
    : expanded

  useEffect(() => {
    setSelection((current) => pruneSelection(current, rows))
  }, [rows])

  const fileSortRef = useRef({
    order: preferences.fileSortOrder,
    direction: preferences.fileSortDirection,
  })
  useEffect(() => {
    const previous = fileSortRef.current
    if (previous.order === preferences.fileSortOrder &&
      previous.direction === preferences.fileSortDirection) {
      return
    }
    fileSortRef.current = {
      order: preferences.fileSortOrder,
      direction: preferences.fileSortDirection,
    }
    generation.current += 1
    abortDirectoryRequests()
    const paths = new Set([scopeRoot, ...expanded, ...preloadedDirectories.current])
    void mapLimit([...paths], 4, (path) => loadDirectory(path, { quiet: true }))
    // loadDirectory reads the current sort preferences from this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferences.fileSortDirection, preferences.fileSortOrder])

  useEffect(() => {
    generation.current += 1
    abortDirectoryRequests()
    if (watchTimerRef.current !== null) {
      window.clearTimeout(watchTimerRef.current)
      watchTimerRef.current = null
    }
    watchBufferRef.current = { paths: new Set(), rescan: false }
    watchFlushingRef.current = false
    childrenRef.current = {}
    preloadedDirectories.current.clear()
    setChildren({})
    const initialScope = readScope(worktreeId)
    setScopeRoot(initialScope)
    setExpanded(readExpanded(worktreeId))
    setPages({})
    setLoadingMore(new Set())
    setFileIndex(null)
    setFileIndexLoading(false)
    setFileIndexError(null)
    setFileIndexRequest(0)
    setFilterQuery('')
    setFilterCollapsed(new Set())
    wasFiltering.current = false
    setSelection(EMPTY_SELECTION)
    setNotice(null)
    setTrashOpen(false)
    setTrashOperations([])
    setLastTrash(null)
    setHistory({ past: [], future: [] })
    setEdit(null)
    setContext(null)
    setDropTarget(null)
    setOsDropTarget(null)
    osDragRef.current = false
    handledImportsRef.current = new Set()
    void loadDirectory(initialScope)
    // A worktree reset keeps the shared file clipboard; actions not valid for
    // this worktree are rejected when pasted.
    // The component is keyed by worktree; the IDs identify the root.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, worktreeId])

  useEffect(() => {
    if (!visible || filterActive) return
    if (
      preferences.autoReveal &&
      activePath !== null &&
      isWithinScope(activePath, scopeRoot)
    ) {
      void revealPath(activePath, scopeRoot)
    }
    // revealPath reads live refs; only these inputs should trigger a reveal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, filterActive, preferences.autoReveal, scopeRoot, visible])

  useEffect(() => {
    if (!visible) return
    const element = treeRef.current
    if (element === null) return
    const frame = requestAnimationFrame(() => {
      setViewport({ scrollTop: element.scrollTop, height: element.clientHeight })
    })
    return () => cancelAnimationFrame(frame)
  }, [visible])

  useLayoutEffect(() => {
    const element = treeRef.current
    if (filterActive) {
      if (!wasFiltering.current) {
        scrollBeforeFilter.current = element?.scrollTop ?? 0
        wasFiltering.current = true
      }
      if (element !== null) {
        element.scrollTop = 0
        setViewport({ scrollTop: 0, height: element.clientHeight })
      }
      return
    }
    if (!wasFiltering.current) return
    wasFiltering.current = false
    if (element !== null) {
      element.scrollTop = scrollBeforeFilter.current
      setViewport({ scrollTop: element.scrollTop, height: element.clientHeight })
    }
  }, [filterActive])

  useEffect(() => {
    if (!filterActive) return
    if (fileIndex !== null && fileIndexKey === filterRequestKey && fileIndexError === null) return
    if (fileIndex !== null && fileIndex.filtered !== true && legacyIndexKey === filterVisibilityKey) {
      // An older host returned its full index; keep filtering locally without
      // re-downloading it for every keystroke or scope change.
      setFileIndexKey(filterRequestKey)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    let timer: number | null = null
    setFileIndexError(null)
    const run = (): void => {
      timer = null
      if (cancelled) return
      const force = forceFileIndexRef.current
      forceFileIndexRef.current = false
      setFileIndexLoading(true)
      void getFileIndex(hostId, worktreeId, {
        hideIgnored: !preferences.showIgnoredFiles,
        hideDotfiles: !preferences.showDotfiles,
        query: filterQuery.trim(),
        scope: scopeRoot,
        limit: FILTER_QUERY_LIMIT,
        force,
        signal: controller.signal,
      })
        .then((result) => {
          if (cancelled) return
          setFileIndex(result)
          setFileIndexKey(filterRequestKey)
          setLegacyIndexKey(result.filtered === true ? null : filterVisibilityKey)
          setFileIndexError(null)
        })
        .catch((cause) => {
          if (!cancelled && !controller.signal.aborted) {
            setFileIndexError(errorText(cause, t('Could not load files.')))
          }
        })
        .finally(() => {
          if (!cancelled) setFileIndexLoading(false)
        })
    }
    if (fileIndex !== null) {
      setFileIndexLoading(true)
      timer = window.setTimeout(run, FILTER_QUERY_DEBOUNCE_MS)
    } else {
      run()
    }
    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
      controller.abort()
      setFileIndexLoading(false)
    }
    // The request key captures query, scope, and visibility flags.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterActive, filterRequestKey, fileIndexRequest, hostId, worktreeId, t, fileIndex === null])

  useEffect(() => {
    const previous = fileVisibilityRef.current
    if (previous.showDotfiles === preferences.showDotfiles &&
      previous.showIgnoredFiles === preferences.showIgnoredFiles) {
      return
    }
    fileVisibilityRef.current = {
      showDotfiles: preferences.showDotfiles,
      showIgnoredFiles: preferences.showIgnoredFiles,
    }
    generation.current += 1
    abortDirectoryRequests()
    childrenRef.current = {}
    preloadedDirectories.current.clear()
    setChildren({})
    setPages({})
    setErrors({})
    setSelection(EMPTY_SELECTION)
    setFileIndex(null)
    setFileIndexError(null)
    setFilterCollapsed(new Set())
    const paths = new Set([scopeRoot, ...expanded])
    void mapLimit([...paths], 4, (path) => loadDirectory(path, { quiet: path !== scopeRoot }))
    // loadDirectory reads the current preferences from this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferences.showDotfiles, preferences.showIgnoredFiles])

  // Turning compact folders on discovers chains under already-listed
  // directories; turning it off stops refreshing listings kept only for labels.
  useEffect(() => {
    const changed = compactFoldersWasEnabled.current !== preferences.compactFolders
    compactFoldersWasEnabled.current = preferences.compactFolders
    if (!changed) return
    if (!preferences.compactFolders) {
      preloadedDirectories.current.clear()
      return
    }
    const paths = new Set([scopeRoot, ...expanded, ...Object.keys(childrenRef.current)])
    void mapLimit([...paths], 4, (path) => loadDirectory(path, { quiet: path !== scopeRoot }))
    // loadDirectory reads the current compact-folder preference from compactFoldersRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferences.compactFolders])


  useEffect(() => {
    writeExpanded(worktreeId, expanded)
    onRootsChange?.([scopeRoot, ...expanded])
  }, [expanded, onRootsChange, scopeRoot, worktreeId])

  useEffect(() => () => {
    onRootsChange?.([])
  }, [onRootsChange])

  useEffect(() => {
    onSyncReady?.({
      refreshAll: () => { void refreshRef.current?.() },
      applyWatchBatch: (batch) => applyWatchRef.current(batch),
    })
    return () => onSyncReady?.(null)
  }, [hostId, onSyncReady, worktreeId])

  useEffect(() => () => {
    if (watchTimerRef.current !== null) {
      window.clearTimeout(watchTimerRef.current)
      watchTimerRef.current = null
    }
    if (dragExpandRef.current !== null) {
      window.clearTimeout(dragExpandRef.current.timer)
      dragExpandRef.current = null
    }
    if (dragScrollRef.current.frame !== null) {
      cancelAnimationFrame(dragScrollRef.current.frame)
      dragScrollRef.current = { frame: null, speed: 0 }
    }
    abortDirectoryRequests()
    if (scrollFrameRef.current !== null) {
      cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = null
    }
  }, [])

  useEffect(() => {
    const preventFileDrop = (event: globalThis.DragEvent): void => {
      if (event.dataTransfer === null || event.dataTransfer === undefined) return
      if (Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault()
    }
    window.addEventListener('dragover', preventFileDrop)
    window.addEventListener('drop', preventFileDrop)
    return () => {
      window.removeEventListener('dragover', preventFileDrop)
      window.removeEventListener('drop', preventFileDrop)
    }
  }, [])

  useEffect(() => () => {
    if (sharedImportController === undefined) fallbackImportController.current?.dispose()
  }, [sharedImportController])

  useEffect(() => {
    for (const job of importJobs) {
      if (job.phase !== 'done' && job.phase !== 'failed' &&
        job.phase !== 'cancelled' && job.phase !== 'undone') {
        continue
      }
      const key = `${job.id}:${job.phase}:${String(job.completedFiles)}`
      if (handledImportsRef.current.has(key)) continue
      handledImportsRef.current.add(key)
      if (job.phase === 'cancelled' || job.phase === 'undone') {
        void refreshAll({ clearIndex: true })
      } else {
        void finishImportJob(job)
      }
    }
    // finishImportJob reads current tree refs; only job transitions should retrigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importJobs])

  useEffect(() => {
    if (edit === null) return
    const element = editInput.current
    if (element === null || document.activeElement === element) return
    element.focus()
    const isDirectory = edit.kind === 'create-directory' || (
      edit.kind === 'rename' && edit.path !== undefined &&
      children[edit.parent]?.find((entry) => entry.path === edit.path)?.kind === 'directory'
    )
    const [start, end] = nameSelectionRange(edit.value, isDirectory)
    element.setSelectionRange(start, end)
  }, [children, edit])

  function abortDirectoryRequests(): void {
    for (const request of directoryRequestsRef.current.values()) request.controller.abort()
    directoryRequestsRef.current.clear()
  }

  /**
   * Compact labels depend on the next listing inside a single-child folder
   * chain. Quietly list those folders (bounded) so `a/b/c` renders without
   * expanding every level first; fanout lists the visible folder children of a
   * directory once, then only follows unary chains.
   */
  function preloadCompactChains(
    entries: readonly FileEntry[],
    chainDepth: number,
    fanout: boolean,
  ): void {
    if (!compactFoldersRef.current || chainDepth >= 64) return
    const visible = entries.filter((entry) => !entry.path.split('/').includes('.git'))
    const candidates: FileEntry[] = []
    if (visible.length === 1 && visible[0]?.kind === 'directory') {
      candidates.push(visible[0])
    } else if (fanout) {
      for (const entry of visible) {
        if (entry.kind !== 'directory') continue
        candidates.push(entry)
        if (candidates.length >= 24) break
      }
    }
    for (const candidate of candidates) {
      if (directoryRequestsRef.current.has(candidate.path)) continue
      if (childrenRef.current[candidate.path] !== undefined) continue
      preloadedDirectories.current.add(candidate.path)
      void loadDirectory(candidate.path, {
        quiet: true,
        compactChainDepth: chainDepth + 1,
        compactFanout: false,
      })
    }
  }

  async function loadDirectory(
    path: string,
    options: {
      quiet?: boolean
      append?: boolean
      revision?: string
      compactChainDepth?: number
      compactFanout?: boolean
    } = {},
  ): Promise<void> {
    const quiet = options.quiet === true
    const append = options.append === true
    const compactChainDepth = options.compactChainDepth ?? 0
    const compactFanout = options.compactFanout !== false
    const requestGeneration = generation.current
    directoryRequestsRef.current.get(path)?.controller.abort()
    const controller = new AbortController()
    directoryRequestsRef.current.set(path, { controller, quiet, append })
    if (append) {
      setLoadingMore((current) => new Set(current).add(path))
    } else if (!quiet) {
      setLoading((current) => new Set(current).add(path))
    }
    try {
      const offset = append ? (childrenRef.current[path]?.length ?? 0) : 0
      const sortOptions = preferences.fileSortOrder !== 'name' ||
        preferences.fileSortDirection !== 'asc'
        ? {
            sort: preferences.fileSortOrder,
            direction: preferences.fileSortDirection,
          }
        : {}
      const listing = await listFiles(hostId, worktreeId, path, {
        hideIgnored: !preferences.showIgnoredFiles,
        hideDotfiles: !preferences.showDotfiles,
        ...sortOptions,
        ...(offset > 0 ? { offset } : {}),
        ...(append && options.revision !== undefined && options.revision !== ''
          ? { revision: options.revision }
          : {}),
        signal: controller.signal,
      })
      if (controller.signal.aborted || requestGeneration !== generation.current) return
      const incoming = listing.entries
      if (append && listing.stale !== true) {
        const existing = childrenRef.current[path] ?? []
        const seen = new Set(existing.map((entry) => entry.path))
        const merged = [...existing, ...incoming.filter((entry) => !seen.has(entry.path))]
        childrenRef.current = { ...childrenRef.current, [path]: merged }
        setChildren((current) => ({ ...current, [path]: merged }))
        const added = merged.length - existing.length
        const total = listing.total
        const nextTruncated = added > 0
          ? (listing.truncated || (total !== undefined && merged.length < total))
          : false
        setPages((current) => ({
          ...current,
          [path]: {
            loaded: merged.length,
            ...(total !== undefined ? { total: Math.max(total, merged.length) } : {}),
            truncated: nextTruncated,
            ...(listing.revision !== undefined ? { revision: listing.revision } : {}),
          },
        }))
        if (!nextTruncated) {
          preloadCompactChains(merged, compactChainDepth, compactFanout)
        }
      } else {
        const previous = childrenRef.current[path] ?? []
        const incomingPaths = new Set(incoming.map((entry) => entry.path))
        const removedDirectories = previous
          .filter((entry) => entry.kind === 'directory' && !incomingPaths.has(entry.path))
          .map((entry) => entry.path)
        const isRemovedKey = (key: string): boolean =>
          removedDirectories.some((root) => key === root || key.startsWith(`${root}/`))
        const nextChildren = { ...childrenRef.current, [path]: incoming }
        for (const key of Object.keys(nextChildren)) {
          if (key !== path && isRemovedKey(key)) delete nextChildren[key]
        }
        childrenRef.current = nextChildren
        setChildren(nextChildren)
        if (removedDirectories.length > 0) {
          for (const key of [...preloadedDirectories.current]) {
            if (isRemovedKey(key)) preloadedDirectories.current.delete(key)
          }
          setExpanded((current) => {
            const next = new Set<string>()
            let changed = false
            for (const dir of current) {
              if (isRemovedKey(dir)) changed = true
              else next.add(dir)
            }
            return changed ? next : current
          })
          setPages((current) => {
            const next: Record<string, ListingPage> = {}
            let changed = false
            for (const [key, value] of Object.entries(current)) {
              if (key !== path && isRemovedKey(key)) changed = true
              else next[key] = value
            }
            return changed ? next : current
          })
          setErrors((current) => {
            const next: Record<string, string> = {}
            let changed = false
            for (const [key, value] of Object.entries(current)) {
              if (isRemovedKey(key)) changed = true
              else next[key] = value
            }
            return changed ? next : current
          })
          setLoadingMore((current) => {
            let changed = false
            const next = new Set<string>()
            for (const key of current) {
              if (isRemovedKey(key)) changed = true
              else next.add(key)
            }
            return changed ? next : current
          })
        }
        const total = listing.total
        const nextTruncated = listing.truncated || (total !== undefined && incoming.length < total)
        setPages((current) => ({
          ...current,
          [path]: {
            loaded: incoming.length,
            ...(total !== undefined ? { total: Math.max(total, incoming.length) } : {}),
            truncated: nextTruncated,
            ...(listing.revision !== undefined ? { revision: listing.revision } : {}),
          },
        }))
        if (!nextTruncated) {
          preloadCompactChains(incoming, compactChainDepth, compactFanout)
        }
      }
      setErrors((current) => {
        if (current[path] === undefined) return current
        const next = { ...current }
        delete next[path]
        return next
      })
    } catch (cause) {
      if (controller.signal.aborted || requestGeneration !== generation.current) return
      if (append) {
        setNotice(errorText(cause, t('Unable to load more files.')))
        return
      }
      if (path === scopeRoot && scopeRoot !== '' &&
        cause instanceof ApiError && cause.code === 'path_not_found') {
        setNotice(t('This folder no longer exists. Showing the worktree root.'))
        changeScope('')
        return
      }
      // Restored expansion state can outlive a directory moved or deleted in a
      // refactor. Drop the stale branch instead of leaving a permanent error row.
      if (path !== scopeRoot && path !== '' &&
        cause instanceof ApiError && cause.code === 'path_not_found') {
        const prefix = `${path}/`
        for (const key of [...preloadedDirectories.current]) {
          if (key === path || key.startsWith(prefix)) preloadedDirectories.current.delete(key)
        }
        setExpanded((current) => pruneExpandedPath(current, path))
        setChildren((current) => {
          if (!(path in current) && !Object.keys(current).some((key) => key.startsWith(prefix))) {
            return current
          }
          const next = { ...current }
          for (const key of Object.keys(next)) {
            if (key === path || key.startsWith(prefix)) delete next[key]
          }
          return next
        })
        setPages((current) => {
          const next: Record<string, ListingPage> = {}
          let changed = false
          for (const [key, value] of Object.entries(current)) {
            if (key === path || key.startsWith(prefix)) changed = true
            else next[key] = value
          }
          return changed ? next : current
        })
        setErrors((current) => {
          let changed = false
          const next: Record<string, string> = {}
          for (const [key, value] of Object.entries(current)) {
            if (key === path || key.startsWith(prefix)) {
              changed = true
              continue
            }
            next[key] = value
          }
          return changed ? next : current
        })
        return
      }
      setErrors((current) => ({
        ...current,
        [path]: errorText(cause, 'Unable to read this folder.'),
      }))
    } finally {
      const active = directoryRequestsRef.current.get(path)
      const isCurrent = active?.controller === controller
      if (isCurrent) directoryRequestsRef.current.delete(path)
      if (append) {
        setLoadingMore((current) => {
          const next = new Set(current)
          next.delete(path)
          return next
        })
      } else if (!quiet) {
        // A superseding non-quiet request owns the loading indicator; a quiet
        // refresh or aborted load does not, so clear ours in those cases.
        const replacedByLoading = !isCurrent && active !== undefined &&
          !active.quiet && !active.append
        if (!replacedByLoading) {
          setLoading((current) => {
            const next = new Set(current)
            next.delete(path)
            return next
          })
        }
      }
    }
  }

  async function loadMore(path: string): Promise<void> {
    if (loadingMore.has(path) || busy) return
    await loadDirectory(path, {
      quiet: true,
      append: true,
      revision: pages[path]?.revision,
    })
  }

  async function revealPath(target: string, scope = scopeRoot): Promise<void> {
    const parents = ancestorsOf(target).filter((parent) => parent !== scope)
    const requestGeneration = generation.current
    const chain = scope === '' ? ['', ...parents] : [scope, ...parents]
    const missing = chain.filter((dir) => childrenRef.current[dir] === undefined)
    if (missing.length > 0) {
      await mapLimit(missing, 4, (dir) => loadDirectory(dir, { quiet: dir !== scope }))
    }
    if (requestGeneration !== generation.current) return
    setExpanded((current) => {
      const next = new Set(current)
      for (const parent of parents) next.add(parent)
      return next
    })
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const row = document.querySelector(`[data-file-row="${CSS.escape(target)}"]`)
        row?.scrollIntoView({ block: 'nearest' })
      })
    })
  }

  async function finishImportJob(job: ImportJobView): Promise<void> {
    if (!isWithinScope(job.destination, scopeRoot)) {
      await refreshAll({ clearIndex: true })
      return
    }
    const requestGeneration = generation.current
    const chain = job.destination === scopeRoot
      ? [scopeRoot]
      : [scopeRoot, ...ancestorsOf(job.destination).filter((parent) => parent !== scopeRoot), job.destination]
    const missing = chain.filter((dir) =>
      dir !== job.destination && childrenRef.current[dir] === undefined)
    if (missing.length > 0) {
      await mapLimit(missing, 4, (dir) => loadDirectory(dir, { quiet: true }))
    }
    if (requestGeneration !== generation.current) return
    await loadDirectory(job.destination, { quiet: job.destination !== scopeRoot })
    if (requestGeneration !== generation.current) return
    const nextExpanded = new Set(expandedRef.current)
    if (job.destination !== scopeRoot) {
      for (const parent of ancestorsOf(job.destination)) {
        if (parent !== scopeRoot && isWithinScope(parent, scopeRoot)) nextExpanded.add(parent)
      }
      nextExpanded.add(job.destination)
    }
    expandedRef.current = nextExpanded
    setExpanded(nextExpanded)
    setFileIndex(null)
    setFileIndexError(null)
    getWorktreeStatusStore().invalidate({ hostId, worktreeId }, { immediate: true })
    if (requestGeneration !== generation.current) return
    const nextRows = flattenVisibleRows(childrenRef.current, nextExpanded, scopeRoot, {
      compactFolders: compactFoldersRef.current,
    })
    const imported = job.importedTopLevel
    const topRows = nextRows.filter((row) =>
      imported.some((path) => row.entry.path === path || row.entry.path.startsWith(`${path}/`)))
    if (topRows.length === 0) return
    const first = topRows[0]
    if (first === undefined) return
    setSelection({
      selected: new Set(topRows.map((row) => row.entry.path)),
      anchor: first.entry.path,
      focused: first.entry.path,
    })
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const row = treeRef.current?.querySelector(
          `[data-file-row="${CSS.escape(first.entry.path)}"]`,
        )
        row?.scrollIntoView({ block: 'nearest' })
      })
    })
  }

  function revealActiveFile(): void {
    if (activePath === null) return
    if (filterActive) {
      setFilterQuery('')
      setFilterCollapsed(new Set())
    }
    if (!isWithinScope(activePath, scopeRoot)) {
      changeScope('', { revealPath: activePath })
      return
    }
    void revealPath(activePath, scopeRoot)
  }

  function retryFileIndex(): void {
    setFileIndexError(null)
    setFileIndex(null)
    setFileIndexRequest((current) => current + 1)
  }

  function changeScope(next: string, options: { revealPath?: string } = {}): void {
    const normalized = normalizeScopePath(next)
    if (normalized === scopeRoot) return
    generation.current += 1
    abortDirectoryRequests()
    if (watchTimerRef.current !== null) {
      window.clearTimeout(watchTimerRef.current)
      watchTimerRef.current = null
    }
    watchBufferRef.current = { paths: new Set(), rescan: false }
    watchFlushingRef.current = false
    childrenRef.current = {}
    preloadedDirectories.current.clear()
    writeScope(worktreeId, normalized)
    const nextExpanded = new Set<string>(
      [...expanded].filter((directory) =>
        normalized === '' || directory === normalized || directory.startsWith(`${normalized}/`)),
    )
    setScopeRoot(normalized)
    setExpanded(nextExpanded)
    setChildren({})
    setPages({})
    setErrors({})
    setSelection(EMPTY_SELECTION)
    setEdit(null)
    setContext(null)
    setDropTarget(null)
    setFilterQuery('')
    setFilterCollapsed(new Set())
    setFileIndex(null)
    setFileIndexError(null)
    const directories = [...nextExpanded].filter((directory) => directory !== normalized)
    void mapLimit([normalized, ...directories], 4, (directory) =>
      loadDirectory(directory, { quiet: directory !== normalized }))
    if (options.revealPath !== undefined) {
      void revealPath(options.revealPath, normalized)
    }
  }

  async function refreshAll(options: { clearIndex?: boolean } = {}): Promise<void> {
    const paths = new Set([scopeRoot, ...expanded, ...preloadedDirectories.current])
    await mapLimit([...paths], 4, (path) => loadDirectory(path, { quiet: true }))
    if (options.clearIndex === true) {
      setFileIndex(null)
      setFileIndexError(null)
    }
  }
  refreshRef.current = async () => {
    await refreshAll({ clearIndex: true })
  }

  function manualRefresh(): void {
    getWorktreeStatusStore().invalidate({ hostId, worktreeId }, { immediate: true })
    forceFileIndexRef.current = true
    void refreshAll({ clearIndex: true })
  }

  function scheduleWatchFlush(): void {
    if (watchTimerRef.current !== null) window.clearTimeout(watchTimerRef.current)
    watchTimerRef.current = window.setTimeout(() => {
      watchTimerRef.current = null
      void flushWatchRef.current()
    }, WATCH_REFRESH_DEBOUNCE_MS)
  }

  function applyWatchBatch(batch: FilesWatchBatch): void {
    if (batch.rescan) watchBufferRef.current.rescan = true
    for (const path of batch.paths) watchBufferRef.current.paths.add(path)
    getWorktreeStatusStore().invalidate({ hostId, worktreeId })
    scheduleWatchFlush()
  }

  async function flushWatch(): Promise<void> {
    if (watchFlushingRef.current) {
      scheduleWatchFlush()
      return
    }
    const buffer = watchBufferRef.current
    if (!buffer.rescan && buffer.paths.size === 0) return
    watchBufferRef.current = { paths: new Set(), rescan: false }
    watchFlushingRef.current = true
    try {
      if (buffer.rescan) {
        await refreshAll({ clearIndex: true })
        return
      }
      const plan = planWatchRefresh(
        { paths: [...buffer.paths], rescan: false },
        new Set(Object.keys(childrenRef.current)),
        expandedRef.current,
      )
      if (plan.full) {
        await refreshAll({ clearIndex: true })
        return
      }
      const requestGeneration = generation.current
      if (plan.directories.length > 0) {
        await mapLimit(plan.directories, 4, (dir) => loadDirectory(dir, { quiet: true }))
      }
      if (requestGeneration !== generation.current) return
      setFileIndex(null)
      setFileIndexError(null)
    } finally {
      watchFlushingRef.current = false
      if (watchBufferRef.current.rescan || watchBufferRef.current.paths.size > 0) {
        scheduleWatchFlush()
      }
    }
  }

  applyWatchRef.current = applyWatchBatch
  flushWatchRef.current = flushWatch

  function pushHistory(entry: HistoryEntry): void {
    setHistory((current) => ({
      past: [...current.past.slice(-19), entry],
      future: [],
    }))
  }

  function targetDirectory(path: string | null): string {
    if (path === null || path === '') return scopeRoot
    const entry = rows.find((row) => row.entry.path === path)?.entry
    return entry?.kind === 'directory' ? path : parentPathOf(path)
  }

  function siblingsOf(parent: string): string[] {
    return (children[parent] ?? []).map((entry) => entry.name)
  }

  function toggleDirectory(path: string): void {
    if (filterActive) {
      setFilterCollapsed((current) => {
        const next = new Set(current)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      })
      return
    }
    const isOpen = expanded.has(path)
    setExpanded((current) => {
      const next = new Set(current)
      if (isOpen) next.delete(path)
      else next.add(path)
      return next
    })
    if (!isOpen) {
      if (children[path] === undefined) {
        void loadDirectory(path)
      } else if (preloadedDirectories.current.has(path)) {
        // Expansion refreshes a folder that was only listed for its compact label.
        preloadedDirectories.current.delete(path)
        void loadDirectory(path)
      }
    }
  }

  function openEntry(entry: FileEntry, preview = true): void {
    if (entry.kind === 'directory') {
      toggleDirectory(entry.path)
      return
    }
    onOpenFile(entry.path, { preview })
  }

  function rowClick(event: ReactMouseEvent<HTMLDivElement>, row: TreeRow): void {
    const toggle = event.metaKey || event.ctrlKey
    const range = event.shiftKey
    setSelection((current) => selectRow(current, rows, row.entry.path, { toggle, range }))
    if (!toggle && !range) openEntry(row.entry)
  }

  function focusPath(path: string): void {
    const displayIndex = displayRows.findIndex(
      (item) => item.kind === 'entry' && item.row.entry.path === path,
    )
    const index = displayIndex !== -1
      ? displayIndex
      : rows.findIndex((row) => row.entry.path === path)
    if (index === -1) return
    const element = treeRef.current
    if (element !== null) {
      element.scrollTop = scrollTopForRow({
        index,
        rowCount: Math.max(displayRows.length, rows.length),
        scrollTop: element.scrollTop,
        viewportHeight: element.clientHeight,
        rowHeight: preferences.compactTree ? 24 : 28,
      })
      setViewport({ scrollTop: element.scrollTop, height: element.clientHeight })
    }
  }

  function moveFocus(delta: number): void {
    const index = rows.findIndex((row) => row.entry.path === selection.focused)
    const next = index === -1
      ? (delta > 0 ? 0 : rows.length - 1)
      : Math.max(0, Math.min(rows.length - 1, index + delta))
    const row = rows[next]
    if (row === undefined) return
    setSelection((current) => selectRow(current, rows, row.entry.path))
    focusPath(row.entry.path)
  }

  function selectedPaths(): string[] {
    return collapseSelectedPaths([...selection.selected])
  }

  function startCreate(kind: 'create-file' | 'create-directory', parent: string): void {
    if (parent !== scopeRoot && !expanded.has(parent)) {
      setExpanded((current) => new Set(current).add(parent))
      if (children[parent] === undefined) void loadDirectory(parent)
    }
    setContext(null)
    setEdit({ kind, parent, value: '', error: null, warning: null })
  }

  function startRename(path: string): void {
    const entry = rows.find((row) => row.entry.path === path)?.entry
    if (entry === undefined) return
    setContext(null)
    setEdit({
      kind: 'rename',
      parent: parentPathOf(path),
      path,
      value: entry.name,
      error: null,
      warning: null,
    })
  }

  function updateEdit(value: string): void {
    setEdit((current) => {
      if (current === null) return current
      const check = checkEntryName(value, {
        siblings: siblingsOf(current.parent),
        ...(current.kind === 'rename' && current.value !== '' ? { previousName: current.value } : {}),
      })
      return { ...current, value, error: check.error, warning: check.warning }
    })
  }

  async function commitEdit(): Promise<void> {
    if (edit === null || busy) return
    if (edit.error !== null || edit.value.trim().length === 0) return
    setBusy(true)
    setNotice(null)
    try {
      if (edit.kind === 'rename' && edit.path !== undefined) {
        const from = edit.path
        const to = edit.parent === '' ? edit.value : `${edit.parent}/${edit.value}`
        await renameFile(hostId, worktreeId, from, to)
        setExpanded((current) => {
          const next = new Set<string>()
          for (const path of current) {
            if (path === from || path.startsWith(`${from}/`)) {
              next.add(`${to}${path.slice(from.length)}`)
            } else {
              next.add(path)
            }
          }
          return next
        })
        onPathRenamed?.(identity, from, to)
        pushHistory({ kind: 'move', pairs: [{ from, to }] })
      } else {
        const path = edit.parent === '' ? edit.value : `${edit.parent}/${edit.value}`
        await createFile(
          hostId,
          worktreeId,
          path,
          edit.kind === 'create-file' ? 'file' : 'directory',
        )
        pushHistory({
          kind: 'create',
          entries: [{ path, kind: edit.kind === 'create-file' ? 'file' : 'directory' }],
        })
      }
      setEdit(null)
      await refreshAll({ clearIndex: true })
    } catch (cause) {
      setEdit((current) => current === null ? current : {
        ...current,
        error: errorText(cause, 'Unable to save this name.'),
      })
    } finally {
      setBusy(false)
    }
  }

  function cancelEdit(): void {
    setEdit(null)
  }

  async function deletePaths(paths: string[], permanent = false): Promise<void> {
    if (paths.length === 0 || busy) return
    setBusy(true)
    setNotice(null)
    try {
      if (permanent) {
        await removeFiles(hostId, worktreeId, paths)
        onPathsRemoved?.(identity, paths)
      } else {
        const result = await trashFiles(hostId, worktreeId, paths)
        const failed = result.results.filter((entry) => !entry.ok)
        if (failed.length > 0) {
          const trashUnavailable = failed.every((entry) => entry.code === 'trash_unavailable')
          if (trashUnavailable) {
            setPermanentPrompt({
              paths: failed.map((entry) => entry.path ?? '').filter(Boolean),
              message: 'The OS trash is unavailable for these paths. Delete them permanently?',
            })
            return
          }
          setNotice(failed[0]?.detail ?? 'Some paths could not be moved to the trash.')
        }
        const trashed = result.entries.filter((entry) => entry.restorable).map((entry) => entry.path)
        if (result.operationId !== undefined) {
          setLastTrash(result)
          const entries = result.entries
            .filter((entry) => entry.restorable && entry.path !== undefined)
            .map((entry) => ({ path: entry.path as string, kind: entry.kind }))
          if (entries.length > 0) {
            pushHistory({ kind: 'trash', operationId: result.operationId, entries })
          }
        }
        onPathsRemoved?.(identity, trashed)
      }
      setSelection(EMPTY_SELECTION)
      await refreshAll({ clearIndex: true })
      if (trashOpen) await loadTrash()
    } catch (cause) {
      if (conflictCode(cause) === 'trash_unavailable') {
        setPermanentPrompt({
          paths,
          message: 'The OS trash is unavailable for this host. Delete permanently instead?',
        })
        return
      }
      setNotice(errorText(cause, 'Unable to delete these paths.'))
    } finally {
      setBusy(false)
    }
  }

  async function loadTrash(): Promise<void> {
    try {
      const result = await listTrash(hostId, worktreeId)
      setTrashOperations(result.operations)
    } catch (cause) {
      setNotice(errorText(cause, 'Unable to read the trash.'))
    }
  }

  async function restoreOperation(operationId: string): Promise<void> {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      const result = await restoreTrash(hostId, worktreeId, operationId)
      const failed = result.results.filter((entry) => !entry.ok)
      if (failed.length > 0) {
        setNotice(failed[0]?.detail ?? 'Some paths could not be restored.')
      }
      setLastTrash((current) => current?.operationId === operationId ? null : current)
      await refreshAll({ clearIndex: true })
      await loadTrash()
    } catch (cause) {
      setNotice(errorText(cause, 'Unable to restore the trash.'))
    } finally {
      setBusy(false)
    }
  }

  async function transfer(
    mode: 'copy' | 'move',
    paths: string[],
    destination: string,
  ): Promise<void> {
    if (paths.length === 0 || busy) return
    const parent = targetDirectory(destination)
    if (paths.some((path) => parent === path || parent.startsWith(`${path}/`))) {
      setNotice(t('A folder cannot be moved into itself.'))
      return
    }
    const names = new Set((children[parent] ?? []).map((entry) => entry.name))
    const pairs: FilePair[] = []
    for (const path of paths) {
      const name = basenameOf(path)
      const target = mode === 'copy'
        ? uniqueName(name, names)
        : name
      names.add(target)
      pairs.push({
        from: path,
        to: parent === '' ? target : `${parent}/${target}`,
      })
    }
    if (mode === 'move' && pairs.some((pair) => pair.from === pair.to)) {
      setNotice(t('Those paths are already in that folder.'))
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const result = mode === 'move'
        ? await moveFiles(hostId, worktreeId, pairs)
        : await copyFiles(hostId, worktreeId, pairs)
      const failed = result.results.filter((entry) => !entry.ok)
      if (failed.length > 0) {
        setNotice(failed[0]?.detail ?? 'Some paths could not be transferred.')
      }
      const succeededPairs = pairs.filter((_pair, index) => {
        const outcome = result.results[index]
        return outcome === undefined ? true : outcome.ok && outcome.skipped !== true
      })
      if (mode === 'move') {
        for (const pair of succeededPairs) onPathRenamed?.(identity, pair.from, pair.to)
        if (succeededPairs.length > 0) {
          pushHistory({ kind: 'move', pairs: succeededPairs })
        }
      } else if (succeededPairs.length > 0) {
        pushHistory({ kind: 'copy', pairs: succeededPairs })
      }
      await refreshAll({ clearIndex: true })
    } catch (cause) {
      setNotice(errorText(cause, 'Unable to transfer these paths.'))
    } finally {
      setBusy(false)
    }
  }

  async function copySelection(mode: 'copy' | 'cut', pathsOverride?: string[]): Promise<void> {
    const paths = pathsOverride ?? selectedPaths()
    if (paths.length === 0 || busy) return
    setContext(null)
    const bridge = resolvedClipboardBridge
    let nativeSignature: string | null = null
    if (bridge !== null) {
      try {
        if (mode === 'copy' && localHostId !== null && hostId === localHostId) {
          const absolute = await copyFilePaths(hostId, worktreeId, paths, 'absolute')
          const result = await bridge.writeFiles({ paths: absolute.paths })
          nativeSignature = await bridge.readFileListSignature().catch(() => null)
          if (nativeSignature === null && result.signature !== undefined) {
            nativeSignature = result.signature
          }
          if (!result.ok) {
            setNotice(t('Unable to copy files to the system clipboard.'))
          }
        } else {
          nativeSignature = await bridge.readFileListSignature().catch(() => null)
        }
      } catch (cause) {
        nativeSignature = await bridge.readFileListSignature().catch(() => null)
        if (mode === 'copy' && localHostId !== null && hostId === localHostId) {
          setNotice(errorText(cause, t('Unable to copy files to the system clipboard.')))
        }
      }
    }
    fileClipboardStore.set({
      hostId,
      repoId,
      worktreeId,
      paths,
      mode,
      nativeSignature,
    })
  }

  function startClipboardImport(
    snapshot: NativeClipboardImportSnapshot,
    destination: string,
  ): void {
    const bridge = resolvedClipboardBridge
    if (bridge === null) return
    try {
      importController.startClipboard({
        hostId,
        repoId,
        worktreeId,
        destination,
        snapshot,
        readChunk: (sessionId, entryId, offset, length) =>
          bridge.readFileImportChunk(sessionId, entryId, offset, length),
        release: (sessionId) => bridge.releaseFileImport(sessionId),
      })
    } catch (cause) {
      void bridge.releaseFileImport(snapshot.sessionId).catch(() => undefined)
      setNotice(errorText(cause, t('Unable to import these files.')))
    }
  }

  async function paste(): Promise<void> {
    if (busy) return
    const destination = targetDirectory(context?.path ?? selection.focused)
    setContext(null)
    const bridge = resolvedClipboardBridge
    const currentSignature = bridge !== null
      ? await bridge.readFileListSignature().catch(() => null)
      : null
    const internal = fileClipboardStore.get()
    const internalHere = internal !== null &&
      internal.hostId === hostId &&
      internal.repoId === repoId &&
      internal.worktreeId === worktreeId
    if (internalHere && (bridge === null || internal.nativeSignature === currentSignature)) {
      await transfer(internal.mode === 'cut' ? 'move' : 'copy', internal.paths, destination)
      if (internal.mode === 'cut' && fileClipboardStore.get() === internal) {
        fileClipboardStore.clear()
      }
      return
    }
    if (bridge !== null && currentSignature !== null) {
      let result
      try {
        result = await bridge.readFileImportSnapshot()
      } catch (cause) {
        setNotice(errorText(cause, t('Unable to read the system clipboard.')))
        return
      }
      if (!result.ok) {
        setNotice(result.error)
        return
      }
      if (result.snapshot !== null) {
        if (result.snapshot.entries.length === 0) {
          await bridge.releaseFileImport(result.snapshot.sessionId).catch(() => undefined)
          setNotice(result.snapshot.problems[0] ?? t('The clipboard has no files to paste.'))
          return
        }
        startClipboardImport(result.snapshot, destination)
        return
      }
    }
    if (internal !== null && !internalHere) {
      setNotice(t('The clipboard belongs to another worktree.'))
    } else {
      setNotice(t('The clipboard has no files to paste.'))
    }
  }

  async function duplicate(paths: string[]): Promise<void> {
    if (paths.length === 0 || busy) return
    const pairs: FilePair[] = []
    for (const path of paths) {
      const parent = parentPathOf(path)
      const names = new Set((children[parent] ?? []).map((entry) => entry.name))
      const name = duplicateName(basenameOf(path), names)
      pairs.push({ from: path, to: parent === '' ? name : `${parent}/${name}` })
    }
    setBusy(true)
    try {
      const result = await copyFiles(hostId, worktreeId, pairs)
      const failed = result.results.filter((entry) => !entry.ok)
      if (failed.length > 0) {
        setNotice(failed[0]?.detail ?? 'Some paths could not be duplicated.')
      }
      const succeededPairs = pairs.filter((_pair, index) => {
        const outcome = result.results[index]
        return outcome === undefined ? true : outcome.ok && outcome.skipped !== true
      })
      if (succeededPairs.length > 0) {
        pushHistory({ kind: 'copy', pairs: succeededPairs })
      }
      await refreshAll({ clearIndex: true })
    } catch (cause) {
      setNotice(errorText(cause, 'Unable to duplicate these paths.'))
    } finally {
      setBusy(false)
    }
  }

  async function copyPaths(paths: string[], format: 'absolute' | 'relative'): Promise<void> {
    try {
      const result = await copyFilePaths(hostId, worktreeId, paths, format)
      await navigator.clipboard.writeText(result.paths.join('\n'))
      setNotice(result.paths.length === 1 ? 'Copied the path.' : `Copied ${result.paths.length} paths.`)
    } catch (cause) {
      setNotice(errorText(cause, 'Unable to copy these paths.'))
    }
  }

  async function undoHistoryEntry(entry: HistoryEntry): Promise<HistoryEntry> {
    if (entry.kind === 'move') {
      const reversed = entry.pairs.map((pair) => ({ from: pair.to, to: pair.from }))
      const result = await moveFiles(hostId, worktreeId, reversed)
      const failed = result.results.find((outcome) => !outcome.ok)
      if (failed !== undefined) {
        throw new Error(failed.detail ?? t('Unable to undo the last action.'))
      }
      for (const pair of reversed) onPathRenamed?.(identity, pair.from, pair.to)
      return entry
    }
    if (entry.kind === 'copy') {
      const paths = entry.pairs.map((pair) => pair.to)
      const result = await removeFiles(hostId, worktreeId, paths)
      const failed = result.results.find((outcome) => !outcome.ok)
      if (failed !== undefined) {
        throw new Error(failed.detail ?? t('Unable to undo the last action.'))
      }
      onPathsRemoved?.(identity, paths)
      return entry
    }
    if (entry.kind === 'create') {
      const paths = entry.entries.map((created) => created.path)
      const result = await removeFiles(hostId, worktreeId, paths)
      const failed = result.results.find((outcome) => !outcome.ok)
      if (failed !== undefined) {
        throw new Error(failed.detail ?? t('Unable to undo the last action.'))
      }
      onPathsRemoved?.(identity, paths)
      return entry
    }
    const result = await restoreTrash(hostId, worktreeId, entry.operationId)
    const failed = result.results.find((outcome) => !outcome.ok)
    if (failed !== undefined) {
      throw new Error(failed.detail ?? t('Unable to undo the last action.'))
    }
    setLastTrash((current) =>
      current?.operationId === entry.operationId ? null : current)
    return entry
  }

  async function redoHistoryEntry(entry: HistoryEntry): Promise<HistoryEntry> {
    if (entry.kind === 'move') {
      const result = await moveFiles(hostId, worktreeId, entry.pairs)
      const failed = result.results.find((outcome) => !outcome.ok)
      if (failed !== undefined) {
        throw new Error(failed.detail ?? t('Unable to redo the last action.'))
      }
      for (const pair of entry.pairs) onPathRenamed?.(identity, pair.from, pair.to)
      return entry
    }
    if (entry.kind === 'copy') {
      const result = await copyFiles(hostId, worktreeId, entry.pairs)
      const failed = result.results.find((outcome) => !outcome.ok)
      if (failed !== undefined) {
        throw new Error(failed.detail ?? t('Unable to redo the last action.'))
      }
      return entry
    }
    if (entry.kind === 'create') {
      for (const created of entry.entries) {
        await createFile(hostId, worktreeId, created.path, created.kind)
      }
      return entry
    }
    const result = await trashFiles(
      hostId,
      worktreeId,
      entry.entries.map((trashed) => trashed.path),
    )
    const failed = result.results.find((outcome) => !outcome.ok)
    if (failed !== undefined) {
      throw new Error(failed.detail ?? t('Unable to redo the last action.'))
    }
    if (result.operationId !== undefined) {
      setLastTrash(result)
    }
    return {
      ...entry,
      operationId: result.operationId ?? entry.operationId,
    }
  }

  async function applyHistory(direction: 'undo' | 'redo'): Promise<void> {
    if (busy) return
    const entry = direction === 'undo'
      ? history.past[history.past.length - 1]
      : history.future[history.future.length - 1]
    if (entry === undefined) return
    setBusy(true)
    setNotice(null)
    try {
      const replacement = direction === 'undo'
        ? await undoHistoryEntry(entry)
        : await redoHistoryEntry(entry)
      setHistory((current) => {
        if (direction === 'undo') {
          return {
            past: current.past.slice(0, -1),
            future: [...current.future, replacement],
          }
        }
        return {
          past: [...current.past.slice(-19), replacement],
          future: current.future.slice(0, -1),
        }
      })
      await refreshAll({ clearIndex: true })
    } catch (cause) {
      const fallback = direction === 'undo'
        ? t('Unable to undo the last action.')
        : t('Unable to redo the last action.')
      setNotice(
        cause instanceof ApiError
          ? cause.message
          : cause instanceof Error && cause.message !== ''
            ? cause.message
            : fallback,
      )
    } finally {
      setBusy(false)
    }
  }

  function undoLast(): void {
    void applyHistory('undo')
  }

  function redoLast(): void {
    void applyHistory('redo')
  }

  function onTreeKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (edit !== null) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveFocus(1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(-1)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const row = event.key === 'Home' ? rows[0] : rows[rows.length - 1]
      if (row !== undefined) {
        setSelection((current) => selectRow(current, rows, row.entry.path))
        focusPath(row.entry.path)
      }
      return
    }
    if (event.key === 'ArrowRight') {
      const row = rows.find((entry) => entry.entry.path === selection.focused)
      if (row === undefined) return
      event.preventDefault()
      if (row.entry.kind === 'directory') {
        if (!activeExpanded.has(row.entry.path)) toggleDirectory(row.entry.path)
        else moveFocus(1)
      }
      return
    }
    if (event.key === 'ArrowLeft') {
      const row = rows.find((entry) => entry.entry.path === selection.focused)
      if (row === undefined) return
      event.preventDefault()
      if (row.entry.kind === 'directory' && activeExpanded.has(row.entry.path)) {
        toggleDirectory(row.entry.path)
      } else {
        const parent = row.parentPath
        if (parent !== scopeRoot) {
          setSelection((current) => selectRow(current, rows, parent))
          focusPath(parent)
        }
      }
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const row = rows.find((entry) => entry.entry.path === selection.focused)
      if (row === undefined) return
      event.preventDefault()
      openEntry(row.entry)
      return
    }
    if (event.key === 'F2') {
      const path = selection.focused ?? selectedPaths()[0]
      if (path !== undefined) {
        event.preventDefault()
        startRename(path)
      }
      return
    }
    if (event.key === 'Delete') {
      const paths = selectedPaths()
      if (paths.length > 0) {
        event.preventDefault()
        void deletePaths(paths)
      }
      return
    }
    if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
      event.preventDefault()
      const path = selection.focused ?? ''
      const treeRect = treeRef.current?.getBoundingClientRect()
      if (path === '') {
        if (treeRect !== undefined) {
          setContext({ x: treeRect.left + 24, y: treeRect.top + 24, path: '' })
        }
      } else {
        const row = treeRef.current?.querySelector<HTMLElement>(
          `[data-file-row="${CSS.escape(path)}"]`,
        )
        const rect = row?.getBoundingClientRect()
        setContext({
          x: rect?.left ?? (treeRect?.left ?? 0) + 24,
          y: rect?.bottom ?? (treeRect?.top ?? 0) + 24,
          path,
        })
      }
      return
    }
    if (event.key === 'Escape') {
      if (clipboard?.mode === 'cut') fileClipboardStore.clear()
      else setSelection(EMPTY_SELECTION)
      return
    }
    const command = event.metaKey || event.ctrlKey
    if (command && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      setSelection(selectAll(rows))
      return
    }
    if (command && event.key.toLowerCase() === 'c') {
      event.preventDefault()
      void copySelection('copy')
      return
    }
    if (command && event.key.toLowerCase() === 'x') {
      event.preventDefault()
      void copySelection('cut')
      return
    }
    if (command && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      void paste()
      return
    }
    if (command && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) redoLast()
      else undoLast()
      return
    }
    if (command && !event.shiftKey && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      redoLast()
      return
    }
    if (!command && !event.altKey && event.key.length === 1) {
      const now = Date.now()
      const previous = typeahead.current
      const text = previous !== null && now - previous.at < 700 ? previous.text + event.key : event.key
      typeahead.current = { text, at: now }
      const match = rows.find((row) =>
        row.displayName.toLowerCase().startsWith(text.toLowerCase()))
      if (match !== undefined) {
        event.preventDefault()
        setSelection((current) => selectRow(current, rows, match.entry.path))
        focusPath(match.entry.path)
      }
    }
  }

  function cancelDragExpand(): void {
    if (dragExpandRef.current === null) return
    window.clearTimeout(dragExpandRef.current.timer)
    dragExpandRef.current = null
  }

  function stopDragEdgeScroll(): void {
    dragScrollRef.current.speed = 0
    if (dragScrollRef.current.frame !== null) {
      cancelAnimationFrame(dragScrollRef.current.frame)
      dragScrollRef.current.frame = null
    }
  }

  function dragTypes(event: DragEvent<HTMLDivElement>): string[] {
    const types = event.dataTransfer?.types
    return types === undefined || types === null ? [] : Array.from(types)
  }

  function isInternalFileDrag(event: DragEvent<HTMLDivElement>): boolean {
    return dragTypes(event).includes('application/x-icode-files')
  }

  function isOsFileDrag(event: DragEvent<HTMLDivElement>): boolean {
    const types = dragTypes(event)
    return types.includes('Files') && !types.includes('application/x-icode-files')
  }

  function osDestinationFor(path: string): string {
    if (path === '') return scopeRoot
    const entry = rows.find((row) => row.entry.path === path)?.entry
    if (entry === undefined) return scopeRoot
    if (entry.kind === 'directory') return path
    return parentPathOf(path)
  }

  function resetOsDrag(): void {
    osDragRef.current = false
    setOsDropTarget(null)
  }

  function scheduleDragExpand(path: string): void {
    if (path === '' || activeExpanded.has(path)) {
      cancelDragExpand()
      return
    }
    if (dragExpandRef.current?.path === path) return
    cancelDragExpand()
    const timer = window.setTimeout(() => {
      dragExpandRef.current = null
      if (dragging.current.length > 0 || osDragRef.current) toggleDirectory(path)
    }, 500)
    dragExpandRef.current = { path, timer }
  }

  function updateDragEdgeScroll(clientY: number): void {
    const element = treeRef.current
    if (element === null || (dragging.current.length === 0 && !osDragRef.current)) {
      stopDragEdgeScroll()
      return
    }
    const rect = element.getBoundingClientRect()
    const speed = dragEdgeScrollSpeed(clientY, rect.top, rect.bottom)
    dragScrollRef.current.speed = speed
    if (speed === 0) {
      if (dragScrollRef.current.frame !== null) {
        cancelAnimationFrame(dragScrollRef.current.frame)
        dragScrollRef.current.frame = null
      }
      return
    }
    if (dragScrollRef.current.frame !== null) return
    const step = (): void => {
      const current = treeRef.current
      const currentSpeed = dragScrollRef.current.speed
      if (current === null || currentSpeed === 0 ||
        (dragging.current.length === 0 && !osDragRef.current)) {
        dragScrollRef.current.frame = null
        return
      }
      const before = current.scrollTop
      const maxTop = Math.max(0, current.scrollHeight - current.clientHeight)
      current.scrollTop = Math.max(0, Math.min(maxTop, before + currentSpeed))
      if (current.scrollTop !== before) {
        setViewport({ scrollTop: current.scrollTop, height: current.clientHeight })
      }
      dragScrollRef.current.frame = requestAnimationFrame(step)
    }
    dragScrollRef.current.frame = requestAnimationFrame(step)
  }

  function createDragGhost(count: number): HTMLDivElement {
    const ghost = document.createElement('div')
    ghost.textContent = t('{count} selected', { count })
    ghost.style.cssText = [
      'position:fixed',
      'top:-1000px',
      'left:-1000px',
      'z-index:100',
      'padding:4px 8px',
      'border-radius:6px',
      'border:1px solid var(--color-line)',
      'background:var(--color-panel)',
      'color:var(--color-ink)',
      'font-size:11px',
      'box-shadow:var(--shadow-panel)',
    ].join(';')
    document.body.appendChild(ghost)
    return ghost
  }

  function onDragStart(event: DragEvent<HTMLDivElement>, row: TreeRow): void {
    const paths = selection.selected.has(row.entry.path) ? selectedPaths() : [row.entry.path]
    dragging.current = paths
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData('application/x-icode-files', JSON.stringify({
      hostId, worktreeId, paths,
    }))
    event.dataTransfer.setData('text/plain', paths.join('\n'))
    if (paths.length > 1 && typeof event.dataTransfer.setDragImage === 'function') {
      const ghost = createDragGhost(paths.length)
      event.dataTransfer.setDragImage(ghost, 12, 12)
      window.setTimeout(() => ghost.remove(), 0)
    }
  }

  function onDragOver(event: DragEvent<HTMLDivElement>, path: string): void {
    if (isOsFileDrag(event)) {
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'copy'
      osDragRef.current = true
      const destination = osDestinationFor(path)
      setOsDropTarget(destination)
      updateDragEdgeScroll(event.clientY)
      const entry = path === ''
        ? undefined
        : rows.find((row) => row.entry.path === path)?.entry
      scheduleDragExpand(entry?.kind === 'directory' ? path : '')
      return
    }
    if (!isInternalFileDrag(event)) return
    if (dragging.current.some((dragged) => isUnder(path, dragged))) {
      cancelDragExpand()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    setDropTarget(path)
    updateDragEdgeScroll(event.clientY)
    scheduleDragExpand(path)
  }

  async function onDrop(event: DragEvent<HTMLDivElement>, destination: string): Promise<void> {
    if (isOsFileDrag(event)) {
      event.preventDefault()
      event.stopPropagation()
      const target = osDestinationFor(destination)
      setDropTarget(null)
      resetOsDrag()
      cancelDragExpand()
      stopDragEdgeScroll()
      const snapshot = snapshotDrop(event.dataTransfer)
      importController.startDrop({
        hostId,
        repoId,
        worktreeId,
        destination: target,
        snapshot,
      })
      return
    }
    event.preventDefault()
    event.stopPropagation()
    setDropTarget(null)
    resetOsDrag()
    cancelDragExpand()
    stopDragEdgeScroll()
    if (dragging.current.length === 0) return
    const copy = event.ctrlKey || event.altKey
    await transfer(copy ? 'copy' : 'move', dragging.current, destination)
    dragging.current = []
  }

  function contextItems(): MenuItem[] {
    if (context === null) return []
    const target = context.path
    const entry = rows.find((row) => row.entry.path === target)?.entry
    const parent = targetDirectory(target)
    const paths = target !== '' && selection.selected.has(target) ? selectedPaths() : target === '' ? [] : [target]
    const items: MenuItem[] = []
    if (entry?.kind === 'file') {
      items.push({ key: 'open', label: t('Open'), onSelect: () => onOpenFile(entry.path, { preview: false }) })
      if (onShowHistory !== undefined) {
        items.push({ key: 'history', label: t('Show history'), onSelect: () => onShowHistory(entry.path) })
      }
    }
    if (entry?.kind !== 'file') {
      items.push(
        { key: 'new-file', label: t('New file'), onSelect: () => startCreate('create-file', parent) },
        { key: 'new-folder', label: t('New folder'), onSelect: () => startCreate('create-directory', parent) },
      )
      if (onOpenTerminal !== undefined) {
        const cwd = target === '' ? scopeRoot : target
        items.push({
          key: 'open-terminal',
          label: t('Open in terminal'),
          onSelect: () => {
            setContext(null)
            onOpenTerminal(cwd)
          },
        })
      }
    }
    if (entry?.kind === 'directory' && onShowHistory !== undefined) {
      items.push({ key: 'history', label: t('Show history'), onSelect: () => onShowHistory(entry.path) })
    }
    if (entry?.kind === 'directory' && onSearch !== undefined) {
      items.push({
        key: 'find-in-folder',
        label: t('Find in folder'),
        onSelect: () => onSearch(entry.path),
      })
    }
    if (entry?.kind === 'directory' && entry.path !== scopeRoot) {
      items.push({
        key: 'browse-folder',
        label: t('Browse this folder'),
        onSelect: () => changeScope(entry.path),
      })
    }
    if (target !== '' && rootPath !== undefined && onRevealInOs !== undefined) {
      items.push({
        key: 'reveal-in-os',
        label: t('Reveal in OS'),
        onSelect: () => onRevealInOs(absolutePathOf(rootPath, target)),
      })
    }
    if (paths.length > 0) {
      items.push(
        { key: 'cut', label: t('Cut'), disabled: busy, onSelect: () => { void copySelection('cut', paths) } },
        { key: 'copy', label: t('Copy'), disabled: busy, onSelect: () => { void copySelection('copy', paths) } },
        { key: 'duplicate', label: t('Duplicate'), onSelect: () => void duplicate(paths) },
        { key: 'rename', label: t('Rename'), onSelect: () => startRename(target) },
        { key: 'delete', label: preferences.deleteToTrash ? t('Move to trash') : t('Delete permanently'), danger: true, separatorBefore: true, onSelect: () => void deletePaths(paths, !preferences.deleteToTrash) },
        { key: 'copy-path', label: t('Copy path'), separatorBefore: true, onSelect: () => void copyPaths(paths, 'absolute') },
        { key: 'copy-relative', label: t('Copy relative path'), onSelect: () => void copyPaths(paths, 'relative') },
      )
    }
    if (entry?.kind !== 'file') {
      items.push({
        key: 'paste', label: t('Paste'),
        disabled: busy,
        separatorBefore: true,
        onSelect: () => void paste(),
      })
    }
    items.push({ key: 'refresh', label: t('Refresh'), separatorBefore: true, onSelect: manualRefresh })
    return items
  }

  function toggleTrash(): void {
    const next = !trashOpen
    setTrashOpen(next)
    if (next) void loadTrash()
  }

  function collapseAll(): void {
    setExpanded(new Set())
    if (filterActive && filteredTree !== null) {
      setFilterCollapsed(new Set(filteredTree.directories))
    }
  }

  const canCollapseAll = filterActive
    ? (filteredTree?.directories.size ?? 0) > 0
    : expanded.size > 0

  function toolbarItems(): MenuItem[] {
    return [
      {
        key: 'dotfiles',
        label: t('Show dotfiles'),
        checked: preferences.showDotfiles,
        onSelect: () => updateWorkbenchPreferences({
          showDotfiles: !preferences.showDotfiles,
        }),
      },
      {
        key: 'ignored',
        label: t('Show Git Ignored Files'),
        checked: preferences.showIgnoredFiles,
        onSelect: () => updateWorkbenchPreferences({
          showIgnoredFiles: !preferences.showIgnoredFiles,
        }),
      },
      {
        key: 'sort-name',
        label: t('Sort by name'),
        checked: preferences.fileSortOrder === 'name',
        separatorBefore: true,
        onSelect: () => updateWorkbenchPreferences({ fileSortOrder: 'name' }),
      },
      {
        key: 'sort-type',
        label: t('Sort by type'),
        checked: preferences.fileSortOrder === 'type',
        onSelect: () => updateWorkbenchPreferences({ fileSortOrder: 'type' }),
      },
      {
        key: 'sort-modified',
        label: t('Sort by modified'),
        checked: preferences.fileSortOrder === 'modified',
        onSelect: () => updateWorkbenchPreferences({ fileSortOrder: 'modified' }),
      },
      {
        key: 'sort-reverse',
        label: t('Reverse order'),
        checked: preferences.fileSortDirection === 'desc',
        onSelect: () => updateWorkbenchPreferences({
          fileSortDirection: preferences.fileSortDirection === 'desc' ? 'asc' : 'desc',
        }),
      },
      {
        key: 'reveal',
        label: t('Reveal active file'),
        disabled: activePath === null,
        separatorBefore: true,
        onSelect: revealActiveFile,
      },
      {
        key: 'undo',
        label: t('Undo'),
        disabled: history.past.length === 0 || busy,
        separatorBefore: true,
        onSelect: undoLast,
      },
      {
        key: 'redo',
        label: t('Redo'),
        disabled: history.future.length === 0 || busy,
        onSelect: redoLast,
      },
      {
        key: 'trash',
        label: trashOpen ? t('Hide trash') : t('Show trash'),
        separatorBefore: true,
        onSelect: toggleTrash,
      },
    ]
  }

  const displayRows = useMemo<DisplayRow[]>(() => {
    const out: DisplayRow[] = []
    if (filterActive) {
      for (const row of rows) {
        if (edit?.kind === 'rename' && edit.path === row.entry.path) {
          out.push({ kind: 'edit', depth: row.depth })
        } else {
          out.push({ kind: 'entry', row })
        }
      }
      if (edit !== null && edit.kind !== 'rename') {
        let insertIndex = 0
        let depth = 0
        if (edit.parent !== scopeRoot && edit.parent !== '') {
          const parentIndex = rows.findIndex((row) => row.entry.path === edit.parent)
          if (parentIndex !== -1) {
            insertIndex = parentIndex + 1
            depth = (rows[parentIndex]?.depth ?? -1) + 1
          } else {
            insertIndex = out.length
          }
        }
        out.splice(insertIndex, 0, { kind: 'edit', depth })
      }
      return out
    }
    const stopAtPath = createParentPath
    const walk = (directory: string, depth: number): void => {
      if (edit !== null && edit.kind !== 'rename' && edit.parent === directory) {
        out.push({ kind: 'edit', depth })
      }
      for (const rawEntry of children[directory] ?? []) {
        if (rawEntry.path.split('/').includes('.git')) continue
        const compacted = compactDirectoryEntry(children, rawEntry, {
          compact: preferences.compactFolders,
          truncatedDirectories,
          stopAtPath,
        })
        const entry = compacted.entry
        if (edit?.kind === 'rename' && edit.path === entry.path) {
          out.push({ kind: 'edit', depth })
        } else {
          out.push({
            kind: 'entry',
            row: {
              entry,
              depth,
              parentPath: directory,
              displayName: compacted.displayName,
            },
          })
        }
        if (entry.kind === 'directory' && expanded.has(entry.path)) {
          walk(entry.path, depth + 1)
        }
      }
      const directoryError = errors[directory]
      if (directory !== scopeRoot && directoryError !== undefined) {
        out.push({
          kind: 'error',
          path: directory,
          depth,
          message: directoryError,
        })
        return
      }
      if (directory === scopeRoot && directoryError !== undefined) return
      const entries = children[directory]
      const editingHere = edit !== null && edit.parent === directory
      if (entries !== undefined && entries.length === 0 && !editingHere) {
        out.push({
          kind: 'empty',
          key: `empty:${directory}`,
          depth,
        })
        return
      }
      const page = pages[directory]
      if (page?.truncated) {
        out.push({
          kind: 'more',
          directory,
          depth,
          page,
          loading: loadingMore.has(directory),
        })
      }
    }
    walk(scopeRoot, 0)
    return out
  }, [
    children,
    createParentPath,
    edit,
    errors,
    expanded,
    filterActive,
    loadingMore,
    pages,
    preferences.compactFolders,
    rows,
    scopeRoot,
    truncatedDirectories,
  ])
  const rowHeight = preferences.compactTree ? 24 : 28
  const virtual = useMemo(() => computeVirtualWindow({
    rowCount: displayRows.length,
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.height,
    rowHeight,
  }), [displayRows.length, rowHeight, viewport.height, viewport.scrollTop])
  const visibleRows = useMemo(
    () => displayRows.slice(virtual.start, virtual.end),
    [displayRows, virtual.end, virtual.start],
  )
  const dirtyCount = lastTrash?.entries.filter((entry) => entry.restorable).length ?? 0

  function renderEditRow(depth: number) {
    if (edit === null) return null
    return (
      <div
        className={`relative flex ${preferences.compactTree ? 'h-6' : 'h-7'} items-center gap-1 rounded bg-accent/10 px-1.5 text-[11.5px]`}
        style={{ paddingLeft: `${String(depth * 12 + 4)}px` }}
      >
        <span className="w-3 shrink-0 text-[9px] text-muted">
          {edit.kind === 'create-directory' ? '▸' : ''}
        </span>
        <Input
          ref={editInput}
          size="small"
          value={edit.value}
          aria-label={edit.kind === 'rename' ? t('Rename') : t('New name')}
          aria-invalid={edit.error !== null}
          className="h-6 min-w-0 flex-1 rounded border-accent/60 bg-canvas px-1 py-0.5 font-mono text-[11px]"
          onChange={(event) => updateEdit(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Enter') {
              event.preventDefault()
              void commitEdit()
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              cancelEdit()
            }
          }}
          onBlur={() => {
            if (edit.value.trim().length === 0 || edit.error !== null) cancelEdit()
            else void commitEdit()
          }}
        />
        {(edit.error ?? edit.warning) !== null ? (
          <span className={`absolute left-2 top-full z-10 whitespace-nowrap text-[9px] ${edit.error !== null ? 'text-danger' : 'text-warning'}`}>
            {edit.error ?? edit.warning}
          </span>
        ) : null}
      </div>
    )
  }

  return (
    <section aria-label={t('File tree')} className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-2">
        <FilesIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
        <nav
          aria-label={t('Folder scope')}
          className="flex min-w-0 flex-1 items-center gap-0.5 text-[11px] text-muted"
          title={rootPath !== undefined ? absolutePathOf(rootPath, scopeRoot) : rootLabel ?? t('Worktree root')}
        >
          {scopeRoot === '' ? (
            <span className="min-w-0 truncate">{rootLabel ?? t('Worktree root')}</span>
          ) : (
            <>
              <button
                type="button"
                onClick={() => changeScope('')}
                className="max-w-[88px] shrink-0 truncate rounded-md px-0.5 py-0.5 transition-colors duration-150 hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                {rootLabel ?? t('Worktree root')}
              </button>
              {scopeRoot.split('/').map((segment, index, segments) => {
                const prefix = segments.slice(0, index + 1).join('/')
                const last = index === segments.length - 1
                return (
                  <Fragment key={prefix}>
                    <span aria-hidden="true" className="shrink-0 text-muted/60">/</span>
                    {last ? (
                      <span className="min-w-0 truncate text-ink">{segment}</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => changeScope(prefix)}
                        className="max-w-[80px] shrink-0 truncate rounded-md px-0.5 py-0.5 transition-colors duration-150 hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        {segment}
                      </button>
                    )}
                  </Fragment>
                )
              })}
            </>
          )}
        </nav>
        {trashOpen ? null : (
          <>
            <button
              type="button"
              aria-label={t('New file')}
              title={t('New file')}
              onClick={() => startCreate('create-file', selection.selected.size > 0 ? targetDirectory(selection.focused) : scopeRoot)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <NewFileIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('New folder')}
              title={t('New folder')}
              onClick={() => startCreate('create-directory', selection.selected.size > 0 ? targetDirectory(selection.focused) : scopeRoot)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <NewFolderIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('Collapse all')}
              title={t('Collapse all')}
              disabled={!canCollapseAll}
              onClick={collapseAll}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-muted disabled:active:scale-100"
            >
              <CollapseAllIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('Refresh')}
              title={t('Refresh')}
              onClick={manualRefresh}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <RefreshIcon className="h-3.5 w-3.5" />
            </button>
            {onSearch !== undefined ? (
              <button
                type="button"
                aria-label={t('Search files')}
                title={t('Search files')}
                onClick={() => onSearch(scopeRoot === '' ? undefined : scopeRoot)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-panel-raised hover:text-ink active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                <SearchIcon className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </>
        )}
        <button
          type="button"
          aria-label={t('File actions')}
          title={t('File actions')}
          aria-haspopup="menu"
          aria-expanded={toolbarMenu !== null}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            setToolbarMenu({ x: rect.left, y: rect.bottom + 4, element: event.currentTarget })
          }}
          className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-[color,background-color,transform] duration-150 ease-out active:scale-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
            trashOpen ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
          }`}
        >
          <MoreIcon />
        </button>
      </div>

      {notice !== null ? (
        <div className="shrink-0 px-2 py-1.5">
          <Alert type="warning" showIcon message={notice} closable onClose={() => setNotice(null)} />
        </div>
      ) : null}

      {lastTrash !== null && lastTrash.operationId !== undefined ? (
        <div className="flex items-center gap-2 border-b border-line bg-warning/10 px-2 py-1 text-[10px] text-warning">
          <span className="min-w-0 flex-1 truncate">
            {t('Moved {count} item(s) to the trash.', { count: dirtyCount })}
          </span>
          <button
            type="button"
            className="shrink-0 rounded border border-warning/40 px-1.5 py-0.5 hover:bg-warning/10"
            onClick={() => void restoreOperation(lastTrash.operationId as string)}
          >
            {t('Restore')}
          </button>
        </div>
      ) : null}

      {importJobs.length > 0 ? (
        <div
          aria-label={t('File imports')}
          className="shrink-0 space-y-1 border-b border-line px-2 py-1.5"
        >
          {importJobs.map((job) => (
            <ImportStatusRow
              key={job.id}
              job={job}
              onCancel={() => importController.cancel(job.id)}
              onRetry={() => importController.retry(job.id)}
              onUndo={() => void importController.undo(job.id)}
              onDismiss={() => importController.dismiss(job.id)}
            />
          ))}
        </div>
      ) : null}

      {!trashOpen ? (
        <div className="shrink-0 border-b border-line px-2 py-1.5">
          <Input
            size="compact"
            value={filterQuery}
            onChange={(event) => {
              setFilterQuery(event.target.value)
              setFilterCollapsed(new Set())
              const element = treeRef.current
              if (element !== null) {
                element.scrollTop = 0
                setViewport({ scrollTop: 0, height: element.clientHeight })
              }
            }}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Escape') {
                event.preventDefault()
                setFilterQuery('')
                setFilterCollapsed(new Set())
              }
            }}
            placeholder={t('Filter files')}
            aria-label={t('Filter files')}
            prefix={<SearchIcon className="h-3 w-3" />}
            suffix={fileIndexLoading ? <span className="text-[10px]">…</span> : undefined}
            allowClear
            spellCheck={false}
          />
        </div>
      ) : null}

      {trashOpen ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {trashOperations.length === 0 ? (
            <p className="px-1 py-2 text-[11px] text-muted">{t('The trash is empty.')}</p>
          ) : (
            <ul className="space-y-1">
              {trashOperations.map((operation) => (
                <li key={operation.operationId} className="rounded border border-line p-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[11px] text-ink">
                      {operation.entries.map((entry) => basenameOf(entry.path)).join(', ')}
                    </span>
                    <button
                      type="button"
                      className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] text-ink hover:bg-panel-raised"
                      onClick={() => void restoreOperation(operation.operationId)}
                    >
                      {t('Restore')}
                    </button>
                  </div>
                  <p className="mt-0.5 text-[9.5px] text-muted">
                    {new Date(operation.createdAtMillis).toLocaleString()}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div
          ref={treeRef}
          role="tree"
          aria-label={t('Worktree files')}
          aria-multiselectable={true}
          tabIndex={0}
          className={`group relative min-h-0 flex-1 overflow-auto px-1 py-1 outline-none ${
            dropTarget === '' || (osDropTarget !== null && osDropTarget === scopeRoot)
              ? 'bg-accent/5 ring-1 ring-inset ring-accent/40'
              : ''
          }`}
          onKeyDown={onTreeKeyDown}
          onScroll={(event) => {
            if (scrollFrameRef.current !== null) return
            const element = event.currentTarget
            scrollFrameRef.current = requestAnimationFrame(() => {
              scrollFrameRef.current = null
              setViewport({
                scrollTop: element.scrollTop,
                height: element.clientHeight,
              })
            })
          }}
          onContextMenu={(event) => {
            if ((event.target as Element).closest('[data-file-row]') !== null) return
            event.preventDefault()
            setContext({ x: event.clientX, y: event.clientY, path: '' })
          }}
          onDragOver={(event) => onDragOver(event, '')}
          onDrop={(event) => void onDrop(event, '')}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setDropTarget(null)
              resetOsDrag()
              cancelDragExpand()
              stopDragEdgeScroll()
            }
          }}
        >
          {osDropTarget !== null ? (
            <div
              role="status"
              className="pointer-events-none sticky top-1 z-20 mx-1 mb-1 flex items-center gap-2 rounded border border-accent/50 bg-panel/95 px-2 py-1 text-[10.5px] text-ink shadow-panel backdrop-blur-sm"
            >
              <span className="min-w-0 flex-1 truncate">
                {t('Copy into {path}', {
                  path: osDropTarget === '' ? (rootLabel ?? t('Worktree root')) : osDropTarget,
                })}
              </span>
            </div>
          ) : null}
          {filterActive && fileIndex === null && fileIndexError === null ? (
            <div className="space-y-1 p-1" aria-label={t('Indexing files…')} aria-busy="true">
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="h-7 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" />
              ))}
            </div>
          ) : filterActive && fileIndexError !== null ? (
            <div className="p-2">
              <Alert
                type="error"
                showIcon
                message={fileIndexError}
                action={(
                  <Button size="sm" variant="ghost" onClick={retryFileIndex}>
                    {t('Retry')}
                  </Button>
                )}
              />
            </div>
          ) : (
            <>
              {!filterActive && errors[scopeRoot] !== undefined ? (
                <div className="p-2">
                  <Alert
                    type="error"
                    showIcon
                    message={errors[scopeRoot]}
                    action={(
                      <Button size="sm" variant="ghost" onClick={() => void loadDirectory(scopeRoot)}>
                        {t('Retry')}
                      </Button>
                    )}
                  />
                </div>
              ) : null}
              {filterActive && rows.length === 0 ? (
                <p className="px-2 py-2 text-[11px] text-muted">{t('No matching files.')}</p>
              ) : (
                <div style={{ paddingTop: virtual.paddingTop, paddingBottom: virtual.paddingBottom }}>
                  {visibleRows.map((item, index) => {
                    if (item.kind === 'edit') {
                      return <div key={`edit-${String(index)}`}>{renderEditRow(item.depth)}</div>
                    }
                    if (item.kind === 'empty') {
                      return (
                        <div
                          key={item.key}
                          className={`flex ${preferences.compactTree ? 'h-6' : 'h-7'} items-center px-1.5 text-[11px] text-muted`}
                          style={{ paddingLeft: `${String(item.depth * 12 + 4)}px` }}
                        >
                          {t('This folder is empty.')}
                        </div>
                      )
                    }
                    if (item.kind === 'error') {
                      return (
                        <div
                          key={`error-${item.path}`}
                          role="alert"
                          className={`flex ${preferences.compactTree ? 'min-h-6' : 'min-h-7'} items-center gap-2 rounded px-1.5 py-0.5 text-[10.5px] text-danger`}
                          style={{ paddingLeft: `${String(item.depth * 12 + 4)}px` }}
                        >
                          <span className="min-w-0 flex-1 truncate" title={item.message}>
                            {item.message}
                          </span>
                          <button
                            type="button"
                            onClick={() => void loadDirectory(item.path)}
                            className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] text-ink transition-colors hover:bg-panel-raised"
                          >
                            {t('Retry')}
                          </button>
                        </div>
                      )
                    }
                    if (item.kind === 'more') {
                      const label = item.page.total !== undefined && item.page.total > item.page.loaded
                        ? t('Showing first {loaded} of {total}', {
                            loaded: item.page.loaded.toLocaleString(),
                            total: item.page.total.toLocaleString(),
                          })
                        : t('Showing the first entries in this folder.')
                      return (
                        <div
                          key={`more-${item.directory || 'root'}`}
                          className={`flex ${preferences.compactTree ? 'h-6' : 'h-7'} items-center gap-2 rounded px-1.5 text-[10px] text-muted`}
                          style={{ paddingLeft: `${String(item.depth * 12 + 4)}px` }}
                        >
                          <span className="min-w-0 flex-1 truncate">{label}</span>
                          <button
                            type="button"
                            disabled={item.loading}
                            onClick={() => void loadMore(item.directory)}
                            className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] text-ink transition-colors hover:bg-panel-raised disabled:opacity-40"
                          >
                            {item.loading ? t('Loading…') : t('Load more')}
                          </button>
                        </div>
                      )
                    }
                    const { row } = item
                    const entry = row.entry
                    const selected = selection.selected.has(entry.path)
                    const focused = selection.focused === entry.path
                    const isOpen = entry.kind === 'directory' && activeExpanded.has(entry.path)
                    const decoration = preferences.showDecorations ? decorations.files.get(entry.path) : undefined
                    const folderDecorated = preferences.showDecorations && entry.kind === 'directory' && decorations.folders.has(entry.path)
                    const active = entry.kind === 'file' && entry.path === activePath
                    const isDropTarget = entry.kind === 'directory' &&
                      (dropTarget === entry.path || osDropTarget === entry.path)
                    const isCut = clipboard !== null &&
                      clipboard.mode === 'cut' &&
                      clipboard.hostId === hostId &&
                      clipboard.repoId === repoId &&
                      clipboard.worktreeId === worktreeId &&
                      clipboard.paths.includes(entry.path)
                    const ignored = entry.ignored === true
                    return (
                      <div
                        key={entry.path}
                        role="treeitem"
                        aria-level={row.depth + 1}
                        aria-expanded={entry.kind === 'directory' ? isOpen : undefined}
                        aria-selected={selected}
                        aria-current={active || undefined}
                        data-file-row={entry.path}
                        data-ignored={ignored ? 'true' : undefined}
                        draggable
                        tabIndex={-1}
                        title={ignored ? `${entry.path} · ${t('Ignored')}` : entry.path}
                        className={`flex ${preferences.compactTree ? 'h-6' : 'h-7'} cursor-default items-center gap-1 rounded px-1.5 text-[11.5px] outline-none transition-colors ${
                          selected
                            ? 'bg-accent/15 text-ink shadow-[inset_2px_0_0_var(--color-accent)] active:bg-accent/20'
                            : 'text-muted hover:bg-panel-raised/70 active:bg-panel-raised'
                        } ${focused ? 'group-focus:ring-1 group-focus:ring-inset group-focus:ring-accent/50' : ''} ${
                          isDropTarget ? 'ring-1 ring-inset ring-accent' : ''
                        } ${isCut ? 'opacity-45' : ignored ? 'opacity-55' : ''}`}
                        style={{ paddingLeft: `${String(row.depth * 12 + 4)}px` }}
                        onClick={(event) => rowClick(event, row)}
                        onDoubleClick={() => {
                          if (entry.kind === 'directory') toggleDirectory(entry.path)
                          else onOpenFile(entry.path, { preview: false })
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          if (!selection.selected.has(entry.path)) {
                            setSelection(selectRow(EMPTY_SELECTION, rows, entry.path))
                          }
                          setContext({ x: event.clientX, y: event.clientY, path: entry.path })
                        }}
                        onDragStart={(event) => onDragStart(event, row)}
                        onDragEnd={() => {
                          dragging.current = []
                          setDropTarget(null)
                          resetOsDrag()
                          cancelDragExpand()
                          stopDragEdgeScroll()
                        }}
                        onDragOver={(event) => {
                          if (isOsFileDrag(event) || entry.kind === 'directory') {
                            onDragOver(event, entry.path)
                          }
                        }}
                        onDrop={(event) => {
                          if (isOsFileDrag(event) || entry.kind === 'directory') {
                            void onDrop(event, entry.path)
                          }
                        }}
                      >
                        <span className="flex w-3 shrink-0 items-center justify-center text-[9px]">
                          {entry.kind === 'directory' ? (
                            <button
                              type="button"
                              tabIndex={-1}
                              aria-label={isOpen ? t('Collapse {name}', { name: row.displayName }) : t('Expand {name}', { name: row.displayName })}
                              className="rounded leading-none text-muted hover:text-ink"
                              onClick={(event) => {
                                event.stopPropagation()
                                toggleDirectory(entry.path)
                              }}
                            >
                              <span
                                aria-hidden="true"
                                className={`inline-block transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${isOpen ? 'rotate-90' : ''}`}
                              >
                                ▸
                              </span>
                            </button>
                          ) : null}
                        </span>
                        <FileTypeIcon path={entry.path} kind={entry.kind} open={isOpen} />
                        <span className="min-w-0 flex-1 truncate">{row.displayName}</span>
                        {loading.has(entry.path) ? <span className="shrink-0 text-[9px]">…</span> : null}
                        {folderDecorated ? (
                          <span
                            aria-label={t('Contains changes')}
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
                          />
                        ) : null}
                        {decoration !== undefined ? (
                          <span
                            aria-label={decoration.title}
                            title={decoration.title}
                            className={`shrink-0 font-mono text-[10px] ${decoration.tone}`}
                          >
                            {decoration.letter}
                          </span>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
              {filterActive && filterIndexCurrent !== null ? (
                <>
                  {filterIndexCurrent.total !== undefined &&
                  filterIndexCurrent.paths.length < filterIndexCurrent.total ? (
                    <p className="px-2 py-1 text-[10px] text-muted">
                      {t('Showing first {shown} of {total} matches', {
                        shown: filterIndexCurrent.paths.length.toLocaleString(),
                        total: filterIndexCurrent.total.toLocaleString(),
                      })}
                    </p>
                  ) : null}
                  {filterIndexCurrent.indexTruncated === true ||
                  (filterIndexCurrent.filtered !== true && filterIndexCurrent.truncated) ? (
                    <p className="px-2 py-1 text-[10px] text-muted">{t('Some files are not indexed.')}</p>
                  ) : null}
                </>
              ) : null}
              {!filterActive && loading.has(scopeRoot) && children[scopeRoot] === undefined ? (
                <div className="space-y-1 p-1" aria-hidden="true">
                  {[0, 1, 2, 3, 4].map((row) => (
                    <div key={row} className="h-7 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" />
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>
      )}

      <Menu
        open={toolbarMenu !== null}
        anchor={toolbarMenu === null ? null : { x: toolbarMenu.x, y: toolbarMenu.y, element: toolbarMenu.element }}
        items={toolbarItems()}
        onClose={() => setToolbarMenu(null)}
        ariaLabel={t('File actions')}
      />

      <Menu
        open={context !== null}
        anchor={context === null ? null : { x: context.x, y: context.y }}
        items={contextItems()}
        onClose={() => setContext(null)}
        ariaLabel={t('File actions')}
      />

      <Dialog
        open={permanentPrompt !== null}
        title={t('Delete permanently?')}
        description={permanentPrompt?.message}
        onClose={() => setPermanentPrompt(null)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setPermanentPrompt(null)}>{t('Cancel')}</Button>
            <Button
              variant="primary"
              tone="danger"
              onClick={() => {
                const paths = permanentPrompt?.paths ?? []
                setPermanentPrompt(null)
                void deletePaths(paths, true)
              }}
            >
              {t('Delete permanently')}
            </Button>
          </>
        )}
      >
        <p className="text-[11.5px] leading-relaxed text-muted">
          {t('This cannot be undone.')}
        </p>
      </Dialog>
    </section>
  )
}
