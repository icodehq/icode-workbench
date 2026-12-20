import type { FileEntry } from '@shared/client/types/files'
import { DEFAULT_ENTRY_SORT, sortFileEntries, type EntrySortOptions } from './sort-entries'
import { flattenVisibleRows, type TreeRow } from './tree-selection'

export interface FilteredFileTree {
  children: Record<string, FileEntry[]>
  /** Every ancestor directory expanded, minus the ones the user collapsed. */
  expanded: Set<string>
  directories: Set<string>
  rows: TreeRow[]
  matches: number
}

const EMPTY_FILTERED_TREE: FilteredFileTree = {
  children: {},
  expanded: new Set(),
  directories: new Set(),
  rows: [],
  matches: 0,
}

/** Splits a filter query into lower-case tokens that must all appear in a path. */
export function fileFilterTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter((token) => token.length > 0)
}

/**
 * Projects a flat file index into a small tree containing matching files and
 * their ancestor directories. Every ancestor expands except `collapsed`.
 */
export function buildFilteredFileTree(
  paths: readonly string[],
  query: string,
  collapsed: ReadonlySet<string>,
  sort: EntrySortOptions = DEFAULT_ENTRY_SORT,
  scopeRoot = '',
  compactFolders = false,
): FilteredFileTree {
  const tokens = fileFilterTokens(query)
  if (tokens.length === 0) return EMPTY_FILTERED_TREE

  const children: Record<string, FileEntry[]> = {}
  const seen = new Set<string>()
  const directories = new Set<string>()
  let matches = 0

  const addChild = (parent: string, entry: FileEntry): void => {
    if (seen.has(entry.path)) return
    seen.add(entry.path)
    const list = children[parent]
    if (list === undefined) children[parent] = [entry]
    else list.push(entry)
  }

  const prefix = scopeRoot === '' ? '' : `${scopeRoot}/`
  for (const filePath of paths) {
    if (filePath === '') continue
    if (scopeRoot !== '' && !filePath.startsWith(prefix)) continue
    const relative = scopeRoot === '' ? filePath : filePath.slice(prefix.length)
    const lower = relative.toLowerCase()
    if (!tokens.every((token) => lower.includes(token))) continue
    const segments = relative.split('/')
    if (segments.some((segment) => segment === '')) continue
    let parent = scopeRoot
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index] as string
      const dirPath = parent === '' ? segment : `${parent}/${segment}`
      addChild(parent, { name: segment, path: dirPath, kind: 'directory' })
      directories.add(dirPath)
      parent = dirPath
    }
    const name = segments[segments.length - 1] as string
    addChild(parent, { name, path: filePath, kind: 'file' })
    matches += 1
  }

  for (const parent of Object.keys(children)) {
    children[parent] = sortFileEntries(children[parent] ?? [], sort)
  }
  const expanded = new Set<string>()
  for (const directory of directories) {
    if (!collapsed.has(directory)) expanded.add(directory)
  }
  return {
    children,
    expanded,
    directories,
    rows: flattenVisibleRows(children, expanded, scopeRoot, { compactFolders }),
    matches,
  }
}
