import { describe, expect, it } from 'vitest'
import type { Session } from '@shared/client/types/session'
import {
  botHomeAction,
  deriveBotActivity,
  deriveBotStatus,
} from './bot-status'

function session(overrides: Partial<Session>): Session {
  return {
    id: 'ses_1',
    worktreeId: '',
    botId: 'bot_1',
    title: 'Chat',
    kind: 'chat',
    harness: 'claude',
    providerId: '',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: true,
    createdAt: '2026-12-23T10:00:00Z',
    updatedAt: '2026-12-23T10:00:00Z',
    ...overrides,
  }
}

function withActivity(state: 'idle' | 'working' | 'waiting' | 'unknown'): Session {
  return session({
    activity: {
      state,
      toolName: null,
      unread: false,
      outcome: null,
      since: 100,
      source: 'hook',
      prompt: null,
      message: null,
      attentionKind: state === 'waiting' ? 'permission' : null,
      subagents: [],
    },
  })
}

describe('deriveBotActivity', () => {
  it('treats a bot without chats as idle and a bot with only terminal chats as stopped', () => {
    expect(deriveBotActivity([])).toBe('idle')
    expect(deriveBotActivity([session({ state: 'exited' }), session({ id: 'ses_2', state: 'failed' })])).toBe('stopped')
  })

  it('follows the Bot chat so row Stop/Resume matches the banner and Lifecycle card', () => {
    expect(deriveBotActivity([withActivity('idle')])).toBe('idle')
    expect(deriveBotActivity([withActivity('working')])).toBe('working')
    expect(deriveBotActivity([session({
      botHome: true, activity: withActivity('waiting').activity,
    })])).toBe('needs')
    expect(deriveBotActivity([session({ botHome: true, state: 'exited' })])).toBe('stopped')
    expect(deriveBotActivity([session({ state: 'starting' })])).toBe('working')
  })

  it('maps status glyphs and labels', () => {
    expect(deriveBotStatus([withActivity('waiting')])).toMatchObject({
      activity: 'needs',
      dotTone: 'warning',
      labelKey: 'Needs you',
    })
    expect(deriveBotStatus([session({ state: 'exited' })])).toMatchObject({
      activity: 'stopped',
      dotTone: null,
      labelKey: 'Stopped',
    })
  })
})

describe('Bot lifecycle actions', () => {
  it('offers Stop for a live chat and Resume for a stopped resumable chat', () => {
    const live = session({ botHome: true, state: 'live' })
    expect(botHomeAction([live])).toBe('stop')
    const stopped = session({ botHome: true, state: 'exited', resumeAvailable: true })
    expect(botHomeAction([stopped])).toBe('resume')
    expect(botHomeAction([session({ botHome: true, state: 'exited', resumeAvailable: false })])).toBeNull()
    expect(botHomeAction([session({ state: 'live' })])).toBe('stop')
    expect(botHomeAction([session({ botHome: true, state: 'starting' })])).toBeNull()
    expect(botHomeAction([])).toBeNull()
  })
})

describe('deriveBotActivity follows the Bot Chat only', () => {
  it('reports the chat state for idle, working, waiting and stopped chats', () => {
    expect(deriveBotActivity([withActivity('idle')])).toBe('idle')
    expect(deriveBotActivity([withActivity('working')])).toBe('working')
    expect(deriveBotActivity([withActivity('waiting')])).toBe('needs')
    expect(deriveBotActivity([session({ state: 'exited' })])).toBe('stopped')
    expect(deriveBotStatus([withActivity('idle')])).toMatchObject({
      activity: 'idle',
      dotTone: 'success',
      labelKey: 'Idle',
    })
    expect(deriveBotStatus([])).toMatchObject({
      activity: 'idle',
      labelKey: 'Idle',
    })
  })
})
