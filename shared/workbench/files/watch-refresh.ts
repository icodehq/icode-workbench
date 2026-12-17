import type { FilesWatchBatch } from './files-watch-controller'
import { parentPathOf } from './file-paths'

export interface WatchRefreshPlan {
  full: boolean
  directories: string[]
}

/**
 * Maps one watch batch to the loaded directories that need rereading. A batch
 * for an unloaded open-file parent leaves the tree alone; a .gitignore edit
 * needs a full refresh because visibility can change everywhere.
 */
export function planWatchRefresh(
  batch: FilesWatchBatch,
  loadedDirectories: ReadonlySet<string>,
  expandedDirectories: ReadonlySet<string>,
): WatchRefreshPlan {
  if (batch.rescan) return { full: true, directories: [] }
  const directories = new Set<string>()
  for (const path of batch.paths) {
    if (path === '') continue
    const segments = path.split('/')
    if (segments.includes('.git')) continue
    if (segments[segments.length - 1] === '.gitignore') {
      return { full: true, directories: [] }
    }
    const parent = parentPathOf(path)
    if (loadedDirectories.has(parent)) directories.add(parent)
    if (loadedDirectories.has(path) && (
      expandedDirectories.has(path) || !loadedDirectories.has(parent)
    )) {
      directories.add(path)
    }
  }
  return { full: false, directories: [...directories].sort() }
}
