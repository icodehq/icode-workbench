import type { FilesWatchBatch } from './files-watch-controller'

/** Imperative handle the tree exposes to watch-driven refreshes. */
export interface FileTreeSync {
  /** Full reload after reconnect, rescan, or an explicit refresh request. */
  refreshAll(): void
  /** Apply one coalesced watch batch to only the affected loaded directories. */
  applyWatchBatch(batch: FilesWatchBatch): void
}
