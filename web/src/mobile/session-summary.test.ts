import { describe, expect, it } from 'vitest'
import type { ActivitySummary, Session } from '@shared/client/types/session'
import { harnessLabel, sessionSummary } from './session-summary'

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0)

function activity(overrides: Partial<ActivitySummary> = {}): ActivitySummary {
  return {
    state: 'working',
    toolName: null,
    unread: false,
    outcome: null,
    since: NOW - 30_000,
    source: 'hook',
    prompt: null,
    message: null,
    attentionKind: null,
    subagents: [],
    ...overrides,
  }
}

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'session-1',
    worktreeId: 'worktree-1',
    title: 'Web files parity',
    harness: 'claude',
    providerId: 'provider-1',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: true,
    createdAt: new Date(NOW - 600_000).toISOString(),
    updatedAt: new Date(NOW - 10_000).toISOString(),
    ...overrides,
  }
}

describe('sessionSummary', () => {
  it('labels a working session with its current tool', () => {
    const summary = sessionSummary(
      session({ activity: activity({ toolName: 'Bash' }) }),
      NOW,
    )
    expect(summary.title).toBe('Web files parity')
    expect(summary.detail).toBe('Running Bash')
    expect(summary.tone).toBe('accent')
    expect(summary.attention).toBe(false)
    expect(summary.running).toBe(true)
    expect(summary.age).toBe('now')
  })

  it('matches Claude background shells and monitors instead of Finished', () => {
    const summary = sessionSummary(
      session({
        activity: activity({
          state: 'working',
          workingMode: 'monitoring',
          outcome: 'completed',
        }),
      }),
      NOW,
    )
    expect(summary.detail).toBe('Monitoring background tasks')
    expect(summary.tone).toBe('accent')
    expect(summary.attention).toBe(false)
  })

  it('marks a waiting session as attention', () => {
    const summary = sessionSummary(
      session({ activity: activity({ state: 'waiting', attentionKind: 'permission' }) }),
      NOW,
    )
    expect(summary.detail).toBe('Needs permission')
    expect(summary.tone).toBe('warning')
    expect(summary.attention).toBe(true)
    expect(summary.running).toBe(true)
  })

  it('surfaces an unread finished turn', () => {
    const summary = sessionSummary(
      session({
        state: 'exited',
        activity: activity({ state: 'idle', unread: true, outcome: 'completed' }),
      }),
      NOW,
    )
    expect(summary.detail).toBe('Finished')
    expect(summary.tone).toBe('success')
    expect(summary.attention).toBe(true)
  })

  it('treats a failed session as danger', () => {
    const summary = sessionSummary(session({ state: 'failed' }), NOW)
    expect(summary.detail).toBe('Failed')
    expect(summary.tone).toBe('danger')
    expect(summary.attention).toBe(true)
    expect(summary.running).toBe(false)
  })

  it('describes a stopped session without an unexpected exit code', () => {
    const summary = sessionSummary(
      session({ state: 'exited', exitCode: 0, activity: undefined }),
      NOW,
    )
    expect(summary.detail).toBe('Stopped')
    expect(summary.tone).toBe('muted')
    expect(summary.attention).toBe(false)
  })

  it('raises attention when a session exits on its own with an error code', () => {
    const summary = sessionSummary(
      session({ state: 'exited', exitCode: 2, activity: undefined }),
      NOW,
    )
    expect(summary.detail).toBe('Stopped (exit 2)')
    expect(summary.tone).toBe('warning')
    expect(summary.attention).toBe(true)
  })

  it('labels a live session without activity as running', () => {
    const summary = sessionSummary(session({ activity: undefined }), NOW)
    expect(summary.detail).toBe('Running')
    expect(summary.tone).toBe('accent')
  })

  it('names known harnesses', () => {
    expect(harnessLabel('claude')).toBe('Claude Code')
    expect(harnessLabel('codex')).toBe('Codex')
    expect(harnessLabel('shell')).toBe('Shell')
    expect(harnessLabel('custom')).toBe('custom')
  })
})
