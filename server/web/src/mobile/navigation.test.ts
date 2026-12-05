import { describe, expect, it } from 'vitest'
import { historyState, parseMobileHistoryState } from './navigation'

describe('mobile navigation state', () => {
  it('round-trips a session view with a sheet tab', () => {
    const view = {
      kind: 'session' as const,
      hostId: 'host-1',
      sessionId: 'session-1',
      sheet: 'changes' as const,
    }
    expect(parseMobileHistoryState(historyState(view))).toEqual(view)
  })

  it('round-trips a file view', () => {
    const view = {
      kind: 'file' as const,
      hostId: 'host-1',
      sessionId: 'session-1',
      worktreeId: 'wt-1',
      path: 'src/app.ts',
      oldPath: 'src/old.ts',
      scope: 'unstaged' as const,
      status: 'modified' as const,
      returnTab: 'files' as const,
    }
    expect(parseMobileHistoryState(historyState(view))).toEqual(view)
  })

  it('round-trips a clean file view without change metadata', () => {
    const view = {
      kind: 'file' as const,
      hostId: 'host-1',
      sessionId: 'session-1',
      worktreeId: 'wt-1',
      path: 'README.md',
      returnTab: 'files' as const,
    }
    expect(parseMobileHistoryState(historyState(view))).toEqual(view)
  })

  it('rejects malformed history', () => {
    expect(parseMobileHistoryState(null)).toBeNull()
    expect(parseMobileHistoryState({ app: 'other', view: { kind: 'home' } })).toBeNull()
    expect(parseMobileHistoryState({ app: 'icode', view: { kind: 'session' } })).toBeNull()
    expect(parseMobileHistoryState({
      app: 'icode',
      view: { kind: 'diff', hostId: 'h', sessionId: 's', worktreeId: 'w', path: 'p', status: 'modified', returnTab: 'files' },
    })).toBeNull()
    expect(parseMobileHistoryState({
      app: 'icode',
      view: { kind: 'diff', hostId: 'h', sessionId: 's', worktreeId: 'w', path: 'p', scope: 'sideways', status: 'modified', returnTab: 'files' },
    })).toBeNull()
    expect(parseMobileHistoryState({
      app: 'icode',
      view: { kind: 'diff', hostId: 'h', sessionId: 's', worktreeId: 'w', path: 'p', scope: 'unstaged', status: 'exploded', returnTab: 'files' },
    })).toBeNull()
  })

  it('normalizes an unknown sheet to closed', () => {
    const view = parseMobileHistoryState({
      app: 'icode',
      view: { kind: 'session', hostId: 'h', sessionId: 's', sheet: 'nope' },
    })
    expect(view).toEqual({ kind: 'session', hostId: 'h', sessionId: 's', sheet: null })
  })
})
