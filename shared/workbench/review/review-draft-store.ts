import { useSyncExternalStore } from 'react'

const dirtyDrafts = new Set<string>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

/** Mark one inline editor/reply draft as having unsaved changes. */
export function setReviewDraftDirty(key: string, dirty: boolean): void {
  if (dirty) {
    if (dirtyDrafts.has(key)) return
    dirtyDrafts.add(key)
  } else {
    if (!dirtyDrafts.delete(key)) return
  }
  emit()
}

export function hasReviewDrafts(): boolean {
  return dirtyDrafts.size > 0
}

export function subscribeReviewDrafts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Clear transient draft flags (tests and hard resets). */
export function resetReviewDraftsForTests(): void {
  if (dirtyDrafts.size === 0) return
  dirtyDrafts.clear()
  emit()
}

/** True while any inline edit or reply has unsaved text. */
export function useHasReviewDrafts(): boolean {
  return useSyncExternalStore(subscribeReviewDrafts, hasReviewDrafts, hasReviewDrafts)
}
