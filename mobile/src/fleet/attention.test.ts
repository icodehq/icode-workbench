import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '../transport/tree'
import { attentionReason, relativeAge } from './attention'

const NOW = Date.parse('2026-12-19T12:00:00.000Z')

function session(patch: Partial<SessionSummary>): SessionSummary {
  return {
    id: 'ses_1',
    worktreeId: 'wt_1',
    title: 'Session',
    kind: 'chat',
    harness: 'claude',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    attentionAcked: false,
    updatedAt: new Date(NOW).toISOString(),
    activity: { state: 'idle', unread: false, outcome: null, attentionKind: null, since: NOW },
    ...patch,
  }
}

describe('mobile attention rules', () => {
  it('raises waiting permission and question attention as non-dismissible', () => {
    const permission = attentionReason(session({
      activity: { state: 'waiting', unread: true, outcome: null, attentionKind: 'permission', since: NOW - 120_000 },
    }))
    expect(permission).toMatchObject({
      label: 'Needs permission', tone: 'warning', priority: 1, dismissible: false, at: NOW - 120_000,
    })
    const question = attentionReason(session({
      activity: { state: 'waiting', unread: true, outcome: null, attentionKind: 'question', since: NOW - 60_000 },
    }))
    expect(question).toMatchObject({ label: 'Needs an answer', dismissible: false })
  })

  it('raises unread finished attention and suppresses acknowledged failures', () => {
    const finished = attentionReason(session({
      activity: { state: 'idle', unread: true, outcome: 'completed', attentionKind: null, since: NOW - 30_000 },
    }))
    expect(finished).toMatchObject({ label: 'Finished', tone: 'success', priority: 3, dismissible: false })

    const failed = session({
      state: 'failed',
      exitCode: 1,
      exitedAt: new Date(NOW - 300_000).toISOString(),
      activity: { state: 'idle', unread: false, outcome: null, attentionKind: null, since: NOW - 300_000 },
    })
    expect(attentionReason(failed)).toMatchObject({
      label: 'Failed', tone: 'danger', priority: 0, dismissible: true, at: NOW - 300_000,
    })
    expect(attentionReason({ ...failed, attentionAcked: true })).toBeNull()
  })

  it('ignores shell sessions, signal exits, requested stops, and plain exits', () => {
    expect(attentionReason(session({ harness: 'shell', state: 'failed' }))).toBeNull()
    const exited = (exitCode: number, exitRequested = false) => session({
      state: 'exited', exitCode, exitRequested, exitedAt: new Date(NOW - 10_000).toISOString(),
    })
    expect(attentionReason(exited(129))).toBeNull()
    expect(attentionReason(exited(0))).toBeNull()
    expect(attentionReason(exited(2, true))).toBeNull()
    expect(attentionReason(exited(2))).toMatchObject({
      label: 'Stopped (exit 2)', tone: 'warning', priority: 4, dismissible: true,
    })
  })

  it('formats ages from real timestamps', () => {
    expect(relativeAge(NOW, NOW + 20_000)).toBe('now')
    expect(relativeAge(NOW, NOW + 120_000)).toBe('2m')
    expect(relativeAge(NOW, NOW + 3 * 3600_000)).toBe('3h')
    expect(relativeAge(NOW, NOW + 2 * 86400_000)).toBe('2d')
  })
})
