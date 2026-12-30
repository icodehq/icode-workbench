import { describe, expect, it } from 'vitest'
import type { Session } from '@shared/client/types/session'
import { homeHarnessMismatch } from './bot-harness'

function home(harness: string): Session {
  return {
    id: 'ses_home', worktreeId: '', botId: 'bot_nova', botHome: true,
    title: 'Nova', kind: 'chat', harness, providerId: '', permissionMode: 'ask',
    state: 'live', exitCode: null, exitRequested: false, error: null,
    resumeAvailable: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }
}

describe('homeHarnessMismatch', () => {
  it('reports a mismatch only when the active chat and Bot differ', () => {
    expect(homeHarnessMismatch('antigravity', home('claude'))).toEqual({
      chatHarness: 'claude', botHarness: 'antigravity',
    })
    expect(homeHarnessMismatch('claude', home('claude'))).toBeNull()
    expect(homeHarnessMismatch('antigravity', undefined)).toBeNull()
    expect(homeHarnessMismatch('antigravity', home(''))).toBeNull()
  })
})
