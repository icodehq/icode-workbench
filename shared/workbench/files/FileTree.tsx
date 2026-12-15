import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { ApiError } from '@shared/client/api/client'
import {
  copyFiles,
  copyFilePaths,
  createFile,
  listFiles,
  listTrash,
  moveFiles,
  removeFiles,
  renameFile,
  restoreTrash,
  trashFiles,
} from '@shared/client/api/files'
import { gitStatus } from '@shared/client/api/git'
import type { FileEntry, FilePair, FileTrashOperation, FileTrashResult } from '@shared/client/types/files'
import type { GitStatus } from '@shared/client/types/git'
import type { WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { Alert, Button, Dialog, Input, Menu, type MenuItem } from '@shared/ui'
import { FileIcon, FilesIcon, MoreIcon, NewFileIcon, NewFolderIcon, RefreshIcon, SearchIcon } from '@shared/workbench/icons'
import {
  buildFileDecorations,
  type FileDecorations,
} from '@shared/workbench/files/file-decorations'
import {
  basenameOf,
  isUnder,
  parentPathOf,
} from '@shared/workbench/files/file-paths'
import { checkEntryName, nameSelectionRange } from '@shared/workbench/files/name-validation'
import { useWorkbenchPreferences } from '../preferences'
import { sortFileEntries, DEFAULT_ENTRY_SORT } from '@shared/workbench/files/sort-entries'
import {
  EMPTY_SELECTION,
  collapseSelectedPaths,
  flattenVisibleRows,
  pruneSelection,
  selectAll,
  selectRow,
  type SelectionState,
  type TreeRow,
} from '@shared/workbench/files/tree-selection'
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
  onSearch?: () => void
  onRootsChange?: (roots: string[]) => void
  onSyncReady?: (sync: (() => void) | null) => void
}

type EditState = {
  kind: 'create-file' | 'create-directory' | 'rename'
  parent: string
  path?: string
  value: string
  error: string | null
  warning: string | null
}

type UndoEntry =
  | { kind: 'move'; pairs: FilePair[] }
  | { kind: 'copy'; paths: string[] }
  | { kind: 'create'; paths: string[] }
  | { kind: 'trash'; operationId: string }

type DisplayRow =
  | { kind: 'entry'; row: TreeRow }
  | { kind: 'edit'; depth: number }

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
}: FileTreeProps) {
  const t = useT()
  const preferences = useWorkbenchPreferences()
  const identity: WorktreeTabIdentity = { hostId, repoId, worktreeId }
  const [children, setChildren] = useState<Record<string, FileEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => readExpanded(worktreeId))
  const [loading, setLoading] = useState<Set<string>>(new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION)
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashOperations, setTrashOperations] = useState<FileTrashOperation[]>([])
  const [lastTrash, setLastTrash] = useState<FileTrashResult | null>(null)
  const [permanentPrompt, setPermanentPrompt] = useState<{ paths: string[]; message: string } | null>(null)
  const [context, setContext] = useState<{ x: number; y: number; path: string } | null>(null)
  const [toolbarMenu, setToolbarMenu] = useState<{ x: number; y: number; element: HTMLElement } | null>(null)
  const [edit, setEdit] = useState<EditState | null>(null)
  const [clipboard, setClipboard] = useState<{ mode: 'copy' | 'cut'; paths: string[] } | null>(null)
  const [undo, setUndo] = useState<UndoEntry[]>([])
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 400 })
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const treeRef = useRef<HTMLDivElement | null>(null)
  const editInput = useRef<HTMLInputElement | null>(null)
  const typeahead = useRef<{ text: string; at: number } | null>(null)
  const dragging = useRef<string[]>([])
  const refreshRef = useRef<() => Promise<void>>(async () => {})
  const decorations = useMemo<FileDecorations>(
    () => buildFileDecorations(status),
    [status],
  )

  useEffect(() => {
    if (!preferences.autoReveal || activePath === null) return
    const parents: string[] = []
    let parent = parentPathOf(activePath)
    while (parent !== '') {
      parents.push(parent)
      parent = parentPathOf(parent)
    }
    if (parents.length > 0) {
      setExpanded((current) => {
        const next = new Set(current)
        for (const entry of parents) next.add(entry)
        return next
      })
    }
    const frame = requestAnimationFrame(() => {
      const row = document.querySelector(`[data-file-row="${CSS.escape(activePath)}"]`)
      row?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [activePath, preferences.autoReveal])

  const rows = useMemo(
    () => flattenVisibleRows(children, expanded),
    [children, expanded],
  )

  useEffect(() => {
    setSelection((current) => pruneSelection(current, rows))
  }, [rows])

  useEffect(() => {
    setChildren({})
    setExpanded(readExpanded(worktreeId))
    setSelection(EMPTY_SELECTION)
    setStatus(null)
    setNotice(null)
    setTrashOpen(false)
    setTrashOperations([])
    setLastTrash(null)
    setClipboard(null)
    setUndo([])
    setEdit(null)
    setContext(null)
    setDropTarget(null)
    void loadDirectory('')
    void refreshStatus()
    // The component is keyed by worktree; the IDs identify the root.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, worktreeId])

  useEffect(() => {
    writeExpanded(worktreeId, expanded)
    onRootsChange?.([...expanded])
  }, [expanded, onRootsChange, worktreeId])

  useEffect(() => {
    onSyncReady?.(() => void refreshRef.current())
    return () => onSyncReady?.(null)
  }, [hostId, onSyncReady, worktreeId])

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

  async function loadDirectory(path: string, quiet = false): Promise<void> {
    if (!quiet) {
      setLoading((current) => new Set(current).add(path))
    }
    try {
      const listing = await listFiles(hostId, worktreeId, path)
      const sorted = sortFileEntries(listing.entries, DEFAULT_ENTRY_SORT)
      setChildren((current) => ({ ...current, [path]: sorted }))
      setErrors((current) => {
        if (current[path] === undefined) return current
        const next = { ...current }
        delete next[path]
        return next
      })
    } catch (cause) {
      // Restored expansion state can outlive a directory moved or deleted in a
      // refactor. Drop the stale branch instead of leaving a permanent error row.
      if (path !== '' && cause instanceof ApiError && cause.code === 'path_not_found') {
        const prefix = `${path}/`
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
      if (!quiet) {
        setLoading((current) => {
          const next = new Set(current)
          next.delete(path)
          return next
        })
      }
    }
  }

  async function refreshStatus(): Promise<void> {
    try {
      setStatus(await gitStatus(hostId, worktreeId))
    } catch {
      setStatus(null)
    }
  }

  async function refreshAll(): Promise<void> {
    const paths = new Set(['', ...expanded])
    await Promise.all([...paths].map((path) => loadDirectory(path, true)))
    await refreshStatus()
  }
  refreshRef.current = refreshAll

  function pushUndo(entry: UndoEntry): void {
    setUndo((current) => [...current.slice(-19), entry])
  }

  function targetDirectory(path: string | null): string {
    if (path === null || path === '') return ''
    const entry = rows.find((row) => row.entry.path === path)?.entry
    return entry?.kind === 'directory' ? path : parentPathOf(path)
  }

  function siblingsOf(parent: string): string[] {
    return (children[parent] ?? []).map((entry) => entry.name)
  }

  function toggleDirectory(path: string): void {
    const isOpen = expanded.has(path)
    setExpanded((current) => {
      const next = new Set(current)
      if (isOpen) next.delete(path)
      else next.add(path)
      return next
    })
    if (!isOpen && children[path] === undefined) void loadDirectory(path)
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
    const index = rows.findIndex((row) => row.entry.path === path)
    if (index === -1) return
    const element = treeRef.current
    if (element !== null) {
      element.scrollTop = scrollTopForRow({
        index,
        rowCount: rows.length,
        scrollTop: element.scrollTop,
        viewportHeight: element.clientHeight,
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
    if (parent !== '' && !expanded.has(parent)) {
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
        pushUndo({ kind: 'move', pairs: [{ from: to, to: from }] })
      } else {
        const path = edit.parent === '' ? edit.value : `${edit.parent}/${edit.value}`
        await createFile(
          hostId,
          worktreeId,
          path,
          edit.kind === 'create-file' ? 'file' : 'directory',
        )
        pushUndo({ kind: 'create', paths: [path] })
      }
      setEdit(null)
      await refreshAll()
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
          pushUndo({ kind: 'trash', operationId: result.operationId })
        }
        onPathsRemoved?.(identity, trashed)
      }
      setSelection(EMPTY_SELECTION)
      await refreshAll()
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
      await refreshAll()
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
      if (mode === 'move') {
        for (const pair of pairs) onPathRenamed?.(identity, pair.from, pair.to)
        pushUndo({ kind: 'move', pairs: pairs.map((pair) => ({ from: pair.to, to: pair.from })) })
      } else {
        pushUndo({ kind: 'copy', paths: pairs.map((pair) => pair.to) })
      }
      await refreshAll()
    } catch (cause) {
      setNotice(errorText(cause, 'Unable to transfer these paths.'))
    } finally {
      setBusy(false)
    }
  }

  async function paste(): Promise<void> {
    if (clipboard === null) return
    await transfer(clipboard.mode === 'cut' ? 'move' : 'copy', clipboard.paths, targetDirectory(context?.path ?? selection.focused))
    if (clipboard.mode === 'cut') setClipboard(null)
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
      await copyFiles(hostId, worktreeId, pairs)
      pushUndo({ kind: 'copy', paths: pairs.map((pair) => pair.to) })
      await refreshAll()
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

  async function undoLast(): Promise<void> {
    const entry = undo[undo.length - 1]
    if (entry === undefined || busy) return
    setBusy(true)
    setNotice(null)
    try {
      if (entry.kind === 'trash') {
        await restoreTrash(hostId, worktreeId, entry.operationId)
        setLastTrash((current) => current?.operationId === entry.operationId ? null : current)
      } else if (entry.kind === 'move') {
        await moveFiles(hostId, worktreeId, entry.pairs)
        for (const pair of entry.pairs) onPathRenamed?.(identity, pair.from, pair.to)
      } else if (entry.kind === 'copy' || entry.kind === 'create') {
        await removeFiles(hostId, worktreeId, entry.paths)
        onPathsRemoved?.(identity, entry.paths)
      }
      setUndo((current) => current.slice(0, -1))
      await refreshAll()
    } catch (cause) {
      setNotice(errorText(cause, 'Unable to undo the last action.'))
    } finally {
      setBusy(false)
    }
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
        if (!expanded.has(row.entry.path)) toggleDirectory(row.entry.path)
        else moveFocus(1)
      }
      return
    }
    if (event.key === 'ArrowLeft') {
      const row = rows.find((entry) => entry.entry.path === selection.focused)
      if (row === undefined) return
      event.preventDefault()
      if (row.entry.kind === 'directory' && expanded.has(row.entry.path)) {
        toggleDirectory(row.entry.path)
      } else {
        const parent = parentPathOf(row.entry.path)
        if (parent !== '' || row.parentPath !== '') {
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
      if (clipboard?.mode === 'cut') setClipboard(null)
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
      setClipboard({ mode: 'copy', paths: selectedPaths() })
      return
    }
    if (command && event.key.toLowerCase() === 'x') {
      event.preventDefault()
      setClipboard({ mode: 'cut', paths: selectedPaths() })
      return
    }
    if (command && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      void paste()
      return
    }
    if (command && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      void undoLast()
      return
    }
    if (!command && !event.altKey && event.key.length === 1) {
      const now = Date.now()
      const previous = typeahead.current
      const text = previous !== null && now - previous.at < 700 ? previous.text + event.key : event.key
      typeahead.current = { text, at: now }
      const match = rows.find((row) =>
        row.entry.name.toLowerCase().startsWith(text.toLowerCase()))
      if (match !== undefined) {
        event.preventDefault()
        setSelection((current) => selectRow(current, rows, match.entry.path))
        focusPath(match.entry.path)
      }
    }
  }

  function onDragStart(event: DragEvent<HTMLDivElement>, row: TreeRow): void {
    const paths = selection.selected.has(row.entry.path) ? selectedPaths() : [row.entry.path]
    dragging.current = paths
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData('application/x-icode-files', JSON.stringify({
      hostId, worktreeId, paths,
    }))
    event.dataTransfer.setData('text/plain', paths.join('\n'))
  }

  function onDragOver(event: DragEvent<HTMLDivElement>, path: string): void {
    if (!event.dataTransfer.types.includes('application/x-icode-files')) return
    if (dragging.current.some((dragged) => isUnder(path, dragged))) return
    event.preventDefault()
    event.stopPropagation()
    setDropTarget(path)
  }

  async function onDrop(event: DragEvent<HTMLDivElement>, destination: string): Promise<void> {
    event.preventDefault()
    event.stopPropagation()
    setDropTarget(null)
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
    }
    if (entry?.kind === 'directory' && onShowHistory !== undefined) {
      items.push({ key: 'history', label: t('Show history'), onSelect: () => onShowHistory(entry.path) })
    }
    if (paths.length > 0) {
      items.push(
        { key: 'cut', label: t('Cut'), onSelect: () => { setClipboard({ mode: 'cut', paths }); setContext(null) } },
        { key: 'copy', label: t('Copy'), onSelect: () => { setClipboard({ mode: 'copy', paths }); setContext(null) } },
        { key: 'duplicate', label: t('Duplicate'), onSelect: () => void duplicate(paths) },
        { key: 'rename', label: t('Rename'), onSelect: () => startRename(target) },
        { key: 'delete', label: preferences.deleteToTrash ? t('Move to trash') : t('Delete permanently'), danger: true, separatorBefore: true, onSelect: () => void deletePaths(paths, !preferences.deleteToTrash) },
        { key: 'copy-path', label: t('Copy path'), separatorBefore: true, onSelect: () => void copyPaths(paths, 'absolute') },
        { key: 'copy-relative', label: t('Copy relative path'), onSelect: () => void copyPaths(paths, 'relative') },
      )
    }
    if (clipboard !== null && entry?.kind !== 'file') {
      items.push({
        key: 'paste', label: t('Paste'),
        separatorBefore: true,
        onSelect: () => void paste(),
      })
    }
    items.push({ key: 'refresh', label: t('Refresh'), separatorBefore: true, onSelect: () => void refreshAll() })
    return items
  }

  function toggleTrash(): void {
    const next = !trashOpen
    setTrashOpen(next)
    if (next) void loadTrash()
  }

  function toolbarItems(): MenuItem[] {
    return [
      {
        key: 'undo',
        label: t('Undo'),
        disabled: undo.length === 0 || busy,
        onSelect: () => void undoLast(),
      },
      {
        key: 'collapse-all',
        label: t('Collapse all'),
        disabled: expanded.size === 0,
        onSelect: () => setExpanded(new Set()),
      },
      {
        key: 'trash',
        label: trashOpen ? t('Hide trash') : t('Show trash'),
        separatorBefore: true,
        onSelect: toggleTrash,
      },
    ]
  }

  const displayRows: DisplayRow[] = []
  if (edit !== null && edit.kind !== 'rename') {
    let insertAt = 0
    if (edit.parent !== '') {
      const parentIndex = rows.findIndex((row) => row.entry.path === edit.parent)
      insertAt = parentIndex === -1 ? 0 : parentIndex + 1
    }
    rows.forEach((row, index) => {
      if (index === insertAt) displayRows.push({ kind: 'edit', depth: edit.parent === '' ? 0 : (rows[insertAt - 1]?.depth ?? 0) + 1 })
      displayRows.push({ kind: 'entry', row })
    })
    if (insertAt >= rows.length) {
      displayRows.push({ kind: 'edit', depth: edit.parent === '' ? 0 : (rows[rows.length - 1]?.depth ?? 0) + 1 })
    }
  } else {
    for (const row of rows) {
      if (edit?.kind === 'rename' && edit.path === row.entry.path) {
        displayRows.push({ kind: 'edit', depth: row.depth })
      } else {
        displayRows.push({ kind: 'entry', row })
      }
    }
  }

  const virtual = computeVirtualWindow({
    rowCount: displayRows.length,
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.height,
  })
  const visible = displayRows.slice(virtual.start, virtual.end)
  const dirtyCount = lastTrash?.entries.filter((entry) => entry.restorable).length ?? 0

  function renderEditRow(depth: number) {
    if (edit === null) return null
    return (
      <div
        className="relative flex h-7 items-center gap-1 rounded bg-accent/10 px-1.5 text-[11.5px]"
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
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted" title={rootLabel ?? t('Worktree root')}>
          {rootLabel ?? t('Worktree root')}
        </span>
        {trashOpen ? null : (
          <>
            <button
              type="button"
              aria-label={t('New file')}
              title={t('New file')}
              onClick={() => startCreate('create-file', targetDirectory(selection.focused))}
              className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <NewFileIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('New folder')}
              title={t('New folder')}
              onClick={() => startCreate('create-directory', targetDirectory(selection.focused))}
              className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <NewFolderIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('Refresh')}
              title={t('Refresh')}
              onClick={() => void refreshAll()}
              className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <RefreshIcon className="h-3.5 w-3.5" />
            </button>
            {onSearch !== undefined ? (
              <button
                type="button"
                aria-label={t('Search files')}
                title={t('Search files')}
                onClick={onSearch}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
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
          className={`inline-flex h-6 w-6 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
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
          className={`group relative min-h-0 flex-1 overflow-auto px-1 py-1 outline-none ${dropTarget === '' ? 'bg-accent/5 ring-1 ring-inset ring-accent/40' : ''}`}
          onKeyDown={onTreeKeyDown}
          onScroll={(event) => {
            setViewport({
              scrollTop: event.currentTarget.scrollTop,
              height: event.currentTarget.clientHeight,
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
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null)
          }}
        >
          <div style={{ paddingTop: virtual.paddingTop, paddingBottom: virtual.paddingBottom }}>
            {visible.map((item, index) => {
              if (item.kind === 'edit') {
                return <div key={`edit-${String(index)}`}>{renderEditRow(item.depth)}</div>
              }
              const { row } = item
              const entry = row.entry
              const selected = selection.selected.has(entry.path)
              const focused = selection.focused === entry.path
              const isOpen = entry.kind === 'directory' && expanded.has(entry.path)
              const decoration = preferences.showDecorations ? decorations.files.get(entry.path) : undefined
              const folderDecorated = preferences.showDecorations && entry.kind === 'directory' && decorations.folders.has(entry.path)
              const active = entry.kind === 'file' && entry.path === activePath
              const isDropTarget = dropTarget === entry.path && entry.kind === 'directory'
              return (
                <div
                  key={entry.path}
                  role="treeitem"
                  aria-level={row.depth + 1}
                  aria-expanded={entry.kind === 'directory' ? isOpen : undefined}
                  aria-selected={selected}
                  aria-current={active || undefined}
                  data-file-row={entry.path}
                  draggable
                  tabIndex={-1}
                  title={entry.path}
                  className={`flex ${preferences.compactTree ? 'h-6' : 'h-7'} cursor-default items-center gap-1 rounded px-1.5 text-[11.5px] outline-none transition-colors ${
                    selected
                      ? 'bg-accent/15 text-ink shadow-[inset_2px_0_0_var(--color-accent)] active:bg-accent/20'
                      : 'text-muted hover:bg-panel-raised/70 active:bg-panel-raised'
                  } ${focused ? 'group-focus:ring-1 group-focus:ring-inset group-focus:ring-accent/50' : ''} ${
                    isDropTarget ? 'ring-1 ring-inset ring-accent' : ''
                  }`}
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
                  }}
                  onDragOver={entry.kind === 'directory' ? (event) => onDragOver(event, entry.path) : undefined}
                  onDrop={entry.kind === 'directory' ? (event) => void onDrop(event, entry.path) : undefined}
                >
                  <span className="flex w-3 shrink-0 items-center justify-center text-[9px]">
                    {entry.kind === 'directory' ? (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={isOpen ? t('Collapse {name}', { name: entry.name }) : t('Expand {name}', { name: entry.name })}
                        className="rounded leading-none text-muted hover:text-ink"
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleDirectory(entry.path)
                        }}
                      >
                        {isOpen ? '▾' : '▸'}
                      </button>
                    ) : null}
                  </span>
                  {entry.kind === 'directory'
                    ? <FilesIcon className="h-3.5 w-3.5 shrink-0 text-accent/80" />
                    : <FileIcon className="h-3.5 w-3.5 shrink-0" />}
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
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
          {errors[''] !== undefined ? (
            <div className="p-2">
              <Alert
                type="error"
                showIcon
                message={errors['']}
                action={(
                  <Button size="sm" variant="ghost" onClick={() => void loadDirectory('')}>
                    Retry
                  </Button>
                )}
              />
            </div>
          ) : null}
          {Object.entries(errors).filter(([path]) => path !== '').map(([path, message]) => (
            <div key={path} className="px-2 py-1 text-[10px] text-danger" title={message}>
              {path}: {message}
            </div>
          ))}
          {loading.has('') && children[''] === undefined ? (
            <div className="space-y-1 p-1" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((row) => (
                <div key={row} className="h-7 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" />
              ))}
            </div>
          ) : null}
          {children[''] !== undefined && rows.length === 0 && edit === null ? (
            <p className="px-2 py-2 text-[11px] text-muted">{t('This folder is empty.')}</p>
          ) : null}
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
