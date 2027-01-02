import type { FilesWatchBatch } from './files-watch-controller'

/** Imperative handle the tree exposes to watch-driven refreshes. */
export interface FileTreeSync {
  /** Full reload after reconnect, rescan, or an explicit refresh request. */
  refreshAll(): void
  /**
   * First watcher connection for the selected worktree. Fresh cached
   * directories stay untouched; only missing or stale ones are refreshed.
   */
  watchConnected(): void
  /**
   * Polling fallback reconciliation. Probes only what is safe to check
   * periodically and resolves the paths that actually changed (empty when the
   * worktree is unchanged). Never performs a full tree refresh.
   */
  pollReconcile(): Promise<string[]>
  /** Apply one coalesced watch batch to only the affected loaded directories. */
  applyWatchBatch(batch: FilesWatchBatch): void
}
