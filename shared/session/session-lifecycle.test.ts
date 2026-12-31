import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '../client/api/client'
import { describeSessionActionError, runSessionLifecycle } from './session-lifecycle'

const resumeSession = vi.fn()
const restartSession = vi.fn()
const stopSession = vi.fn()

vi.mock('../client/api/sessions', () => ({
  resumeSession: (...args: unknown[]) => resumeSession(...args),
  restartSession: (...args: unknown[]) => restartSession(...args),
  stopSession: (...args: unknown[]) => stopSession(...args),
}))

const t = (key: string, vars?: Record<string, string | number>): string => {
  if (vars === undefined) return key
  return key.replace(/\{(\w+)\}/g, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]))
}

const session = {
  id: 'ses_1',
  worktreeId: 'wt_1',
  title: 'Session',
  harness: 'claude',
  providerId: '',
  state: 'live' as const,
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

describe('session lifecycle', () => {
  it('normalizes resume/restart warnings and stop results', async () => {
    resumeSession.mockResolvedValue({ session, warnings: ['one'] })
    restartSession.mockResolvedValue({ session, warnings: null })
    stopSession.mockResolvedValue({ session })

    await expect(runSessionLifecycle('resume', 'host_1', 'ses_1'))
      .resolves.toEqual({ session, warnings: ['one'] })
    await expect(runSessionLifecycle('restart', 'host_1', 'ses_1'))
      .resolves.toEqual({ session, warnings: null })
    await expect(runSessionLifecycle('stop', 'host_1', 'ses_1'))
      .resolves.toEqual({ session, warnings: null })
  })

  it('maps lifecycle API failures to readable text', () => {
    const cases: Array<[string, string]> = [
      ['session_live', 'This session is already running.'],
      ['session_starting', 'This session is starting. Try again shortly.'],
      ['session_not_live', 'This session is not running.'],
      ['session_not_found', 'This session no longer exists.'],
      ['forbidden', 'Only admins can resume or restart sessions without prompts.'],
      ['host_offline', 'The host is offline or unavailable.'],
      ['host_timeout', 'The host request timed out.'],
      ['host_busy', 'The host is busy. Try again.'],
    ]
    for (const [code, reason] of cases) {
      const error = new ApiError(409, code, 'raw')
      expect(describeSessionActionError('resume', 'Fix sidebar', error, t))
        .toBe(`Resume “Fix sidebar” failed. ${reason}`)
    }
    expect(describeSessionActionError(
      'remove',
      'Fix sidebar',
      new ApiError(500, 'other', 'boom'),
      t,
    )).toBe('Remove… “Fix sidebar” failed. boom')
    expect(describeSessionActionError('restart', 'Fix sidebar', new Error('offline'), t))
      .toBe('Restart “Fix sidebar” failed. offline')
  })

  it('keeps the launch failure cause and request id', () => {
    const launch = new ApiError(
      422,
      'launch_failed',
      'session launch failed at spawn: provider exited with code 1',
      'req_launch_7',
    )
    expect(describeSessionActionError('resume', 'gemini', launch, t)).toBe(
      'Resume “gemini” failed. session launch failed at spawn: provider exited with code 1 (request ID: req_launch_7)',
    )
    expect(describeSessionActionError('resume', 'gemini', new ApiError(422, 'launch_failed', ''), t))
      .toBe('Resume “gemini” failed. The session could not be started.')
  })
})
