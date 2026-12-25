import { describe, expect, it } from 'vitest'
import type { Session } from '@shared/client/types/session'
import { deriveReviewTargets, pickDefaultReviewTarget, reviewHarnessLabel } from './review-targets'

function session(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    worktreeId: 'wt_1',
    title: `Session ${id}`,
    harness: 'claude',
    providerId: '',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function activity(state: 'idle' | 'working' | 'waiting' | 'unknown', since: number, attentionKind?: 'permission' | 'question'): NonNullable<Session['activity']> {
  return {
    state,
    toolName: null,
    unread: false,
    outcome: null,
    since,
    source: 'hook',
    prompt: null,
    message: null,
    attentionKind: attentionKind ?? null,
    subagents: [],
  }
}

describe('review targets', () => {
  it('keeps live agent sessions and skips shells and stopped sessions', () => {
    const targets = deriveReviewTargets([
      session('shell', { harness: 'shell' }),
      session('stopped', { state: 'exited' }),
      session('starting', { state: 'starting' }),
      session('live', { harness: 'codex' }),
    ])
    expect(targets.map((target) => target.session.id)).toEqual(['starting', 'live'])
    expect(targets[0]).toMatchObject({ sendable: false, status: 'starting' })
    expect(targets[1]).toMatchObject({ sendable: true, status: 'ready', harnessLabel: 'Codex' })
  })

  it('queues chat while working, blocks terminal while working and waiting', () => {
    const targets = deriveReviewTargets([
      session('chat-busy', { kind: 'chat', harness: 'claude', activity: activity('working', 100) }),
      session('terminal-busy', { activity: activity('working', 200) }),
      session('terminal-wait', {
        harness: 'opencode',
        activity: activity('waiting', 300, 'permission'),
      }),
      session('idle', { activity: activity('idle', 400) }),
    ])
    const byId = Object.fromEntries(targets.map((target) => [target.session.id, target]))
    expect(byId['chat-busy']).toMatchObject({ kind: 'chat', status: 'queued', sendable: true })
    expect(byId['terminal-busy']).toMatchObject({ kind: 'terminal', status: 'busy', sendable: false })
    expect(byId['terminal-wait']).toMatchObject({
      status: 'needs-input',
      sendable: false,
      disabledReason: 'Needs permission',
    })
    expect(byId.idle).toMatchObject({ status: 'ready', sendable: true })
    expect(targets[0]?.session.id).toBe('idle')
  })

  it('prefers the selected sendable session, otherwise the most recent sendable target', () => {
    const targets = deriveReviewTargets([
      session('older', { activity: activity('idle', 100) }),
      session('newer', { activity: activity('idle', 500) }),
      session('busy', { activity: activity('working', 900) }),
    ])
    expect(pickDefaultReviewTarget(targets)).toMatchObject({ session: { id: 'newer' } })
    expect(pickDefaultReviewTarget(targets, 'older')).toMatchObject({ session: { id: 'older' } })
    expect(pickDefaultReviewTarget(targets, 'busy')).toMatchObject({ session: { id: 'newer' } })
    expect(pickDefaultReviewTarget(targets, 'missing')).toMatchObject({ session: { id: 'newer' } })
  })

  it('labels known and unknown harnesses', () => {
    expect(reviewHarnessLabel('claude')).toBe('Claude Code')
    expect(reviewHarnessLabel('antigravity')).toBe('Antigravity')
    expect(reviewHarnessLabel('custom')).toBe('custom')
    expect(reviewHarnessLabel('')).toBe('Unknown')
  })
})
