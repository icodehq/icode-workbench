/**
 * Unsaved file buffers keyed by worktree, then path. Kept outside React so
 * switching tabs or worktrees does not lose edits. This is not hot-exit
 * storage: buffers do not survive an app restart.
 */
export interface FileBuffer {
  text: string
  savedText: string
  size: number
  etag?: string
  binary: boolean
  tooLarge: boolean
  missingTrailingNewline: boolean
  conflict: { currentEtag?: string; missing: boolean } | null
}

export const MAX_EDIT_BYTES = 1_000_000

const stores = new Map<string, Map<string, FileBuffer>>()

export function buffersFor(worktreeId: string): Map<string, FileBuffer> {
  let store = stores.get(worktreeId)
  if (store === undefined) {
    store = new Map()
    stores.set(worktreeId, store)
  }
  return store
}

export function isDirty(buffer: FileBuffer): boolean {
  return !buffer.binary && !buffer.tooLarge && buffer.text !== buffer.savedText
}

export function editable(buffer: FileBuffer): boolean {
  return !buffer.binary && !buffer.tooLarge && buffer.size <= MAX_EDIT_BYTES
}
