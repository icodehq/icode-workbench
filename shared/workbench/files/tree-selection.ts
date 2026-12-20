import type { FileEntry } from '@shared/client/types/files'

/**
 * Selection and visible-row helpers for the Files tree.
 *
 * The tree renders a flat list of visible rows; range selection and keyboard
 * movement are index operations over that list.
 */
export type TreeRow = {
  entry: FileEntry
  depth: number
  parentPath: string
  displayName: string
}

export type SelectionState = {
  selected: ReadonlySet<string>
  anchor: string | null
  focused: string | null
}

export type SelectionModifiers = {
  toggle?: boolean
  range?: boolean
}

export const EMPTY_SELECTION: SelectionState = {
  selected: new Set(),
  anchor: null,
  focused: null,
}

const isGitMetadata = (path: string): boolean => path.split('/').includes('.git')

export interface FolderChainOptions {
  compact?: boolean
  /** Directories still partly listed; a compact chain stops before folding into them. */
  truncatedDirectories?: ReadonlySet<string>
  /** Directory currently receiving a new entry; keep its own row so the edit row can sit under it. */
  stopAtPath?: string | null
}

/**
 * Resolves a directory row's deepest single-child folder chain. The deepest
 * directory owns selection, actions and expansion state; only `displayName`
 * joins the names, like VS Code's compact folders.
 */
export function compactDirectoryEntry(
  children: Record<string, FileEntry[]>,
  entry: FileEntry,
  options: FolderChainOptions = {},
): { entry: FileEntry; displayName: string } {
  if (options.compact !== true || entry.kind !== 'directory') {
    return { entry, displayName: entry.name }
  }
  const names = [entry.name]
  let current = entry
  for (let depth = 0; depth < 64; depth += 1) {
    if (options.stopAtPath != null && current.path === options.stopAtPath) break
    if (options.truncatedDirectories?.has(current.path) === true) break
    const inner = (children[current.path] ?? []).filter(
      (child) => !isGitMetadata(child.path),
    )
    if (inner.length !== 1) break
    const only = inner[0]
    if (only === undefined || only.kind !== 'directory') break
    current = only
    names.push(only.name)
  }
  return { entry: current, displayName: names.join('/') }
}

export interface FlattenVisibleRowsOptions {
  compactFolders?: boolean
  truncatedDirectories?: ReadonlySet<string>
  stopAtPath?: string | null
}

export function flattenVisibleRows(
  children: Record<string, FileEntry[]>,
  expanded: ReadonlySet<string>,
  root = '',
  options: FlattenVisibleRowsOptions = {},
): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (path: string, depth: number): void => {
    for (const entry of children[path] ?? []) {
      if (isGitMetadata(entry.path)) continue
      const compacted = compactDirectoryEntry(children, entry, {
        compact: options.compactFolders === true,
        truncatedDirectories: options.truncatedDirectories,
        stopAtPath: options.stopAtPath,
      })
      rows.push({
        entry: compacted.entry,
        depth,
        parentPath: path,
        displayName: compacted.displayName,
      })
      if (compacted.entry.kind === 'directory' && expanded.has(compacted.entry.path)) {
        walk(compacted.entry.path, depth + 1)
      }
    }
  }
  walk(root, 0)
  return rows
}

export function selectRow(
  state: SelectionState,
  rows: readonly TreeRow[],
  path: string,
  modifiers: SelectionModifiers = {},
): SelectionState {
  const index = rows.findIndex((row) => row.entry.path === path)
  if (index === -1) return state

  if (modifiers.range) {
    const anchorIndex = state.anchor === null
      ? index
      : rows.findIndex((row) => row.entry.path === state.anchor)
    const start = Math.min(anchorIndex === -1 ? index : anchorIndex, index)
    const end = Math.max(anchorIndex === -1 ? index : anchorIndex, index)
    const selected = new Set<string>()
    for (let cursor = start; cursor <= end; cursor += 1) {
      const row = rows[cursor]
      if (row !== undefined) selected.add(row.entry.path)
    }
    return { selected, anchor: state.anchor ?? path, focused: path }
  }

  if (modifiers.toggle) {
    const selected = new Set(state.selected)
    if (selected.has(path)) selected.delete(path)
    else selected.add(path)
    return { selected, anchor: path, focused: path }
  }

  return { selected: new Set([path]), anchor: path, focused: path }
}

export function selectAll(rows: readonly TreeRow[]): SelectionState {
  return {
    selected: new Set(rows.map((row) => row.entry.path)),
    anchor: rows[0]?.entry.path ?? null,
    focused: rows[rows.length - 1]?.entry.path ?? null,
  }
}

export function pruneSelection(state: SelectionState, rows: readonly TreeRow[]): SelectionState {
  const visible = new Set(rows.map((row) => row.entry.path))
  let changed = false
  const selected = new Set<string>()
  for (const path of state.selected) {
    if (visible.has(path)) selected.add(path)
    else changed = true
  }
  const focused = state.focused !== null && visible.has(state.focused)
    ? state.focused
    : (selected.values().next().value ?? rows[0]?.entry.path ?? null)
  if (focused !== state.focused) changed = true
  const anchor = state.anchor !== null && visible.has(state.anchor) ? state.anchor : focused
  if (anchor !== state.anchor) changed = true
  return changed ? { selected, anchor, focused } : state
}

/** Removes paths whose ancestor is also selected, preserving depth order. */
export function collapseSelectedPaths(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)]
  const sorted = unique.sort(
    (left, right) => left.length - right.length || left.localeCompare(right),
  )
  const result: string[] = []
  for (const path of sorted) {
    if (result.some((ancestor) => path === ancestor || path.startsWith(`${ancestor}/`))) {
      continue
    }
    result.push(path)
  }
  return result
}

export type SelectionSummary = {
  total: number
  files: number
  directories: number
}

export function summarizeSelection(
  rows: readonly TreeRow[],
  selected: ReadonlySet<string>,
): SelectionSummary {
  const kinds = new Map(rows.map((row) => [row.entry.path, row.entry.kind]))
  let files = 0
  let directories = 0
  for (const path of selected) {
    if (kinds.get(path) === 'directory') directories += 1
    else files += 1
  }
  return { total: files + directories, files, directories }
}
