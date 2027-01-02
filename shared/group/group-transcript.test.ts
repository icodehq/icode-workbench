import { describe, expect, it } from 'vitest'

import type { BotGroupMember, BotGroupPost, BotGroupTurn } from '@shared/client/types/group'
import {
  emptyGroupTranscript,
  groupMembersKey,
  reduceGroupTranscript,
  type GroupTranscriptMeta,
  type GroupTranscriptState,
} from './group-transcript'

const STAMP = '2026-12-01T10:00:00.000Z'

function turn(id: string, overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    id, postId: 'gpost_1', groupId: 'grp_1', memberId: 'gmem_nova',
    memberName: 'Nova', memberRole: 'Coordinator', avatarShape: 'orb', avatarColor: 'ink',
    depth: 0, attempt: 1, status: 'completed', triggerKind: 'mention',
    replyText: `Reply ${id}`, createdAt: STAMP, updatedAt: STAMP,
    ...overrides,
  }
}

function post(seq: number, turns: BotGroupTurn[] = [turn(`gturn_${seq}`)]): BotGroupPost {
  return {
    id: `gpost_${seq}`, groupId: 'grp_1', seq, text: `Post ${seq}`,
    attachments: [], createdAt: STAMP, turns, receipts: [],
  }
}

const member: BotGroupMember = {
  id: 'gmem_nova', botHostId: 'hst_1', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
  avatarShape: 'orb', avatarColor: 'ink', hostName: 'Dev', hostOnline: true,
  presence: 'idle', joinedAt: STAMP,
}

const meta: GroupTranscriptMeta = {
  groupId: 'grp_1', revision: 1, membersKey: groupMembersKey([member]),
}

function recent(
  state: GroupTranscriptState,
  posts: BotGroupPost[],
  options: {
    hasEarlier?: boolean
    beforeSequence?: number
    meta?: Partial<GroupTranscriptMeta>
  } = {},
): GroupTranscriptState {
  return reduceGroupTranscript(state, {
    type: 'recent',
    meta: { ...meta, ...options.meta },
    posts,
    hasEarlier: options.hasEarlier ?? false,
    beforeSequence: options.beforeSequence ?? posts[0]?.seq,
  })
}

describe('reduceGroupTranscript', () => {
  it('adopts the latest page on first load and reuses references on no-op refreshes', () => {
    const posts = [post(1), post(2)]
    const loaded = recent(emptyGroupTranscript('grp_1'), posts, { hasEarlier: true })
    expect(loaded.posts).toEqual(posts)
    expect(loaded.hasEarlier).toBe(true)

    const refresh = recent(loaded, [post(1), post(2)], { hasEarlier: true })
    expect(refresh).toBe(loaded)
    expect(refresh.posts[0]).toBe(loaded.posts[0])
    expect(refresh.posts[1]).toBe(loaded.posts[1])
  })

  it('keeps loaded earlier pages when the latest page joins them and preserves unchanged turn refs', () => {
    const first = post(1)
    const secondTurn = turn('gturn_2')
    const second = post(2, [secondTurn])
    let state = recent(emptyGroupTranscript('grp_1'), [first, second], { hasEarlier: true })
    const keptFirst = state.posts[0]!
    const keptTurn = state.posts[0]!.turns[0]!

    // Older page was loaded separately.
    state = reduceGroupTranscript(state, {
      type: 'earlier', meta, cursor: 1, posts: [post(0)], hasEarlier: false, beforeSequence: 0,
    })
    expect(state.posts.map((entry) => entry.seq)).toEqual([0, 1, 2])

    // Latest page overlaps seq 2 and adds seq 3; seq 2's turn is unchanged.
    const nextSecond = post(2, [turn('gturn_2', { status: 'running', replyText: '' })])
    const third = post(3)
    const merged = recent(state, [nextSecond, third], { hasEarlier: true })
    expect(merged.posts.map((entry) => entry.seq)).toEqual([0, 1, 2, 3])
    expect(merged.posts[1]).toBe(keptFirst)
    expect(merged.posts[1]!.turns[0]).toBe(keptTurn)
    expect(merged.posts[2]!.id).toBe('gpost_2')
    expect(merged.posts[2]!.turns[0]!.status).toBe('running')
    expect(merged.hasEarlier).toBe(false)
  })

  it('reuses unchanged turn objects inside a changed post', () => {
    const kept = turn('gturn_a')
    const changed = turn('gturn_b', { replyText: 'old' })
    const initial = recent(emptyGroupTranscript('grp_1'), [post(1, [kept, changed])])
    const next = recent(initial, [post(1, [turn('gturn_a'), turn('gturn_b', { replyText: 'new' })])])
    expect(next.posts[0]!.turns[0]).toBe(initial.posts[0]!.turns[0])
    expect(next.posts[0]!.turns[1]).not.toBe(initial.posts[0]!.turns[1])
    expect(next.posts[0]!.turns[1]!.replyText).toBe('new')
  })

  it('keeps loaded history when a burst of new posts moves the latest page past it', () => {
    const state = recent(emptyGroupTranscript('grp_1'), [post(1), post(2)], { hasEarlier: true })
    const kept = state.posts[0]!
    const merged = recent(state, [post(20), post(21)], { hasEarlier: true })
    expect(merged.posts.map((entry) => entry.seq)).toEqual([1, 2, 20, 21])
    expect(merged.posts[0]).toBe(kept)
    expect(merged.hasEarlier).toBe(true)
    expect(merged.beforeSequence).toBe(1)
  })

  it('merges refreshed earlier pages in place and preserves unchanged references', () => {
    const firstTurn = turn('gturn_1')
    const first = post(1, [firstTurn])
    const second = post(2)
    let state = recent(emptyGroupTranscript('grp_1'), [second], { hasEarlier: true, beforeSequence: 2 })
    state = reduceGroupTranscript(state, {
      type: 'earlier', meta, cursor: 2, posts: [first], hasEarlier: true, beforeSequence: 1,
    })
    expect(state.earlierLoaded).toBe(true)
    const keptFirst = state.posts[0]!
    const keptSecond = state.posts[1]!

    // A refreshed older page updates only the changed turn; the unchanged post
    // and turn keep their identity, and no loaded history is reset.
    const runningTurn = turn('gturn_1', { status: 'running', replyText: '' })
    const merged = reduceGroupTranscript(state, {
      type: 'merge', meta,
      posts: [post(1, [runningTurn]), post(2)],
    })
    expect(merged.posts.map((entry) => entry.seq)).toEqual([1, 2])
    expect(merged.posts[0]).not.toBe(keptFirst)
    expect(merged.posts[0]!.turns[0]).toBe(runningTurn)
    expect(merged.posts[1]).toBe(keptSecond)
    expect(merged.earlierLoaded).toBe(true)

    // Merging an identical page returns the same state.
    const again = reduceGroupTranscript(merged, {
      type: 'merge', meta,
      posts: [post(1, [runningTurn]), post(2)],
    })
    expect(again).toBe(merged)
    expect(again.posts[0]).toBe(merged.posts[0])

    // Stale revisions and changed membership are ignored.
    expect(reduceGroupTranscript(merged, {
      type: 'merge', meta: { ...meta, revision: 0 }, posts: [post(1)],
    })).toBe(merged)
    expect(reduceGroupTranscript(merged, {
      type: 'merge', meta: { ...meta, membersKey: groupMembersKey([{ ...member, sessionId: 'ses_other' }]) },
      posts: [post(1)],
    })).toBe(merged)
  })

  it('prepends earlier pages, rejects stale cursors, membership changes and revisions', () => {
    let state = recent(emptyGroupTranscript('grp_1'), [post(5), post(6)], {
      hasEarlier: true, beforeSequence: 5,
    })
    const resolved = state.posts[1]!
    state = reduceGroupTranscript(state, { type: 'earlier-start', meta, cursor: 5 })
    expect(state.loadingEarlier).toBe(true)

    // Wrong cursor is rejected.
    const wrong = reduceGroupTranscript(state, {
      type: 'earlier', meta, cursor: 4, posts: [post(3)], hasEarlier: false, beforeSequence: 3,
    })
    expect(wrong.posts).toBe(state.posts)

    // Membership changed while loading is rejected.
    const otherMember = { ...member, sessionId: 'ses_other' }
    const memberMeta = { ...meta, membersKey: groupMembersKey([otherMember]) }
    const memberRejected = reduceGroupTranscript(state, {
      type: 'earlier', meta: memberMeta, cursor: 5, posts: [post(3)], hasEarlier: false, beforeSequence: 3,
    })
    expect(memberRejected.posts).toBe(state.posts)

    // Older revision is rejected.
    const stale = reduceGroupTranscript(state, {
      type: 'earlier', meta: { ...meta, revision: 0 }, cursor: 5,
      posts: [post(3)], hasEarlier: false, beforeSequence: 3,
    })
    expect(stale.posts).toBe(state.posts)

    const prepended = reduceGroupTranscript(state, {
      type: 'earlier', meta, cursor: 5, posts: [post(3), post(4)], hasEarlier: true, beforeSequence: 3,
    })
    expect(prepended.posts.map((entry) => entry.seq)).toEqual([3, 4, 5, 6])
    expect(prepended.posts[3]).toBe(resolved)
    expect(prepended.hasEarlier).toBe(true)
    expect(prepended.beforeSequence).toBe(3)
    expect(prepended.loadingEarlier).toBe(false)
    expect(prepended.earlierLoaded).toBe(true)
  })

  it('sets an earlier error without dropping loaded posts', () => {
    const state = recent(emptyGroupTranscript('grp_1'), [post(5)], { hasEarlier: true, beforeSequence: 5 })
    const loading = reduceGroupTranscript(state, { type: 'earlier-start', meta, cursor: 5 })
    const failed = reduceGroupTranscript(loading, {
      type: 'earlier-error', meta, cursor: 5, error: 'Network down',
    })
    expect(failed.earlierError).toBe('Network down')
    expect(failed.loadingEarlier).toBe(false)
    expect(failed.posts).toBe(state.posts)
  })

  it('voids older pages on a member change and rejects stale recent revisions', () => {
    const state = recent(emptyGroupTranscript('grp_1'), [post(1), post(2)], {
      hasEarlier: true, beforeSequence: 1,
    })
    const changedMember = { ...member, sessionId: 'ses_new' }
    const nextMeta = { ...meta, revision: 2, membersKey: groupMembersKey([changedMember]) }
    const reset = reduceGroupTranscript(state, {
      type: 'recent', meta: nextMeta, posts: [post(30)], hasEarlier: true, beforeSequence: 30,
    })
    expect(reset.posts.map((entry) => entry.seq)).toEqual([30])
    expect(reset.membersKey).toBe(nextMeta.membersKey)
    expect(reset.hasEarlier).toBe(true)

    const stale = reduceGroupTranscript(reset, {
      type: 'recent', meta: { ...meta, revision: 1, membersKey: nextMeta.membersKey },
      posts: [post(1)], hasEarlier: true,
    })
    expect(stale).toBe(reset)
  })

  it('tracks optimistic posts separately from server pages', () => {
    let state = recent(emptyGroupTranscript('grp_1'), [post(1)])
    state = reduceGroupTranscript(state, {
      type: 'optimistic-add',
      post: { id: 'temp_1', text: 'Sending', createdAt: STAMP, state: 'sending' },
    })
    expect(state.optimistic).toHaveLength(1)
    state = reduceGroupTranscript(state, {
      type: 'optimistic-update', id: 'temp_1', patch: { state: 'failed', error: 'Network down' },
    })
    expect(state.optimistic[0]).toMatchObject({ state: 'failed', error: 'Network down' })

    const sent = recent(state, [post(1), post(2)])
    expect(sent.optimistic).toHaveLength(1)
    expect(sent.posts.map((entry) => entry.seq)).toEqual([1, 2])
    const cleared = reduceGroupTranscript(sent, { type: 'optimistic-remove', id: 'temp_1' })
    expect(cleared.optimistic).toEqual([])
    expect(cleared.posts).toBe(sent.posts)
  })

  it('resets optimistic posts when switching rooms', () => {
    let state = recent(emptyGroupTranscript('grp_1'), [post(1)])
    state = reduceGroupTranscript(state, {
      type: 'optimistic-add',
      post: { id: 'temp_1', text: 'Sending', createdAt: STAMP },
    })
    const other = reduceGroupTranscript(state, {
      type: 'recent',
      meta: { groupId: 'grp_2', revision: 1, membersKey: meta.membersKey },
      posts: [],
      hasEarlier: false,
    })
    expect(other.groupId).toBe('grp_2')
    expect(other.optimistic).toEqual([])
  })
})
