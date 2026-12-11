import { describe, expect, it } from 'vitest'

import type { Session } from '../client/types/session'
import {
  describeSessionLoadError,
  isTerminalSessionState,
  sessionActionAvailability,
  sessionStatusHint,
  sessionStatusReason,
} from './session-status'

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'ses_1',
    worktreeId: 'wt_1',
    title: 'Fix sidebar',
    harness: 'claude',
    providerId: '',
    state: 'unavailable',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

const t = (key: string, vars?: Record<string, string | number>): string => {
  if (vars === undefined) return key
  return key.replace(/\{(\w+)\}/g, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]))
}

describe('session status', () => {
  it('explains a host-restarted session', () => {
    const reason = sessionStatusReason(
      session({ error: { code: 'host_restarted', message: 'host restarted' } }),
      'unavailable',
      t,
    )
    expect(reason).toEqual({
      label: 'Host restarted',
      detail: 'The host restarted before this session could be recovered.',
    })
  })

  it('explains other unavailable and failed sessions', () => {
    expect(sessionStatusReason(session(), 'unavailable', t)).toEqual({
      label: 'Session unavailable.',
      detail: 'No terminal is attached to this session.',
    })
    expect(sessionStatusReason(
      session({ state: 'failed', error: { code: 'spawn', message: 'spawn failed' } }),
      'failed',
      t,
    )).toEqual({ label: 'Session failed.', detail: 'spawn failed' })
  })

  it('explains stops and exit codes', () => {
    expect(sessionStatusReason(
      session({ state: 'exited', exitCode: 7 }),
      'exited',
      t,
    )).toEqual({ label: 'Session stopped (exit 7).', detail: '' })
    expect(sessionStatusReason(
      session({ state: 'exited', exitCode: 7, exitRequested: true }),
      'exited',
      t,
    )).toEqual({ label: 'Session stopped.', detail: '' })
    expect(sessionStatusReason(session({ state: 'exited', exitCode: 0 }), 'exited', t))
      .toEqual({ label: 'Session stopped.', detail: '' })
  })

  it('gates resume and restart by state, availability, and admin role', () => {
    expect(isTerminalSessionState('live')).toBe(false)
    expect(isTerminalSessionState('unavailable')).toBe(true)

    expect(sessionActionAvailability(session({ state: 'live' }), { isAdmin: false }))
      .toEqual({ stop: true, resume: false, restart: false, remove: false })
    expect(sessionActionAvailability(session(), { isAdmin: false }))
      .toEqual({ stop: false, resume: true, restart: true, remove: true })

    const unattended = session({ approvalMode: 'unattended' })
    expect(sessionActionAvailability(unattended, { isAdmin: false }))
      .toEqual({ stop: false, resume: false, restart: false, remove: true })
    expect(sessionActionAvailability(unattended, { isAdmin: true }).resume).toBe(true)

    expect(sessionActionAvailability(session({ resumeAvailable: false }), { isAdmin: false }).resume)
      .toBe(false)
  })

  it('explains the resume and admin hints', () => {
    expect(sessionStatusHint(session(), false, t))
      .toBe('Resume continues the saved conversation. Terminal scrollback is not restored.')
    expect(sessionStatusHint(session({ resumeAvailable: false }), false, t))
      .toBe('This harness cannot resume this session.')
    expect(sessionStatusHint(session({ approvalMode: 'unattended' }), false, t))
      .toBe('Only admins can resume or restart sessions without prompts.')
    expect(sessionStatusHint(session({ state: 'live' }), false, t)).toBe('')
  })

  it('localizes snapshot load failures', () => {
    expect(describeSessionLoadError({ code: 'host_offline', message: 'x' }, t))
      .toBe('The host is offline.')
    expect(describeSessionLoadError({ code: 'host_timeout', message: 'x' }, t))
      .toBe('The host did not respond.')
    expect(describeSessionLoadError({ code: 'session_not_found', message: 'x' }, t))
      .toBe('This session no longer exists.')
    expect(describeSessionLoadError({ message: 'boom' }, t)).toBe('boom')
    expect(describeSessionLoadError(null, t)).toBe('Session details could not be loaded.')
  })
})
