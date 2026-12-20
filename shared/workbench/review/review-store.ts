import { useCallback, useEffect, useSyncExternalStore } from 'react'
import * as reviewApi from '@shared/client/api/review'
import type {
  CreateReviewThreadInput,
  ReviewFileView,
  ReviewThread,
} from '@shared/client/types/review'

export interface ReviewIdentity {
  hostId: string
  worktreeId: string
}

export interface ReviewStoreSnapshot {
  threads: ReviewThread[]
  views: ReviewFileView[]
  loading: boolean
  loaded: boolean
  error: string | null
}

export interface LoadReviewOptions {
  force?: boolean
}

const EMPTY_SNAPSHOT: ReviewStoreSnapshot = Object.freeze({
  threads: [],
  views: [],
  loading: false,
  loaded: false,
  error: null,
})

interface ReviewEntry {
  snapshot: ReviewStoreSnapshot
  listeners: Set<() => void>
  inFlight: Promise<void> | null
}

const entries = new Map<string, ReviewEntry>()

function identityKey(identity: ReviewIdentity): string {
  return `${identity.hostId}\u0000${identity.worktreeId}`
}

function entryFor(identity: ReviewIdentity): ReviewEntry {
  const key = identityKey(identity)
  let entry = entries.get(key)
  if (entry === undefined) {
    entry = { snapshot: EMPTY_SNAPSHOT, listeners: new Set(), inFlight: null }
    entries.set(key, entry)
  }
  return entry
}

function setSnapshot(identity: ReviewIdentity, next: ReviewStoreSnapshot): void {
  const entry = entryFor(identity)
  if (entry.snapshot === next) return
  entry.snapshot = next
  for (const listener of [...entry.listeners]) listener()
}

function replaceThreadInSnapshot(snapshot: ReviewStoreSnapshot, thread: ReviewThread): ReviewStoreSnapshot {
  const exists = snapshot.threads.some((entry) => entry.id === thread.id)
  const threads = exists
    ? snapshot.threads.map((entry) => (entry.id === thread.id ? thread : entry))
    : [...snapshot.threads, thread]
  return { ...snapshot, threads }
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim() !== '') return cause.message
  return 'Unable to load review notes.'
}

/** Clear cached notes (tests only). */
export function resetReviewStoreForTests(): void {
  entries.clear()
}

export function getReviewSnapshot(identity: ReviewIdentity): ReviewStoreSnapshot {
  return entryFor(identity).snapshot
}

export function subscribeReview(identity: ReviewIdentity, listener: () => void): () => void {
  const entry = entryFor(identity)
  entry.listeners.add(listener)
  return () => {
    entry.listeners.delete(listener)
  }
}

/** Load one worktree's review threads once, or force a refresh. */
export function ensureReviewLoaded(
  identity: ReviewIdentity,
  options: LoadReviewOptions = {},
): Promise<void> {
  const entry = entryFor(identity)
  if (entry.inFlight !== null) return entry.inFlight
  if (options.force !== true && entry.snapshot.loaded) return Promise.resolve()
  const pending = (async () => {
    setSnapshot(identity, { ...entryFor(identity).snapshot, loading: true, error: null })
    try {
      const result = await reviewApi.listReview(identity.hostId, identity.worktreeId)
      const current = entryFor(identity).snapshot
      setSnapshot(identity, {
        ...current,
        threads: result.threads,
        views: result.views,
        loading: false,
        loaded: true,
        error: null,
      })
    } catch (cause) {
      const current = entryFor(identity).snapshot
      setSnapshot(identity, {
        ...current,
        loading: false,
        error: errorMessage(cause),
      })
      throw cause
    } finally {
      entryFor(identity).inFlight = null
    }
  })()
  entry.inFlight = pending
  return pending
}

export function refreshReviewNotes(identity: ReviewIdentity): Promise<void> {
  return ensureReviewLoaded(identity, { force: true })
}

export function useReviewSnapshot(identity: ReviewIdentity | null | undefined): ReviewStoreSnapshot {
  const hostId = identity?.hostId ?? ''
  const worktreeId = identity?.worktreeId ?? ''
  const active = hostId !== '' && worktreeId !== ''
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!active) return () => undefined
      return subscribeReview({ hostId, worktreeId }, listener)
    },
    [active, hostId, worktreeId],
  )
  const getSnapshot = useCallback(
    () => (active ? entryFor({ hostId, worktreeId }).snapshot : EMPTY_SNAPSHOT),
    [active, hostId, worktreeId],
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useEffect(() => {
    if (!active) return
    void ensureReviewLoaded({ hostId, worktreeId }).catch(() => undefined)
  }, [active, hostId, worktreeId])
  return snapshot
}

export async function createReviewThread(
  identity: ReviewIdentity,
  input: CreateReviewThreadInput,
): Promise<ReviewThread> {
  const thread = await reviewApi.createReviewThread(identity.hostId, identity.worktreeId, input)
  const entry = entryFor(identity)
  setSnapshot(identity, replaceThreadInSnapshot(entry.snapshot, thread))
  return thread
}

export async function addReviewComment(
  identity: ReviewIdentity,
  threadId: string,
  body: string,
): Promise<ReviewThread> {
  const thread = await reviewApi.addReviewComment(identity.hostId, identity.worktreeId, threadId, body)
  setSnapshot(identity, replaceThreadInSnapshot(entryFor(identity).snapshot, thread))
  return thread
}

export async function updateReviewComment(
  identity: ReviewIdentity,
  threadId: string,
  commentId: string,
  body: string,
): Promise<ReviewThread> {
  const thread = await reviewApi.updateReviewComment(
    identity.hostId,
    identity.worktreeId,
    threadId,
    commentId,
    body,
  )
  setSnapshot(identity, replaceThreadInSnapshot(entryFor(identity).snapshot, thread))
  return thread
}

export async function deleteReviewThread(
  identity: ReviewIdentity,
  threadId: string,
): Promise<void> {
  await reviewApi.deleteReviewThread(identity.hostId, identity.worktreeId, threadId)
  const entry = entryFor(identity)
  setSnapshot(identity, {
    ...entry.snapshot,
    threads: entry.snapshot.threads.filter((thread) => thread.id !== threadId),
  })
}

export async function resolveReviewThread(
  identity: ReviewIdentity,
  threadId: string,
  resolved: boolean,
): Promise<ReviewThread> {
  const thread = await reviewApi.setReviewThreadResolved(
    identity.hostId,
    identity.worktreeId,
    threadId,
    resolved,
  )
  setSnapshot(identity, replaceThreadInSnapshot(entryFor(identity).snapshot, thread))
  return thread
}

export async function markReviewCommentsSent(
  identity: ReviewIdentity,
  commentIds: readonly string[],
  sessionId: string,
  label: string,
): Promise<ReviewThread[]> {
  if (commentIds.length === 0) return []
  const threads = await reviewApi.markReviewCommentsSent(
    identity.hostId,
    identity.worktreeId,
    [...commentIds],
    sessionId,
    label,
  )
  let snapshot = entryFor(identity).snapshot
  for (const thread of threads) snapshot = replaceThreadInSnapshot(snapshot, thread)
  setSnapshot(identity, snapshot)
  return threads
}

export async function setReviewFileViewed(
  identity: ReviewIdentity,
  filePath: string,
  diffHash: string,
  viewed: boolean,
): Promise<ReviewFileView[]> {
  const views = await reviewApi.setReviewFileViewed(
    identity.hostId,
    identity.worktreeId,
    filePath,
    diffHash,
    viewed,
  )
  const entry = entryFor(identity)
  setSnapshot(identity, { ...entry.snapshot, views })
  return views
}
