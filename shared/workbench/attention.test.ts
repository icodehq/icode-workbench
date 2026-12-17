import { describe, expect, it } from 'vitest'
import type { Host } from '@shared/client/types/host'
import type { ActivitySummary, Session } from '@shared/client/types/session'
import {
  attentionReason,
  buildAttentionItems,
  relativeAge,
} from '@shared/workbench/attention'

const host: Host = {
  id: 'hst_1',
  name: 'dev',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '1',
  revoked: false,
  lastSeenAt: null,
}

function activity(patch: Partial<ActivitySummary> = {}): ActivitySummary {
  return {
    state: 'idle',
    toolName: null,
    unread: false,
    outcome: null,
    since: 1_000,
    source: 'hook',
    prompt: null,
    message: null,
    attentionKind: null,
    subagents: [],
    ...patch,
  }
}

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 'ses_1',
    worktreeId: 'wt_1',
    title: 'Fix auth flow',
    harness: 'claude',
    providerId: 'prv_1',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    activity: activity(),
    ...patch,
  }
}

describe('attention reasons', () => {
  it('never raises attention for shell terminals', () => {
    expect(attentionReason(session({ harness: 'shell', state: 'failed' }))).toBeNull()
    expect(attentionReason(session({
      harness: 'shell', state: 'exited', exitCode: 2,
    }))).toBeNull()
    expect(attentionReason(session({
      harness: 'shell', state: 'live',
      activity: activity({ state: 'waiting', unread: true }),
    }))).toBeNull()
  })

  it('labels a permission prompt', () => {
    expect(attentionReason(session({
      activity: activity({ state: 'waiting', attentionKind: 'permission' }),
    }))).toMatchObject({ label: 'Needs permission', tone: 'warning' })
  })

  it('labels a question and plain waiting', () => {
    expect(attentionReason(session({
      activity: activity({ state: 'waiting', attentionKind: 'question' }),
    }))?.label).toBe('Needs an answer')
    expect(attentionReason(session({
      activity: activity({ state: 'waiting' }),
    }))?.label).toBe('Waiting for you')
  })

  it('puts failure above an unread turn', () => {
    expect(attentionReason(session({
      state: 'failed',
      activity: activity({ unread: true, outcome: 'completed' }),
    }))).toMatchObject({ label: 'Failed', tone: 'danger', priority: 0 })
  })

  it('labels a finished unread turn', () => {
    expect(attentionReason(session({
      activity: activity({ unread: true, outcome: 'completed' }),
    }))).toMatchObject({ label: 'Finished', tone: 'success' })
    expect(attentionReason(session({
      activity: activity({ unread: true, outcome: 'failed' }),
    }))).toMatchObject({ label: 'Finished with errors', tone: 'danger' })
  })

  it('labels an unrequested non-zero exit', () => {
    expect(attentionReason(session({
      state: 'exited',
      exitCode: 2,
      activity: activity(),
    }))).toMatchObject({ label: 'Stopped (exit 2)', tone: 'warning', dismissible: true })
    expect(attentionReason(session({
      state: 'exited',
      exitCode: 0,
      activity: activity(),
    }))).toBeNull()
  })

  it('ignores signal exits such as SIGHUP from a shutdown', () => {
    expect(attentionReason(session({
      state: 'exited',
      exitCode: 129,
      activity: activity(),
    }))).toBeNull()
    expect(attentionReason(session({
      state: 'exited',
      exitCode: 143,
      activity: activity(),
    }))).toBeNull()
  })

  it('ignores failures and exits that were acknowledged', () => {
    expect(attentionReason(session({
      state: 'failed',
      attentionAcked: true,
    }))).toBeNull()
    expect(attentionReason(session({
      state: 'exited',
      exitCode: 2,
      attentionAcked: true,
      activity: activity(),
    }))).toBeNull()
  })

  it('ages terminal attention by the exit time, not a synthetic clock', () => {
    const exited = session({
      id: 'ses_exited',
      state: 'exited',
      exitCode: 2,
      exitedAt: '2026-01-01T00:00:05Z',
      updatedAt: '2026-01-01T00:00:05Z',
      activity: activity({ state: 'unknown', since: 9_000_000_000 }),
    })
    const waiting = session({
      id: 'ses_wait',
      activity: activity({ state: 'waiting', since: 2_000 }),
    })
    const items = buildAttentionItems([host], { hst_1: [exited, waiting] })
    const exitedItem = items.find((item) => item.session.id === 'ses_exited')
    expect(exitedItem?.at).toBe(Date.parse('2026-01-01T00:00:05Z'))
  })

  it('ignores running work', () => {
    expect(attentionReason(session({
      activity: activity({ state: 'working' }),
    }))).toBeNull()
  })
})

describe('attention queue', () => {
  it('sorts waiting before finished, newest first, and skips offline hosts', () => {
    const offline: Host = { ...host, id: 'hst_off', online: false }
    const waiting = session({
      id: 'ses_wait',
      activity: activity({ state: 'waiting', since: 2_000 }),
    })
    const older = session({
      id: 'ses_old',
      activity: activity({ unread: true, outcome: 'completed', since: 1_000 }),
    })
    const newer = session({
      id: 'ses_new',
      activity: activity({ unread: true, outcome: 'completed', since: 3_000 }),
    })

    const items = buildAttentionItems(
      [host, offline],
      {
        hst_1: [older, waiting, newer],
        hst_off: [session({ id: 'ses_offline' })],
      },
    )

    expect(items.map((item) => item.session.id)).toEqual([
      'ses_wait',
      'ses_new',
      'ses_old',
    ])
  })

  it('ranks a failed finish above a clean finish regardless of age', () => {
    const clean = session({
      id: 'ses_clean',
      activity: activity({ unread: true, outcome: 'completed', since: 3_000 }),
    })
    const errored = session({
      id: 'ses_errored',
      activity: activity({ unread: true, outcome: 'failed', since: 1_000 }),
    })

    const items = buildAttentionItems([host], { hst_1: [clean, errored] })
    expect(items.map((item) => item.session.id)).toEqual(['ses_errored', 'ses_clean'])
  })
})

describe('relativeAge', () => {
  it('formats minutes, hours, and days', () => {
    const now = 10 * 24 * 60 * 60 * 1000
    expect(relativeAge(now - 10_000, now)).toBe('now')
    expect(relativeAge(now - 3 * 60_000, now)).toBe('3m')
    expect(relativeAge(now - 5 * 60 * 60_000, now)).toBe('5h')
    expect(relativeAge(now - 2 * 24 * 60 * 60_000, now)).toBe('2d')
    expect(relativeAge(0, now)).toBe('')
  })
})
