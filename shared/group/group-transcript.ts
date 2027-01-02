import type { BotGroupMember, BotGroupPost, BotGroupTurn } from '@shared/client/types/group'
import { structuralValuesEqual } from './structural-equal'

export interface GroupOptimisticAttachment {
  id: string
  name: string
  mime: string
  previewUrl: string | null
}

export interface GroupOptimisticPost {
  id: string
  text: string
  createdAt: string
  attachments?: readonly GroupOptimisticAttachment[]
  attachmentIds?: readonly string[]
  state?: 'sending' | 'failed'
  error?: string
}

export interface GroupTranscriptMeta {
  groupId: string
  revision?: number
  membersKey: string
}

export interface GroupTranscriptState {
  groupId: string | null
  revision: number
  membersKey: string
  posts: BotGroupPost[]
  hasEarlier: boolean
  beforeSequence?: number
  optimistic: GroupOptimisticPost[]
  loadingEarlier: boolean
  earlierError: string | null
  /** True once at least one older page was merged below the latest page. */
  earlierLoaded: boolean
}

export type GroupTranscriptAction =
  | { type: 'reset'; groupId: string | null }
  | {
      type: 'recent'
      meta: GroupTranscriptMeta
      posts: BotGroupPost[]
      hasEarlier: boolean
      beforeSequence?: number
    }
  | { type: 'earlier-start'; meta: GroupTranscriptMeta; cursor: number }
  | {
      type: 'earlier'
      meta: GroupTranscriptMeta
      cursor: number
      posts: BotGroupPost[]
      hasEarlier: boolean
      beforeSequence?: number
    }
  | { type: 'earlier-error'; meta: GroupTranscriptMeta; cursor: number; error: string }
  | { type: 'merge'; meta: GroupTranscriptMeta; posts: BotGroupPost[] }
  | { type: 'optimistic-add'; post: GroupOptimisticPost }
  | { type: 'optimistic-update'; id: string; patch: Partial<GroupOptimisticPost> }
  | { type: 'optimistic-remove'; id: string }

/** Identity of a room's membership; a change voids loaded older pages. */
export function groupMembersKey(members: readonly BotGroupMember[]): string {
  return members
    .map((member) => `${member.id}:${member.botHostId}:${member.botId}:${member.sessionId ?? ''}`)
    .join('|')
}

export function emptyGroupTranscript(groupId: string | null = null): GroupTranscriptState {
  return {
    groupId,
    revision: 0,
    membersKey: '',
    posts: [],
    hasEarlier: false,
    optimistic: [],
    loadingEarlier: false,
    earlierError: null,
    earlierLoaded: false,
  }
}

function metaRevision(meta: GroupTranscriptMeta): number | undefined {
  return typeof meta.revision === 'number' && Number.isFinite(meta.revision)
    ? meta.revision
    : undefined
}

function isStaleRevision(current: number, meta: GroupTranscriptMeta): boolean {
  const revision = metaRevision(meta)
  return revision !== undefined && revision < current
}

function reuseTurns(previous: readonly BotGroupTurn[], next: readonly BotGroupTurn[]): BotGroupTurn[] {
  if (previous.length === 0) return next as BotGroupTurn[]
  const previousById = new Map(previous.map((turn) => [turn.id, turn]))
  let changed = previous.length !== next.length
  const merged = next.map((turn, index) => {
    const old = previousById.get(turn.id)
    if (old !== undefined && structuralValuesEqual(old, turn)) {
      if (previous[index] !== old) changed = true
      return old
    }
    changed = true
    return turn
  })
  return changed ? merged : (previous as BotGroupTurn[])
}

function reusePost(previous: BotGroupPost, next: BotGroupPost): BotGroupPost {
  if (structuralValuesEqual(previous, next)) return previous
  const turns = reuseTurns(previous.turns, next.turns)
  const attachments = structuralValuesEqual(previous.attachments, next.attachments)
    ? previous.attachments
    : next.attachments
  const receipts = structuralValuesEqual(previous.receipts, next.receipts)
    ? previous.receipts
    : next.receipts
  return { ...next, turns, attachments, receipts }
}

function sortPosts(posts: BotGroupPost[]): BotGroupPost[] {
  return posts.sort((left, right) => (
    left.seq !== right.seq ? left.seq - right.seq : left.id.localeCompare(right.id)
  ))
}

/**
 * Upserts incoming posts into the loaded transcript while preserving order and
 * reusing unchanged post/turn object references. Returns `current` itself when
 * nothing changed.
 */
function upsertPosts(
  current: readonly BotGroupPost[],
  incoming: readonly BotGroupPost[],
): BotGroupPost[] {
  if (incoming.length === 0) return current as BotGroupPost[]
  const currentById = new Map(current.map((post) => [post.id, post]))
  let changed = false
  const merged = incoming.map((post) => {
    const previous = currentById.get(post.id)
    if (previous === undefined) {
      changed = true
      return post
    }
    const next = reusePost(previous, post)
    if (next !== previous) changed = true
    return next
  })
  if (!changed && incoming.every((post) => currentById.has(post.id))) {
    return current as BotGroupPost[]
  }
  const byId = new Map(current.map((post) => [post.id, post]))
  for (const post of merged) byId.set(post.id, post)
  return sortPosts([...byId.values()])
}

function prependPosts(
  current: readonly BotGroupPost[],
  incoming: readonly BotGroupPost[],
): BotGroupPost[] {
  if (incoming.length === 0) return current as BotGroupPost[]
  const currentById = new Map(current.map((post) => [post.id, post]))
  const merged = incoming.map((post) => {
    const existing = currentById.get(post.id)
    return existing === undefined ? post : reusePost(existing, post)
  })
  return sortPosts([...current, ...merged])
}

function currentBeforeSequence(posts: readonly BotGroupPost[], fallback?: number): number | undefined {
  return posts[0]?.seq ?? fallback
}

function sortedPosts(posts: readonly BotGroupPost[]): BotGroupPost[] {
  return sortPosts([...posts])
}

/**
 * A latest page joins the loaded window only when it overlaps or is directly
 * adjacent at the high end (`incoming[0].seq <= currentMaxSeq + 1`) without
 * leaving a hole at the low end. Room post sequences are allocated as max+1
 * and posts are never deleted individually, so overlapping/adjacent pages
 * form one contiguous `seq` interval. A page that jumped past the window must
 * not be merged (otherwise the missing middle can never be loaded by the
 * Load-earlier cursor, which starts at `posts[0].seq`).
 */
export function latestPageJoinsWindow(current: readonly BotGroupPost[], incoming: readonly BotGroupPost[]): boolean {
  if (current.length === 0 || incoming.length === 0) return true
  const currentFirst = current[0]!.seq
  const currentLast = current[current.length - 1]!.seq
  const incomingFirst = incoming[0]!.seq
  const incomingLast = incoming[incoming.length - 1]!.seq
  return incomingFirst <= currentLast + 1 && incomingLast >= currentFirst - 1
}

/** An older page must end at cursor-1 and stay contiguous so it cannot leave a hole. */
function olderPageJoinsCursor(posts: readonly BotGroupPost[], cursor: number): boolean {
  if (posts.length === 0) return true
  if (posts[posts.length - 1]!.seq !== cursor - 1) return false
  for (let index = 1; index < posts.length; index += 1) {
    if (posts[index]!.seq !== posts[index - 1]!.seq + 1) return false
  }
  return true
}

/** Replace the loaded window with a new latest page (no implicit gaps). */
function adoptLatestPage(
  state: GroupTranscriptState,
  revision: number,
  membersKey: string,
  posts: BotGroupPost[],
  hasEarlier: boolean,
  beforeSequence: number | undefined,
): GroupTranscriptState {
  const { beforeSequence: _previousBeforeSequence, ...rest } = state
  const changed = posts !== state.posts ||
    state.revision !== revision ||
    state.membersKey !== membersKey ||
    state.hasEarlier !== hasEarlier ||
    state.beforeSequence !== beforeSequence ||
    state.loadingEarlier ||
    state.earlierError !== null ||
    state.earlierLoaded
  if (!changed) return state
  return {
    ...rest,
    revision,
    membersKey,
    posts,
    hasEarlier,
    ...(beforeSequence === undefined ? {} : { beforeSequence }),
    loadingEarlier: false,
    earlierError: null,
    earlierLoaded: false,
  }
}

/**
 * Shared room transcript reducer (desktop and future mobile). Mirrors the
 * Orca group transcript behavior: a latest page joins the loaded window when
 * it overlaps, membership changes reset older pages, stale revisions and
 * earlier pages are rejected, and unchanged posts keep their references.
 */
export function reduceGroupTranscript(
  state: GroupTranscriptState,
  action: GroupTranscriptAction,
): GroupTranscriptState {
  switch (action.type) {
    case 'reset':
      return emptyGroupTranscript(action.groupId)
    case 'merge': {
      if (state.groupId !== action.meta.groupId) return state
      if (isStaleRevision(state.revision, action.meta)) return state
      if (state.membersKey !== action.meta.membersKey) return state
      // Merge only refreshes already-loaded posts; inserting an arbitrary
      // out-of-window post could reintroduce a hole in the loaded interval.
      const existing = new Set(state.posts.map((post) => post.id))
      const updates = action.posts.filter((post) => existing.has(post.id))
      const posts = upsertPosts(state.posts, updates)
      const revision = metaRevision(action.meta) ?? state.revision
      if (posts === state.posts && state.revision === revision) return state
      const beforeSequence = currentBeforeSequence(posts, state.beforeSequence)
      return {
        ...state,
        revision,
        posts,
        ...(beforeSequence === undefined ? {} : { beforeSequence }),
      }
    }
    case 'optimistic-add':
      return { ...state, optimistic: [...state.optimistic, action.post] }
    case 'optimistic-update':
      return {
        ...state,
        optimistic: state.optimistic.map((post) => (
          post.id === action.id ? { ...post, ...action.patch } : post
        )),
      }
    case 'optimistic-remove':
      return {
        ...state,
        optimistic: state.optimistic.filter((post) => post.id !== action.id),
      }
    case 'earlier-start': {
      if (state.groupId !== action.meta.groupId || isStaleRevision(state.revision, action.meta)) {
        return state
      }
      if (state.membersKey !== action.meta.membersKey) return state
      return { ...state, loadingEarlier: true, earlierError: null }
    }
    case 'earlier-error': {
      if (state.groupId !== action.meta.groupId) return state
      if (state.loadingEarlier === false && state.posts[0]?.seq !== action.cursor) return state
      return { ...state, loadingEarlier: false, earlierError: action.error }
    }
    case 'earlier': {
      if (state.groupId !== action.meta.groupId) return state
      const sortedOlder = sortedPosts(action.posts)
      const rejected = isStaleRevision(state.revision, action.meta) ||
        state.membersKey !== action.meta.membersKey ||
        state.posts[0]?.seq !== action.cursor ||
        action.posts.some((post) => post.seq >= action.cursor) ||
        !olderPageJoinsCursor(sortedOlder, action.cursor)
      if (rejected) {
        return state.loadingEarlier ? { ...state, loadingEarlier: false } : state
      }
      const posts = prependPosts(state.posts, sortedOlder)
      const beforeSequence = currentBeforeSequence(posts, state.beforeSequence)
      if (
        posts === state.posts &&
        state.hasEarlier === action.hasEarlier &&
        state.beforeSequence === beforeSequence &&
        state.loadingEarlier === false &&
        state.earlierError === null &&
        state.earlierLoaded
      ) {
        return state
      }
      return {
        ...state,
        posts,
        hasEarlier: action.hasEarlier,
        ...(beforeSequence === undefined ? {} : { beforeSequence }),
        loadingEarlier: false,
        earlierError: null,
        earlierLoaded: true,
      }
    }
    case 'recent': {
      const revision = metaRevision(action.meta) ?? state.revision
      if (state.groupId === action.meta.groupId && isStaleRevision(state.revision, action.meta)) {
        return state
      }
      if (state.groupId !== action.meta.groupId) {
        return {
          groupId: action.meta.groupId,
          revision,
          membersKey: action.meta.membersKey,
          posts: [...action.posts].sort((left, right) => (
            left.seq !== right.seq ? left.seq - right.seq : left.id.localeCompare(right.id)
          )),
          hasEarlier: action.hasEarlier,
          ...(action.beforeSequence === undefined
            ? {}
            : { beforeSequence: action.beforeSequence }),
          optimistic: [],
          loadingEarlier: false,
          earlierError: null,
          earlierLoaded: false,
        }
      }
      const membersKey = action.meta.membersKey
      const memberChanged = state.membersKey !== '' && membersKey !== '' &&
        state.membersKey !== membersKey
      if (memberChanged) {
        const posts = sortedPosts(action.posts)
        return adoptLatestPage(
          state, revision, membersKey, posts, action.hasEarlier,
          action.beforeSequence ?? posts[0]?.seq,
        )
      }
      const firstLoad = state.posts.length === 0
      const sortedIncoming = action.posts.length === 0 ? [] : sortedPosts(action.posts)
      // A latest page that does not join the loaded window (for example after
      // a disconnect during which more than one page of posts arrived) must
      // not be upserted beside older history: that would leave a permanent
      // middle hole Load earlier (cursor = posts[0].seq) can never fill. Adopt
      // the latest page instead for first loads and non-joining bursts; the
      // user can load earlier pages again from a contiguous cursor.
      const adoptLatest = firstLoad ||
        (sortedIncoming.length > 0 && !latestPageJoinsWindow(state.posts, sortedIncoming))
      if (adoptLatest) {
        const posts = sortedIncoming.length === 0 ? state.posts : sortedIncoming
        return adoptLatestPage(
          state, revision, membersKey, posts, action.hasEarlier,
          action.beforeSequence ?? posts[0]?.seq,
        )
      }
      // Overlapping or adjacent latest pages keep loaded earlier history,
      // unchanged references and the existing Load-earlier frontier.
      const changedMembers = state.membersKey !== membersKey
      const posts = sortedIncoming.length === 0
        ? state.posts
        : upsertPosts(state.posts, action.posts)
      const beforeSequence = currentBeforeSequence(posts, state.beforeSequence)
      const hasEarlier = state.hasEarlier
      if (
        posts === state.posts &&
        state.revision === revision &&
        !changedMembers &&
        state.loadingEarlier === false &&
        state.earlierError === null &&
        state.beforeSequence === beforeSequence &&
        state.hasEarlier === hasEarlier
      ) {
        return state
      }
      return {
        ...state,
        revision,
        membersKey,
        posts,
        hasEarlier,
        ...(beforeSequence === undefined ? {} : { beforeSequence }),
        loadingEarlier: false,
        earlierError: null,
      }
    }
  }
}
