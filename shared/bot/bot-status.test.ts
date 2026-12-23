import { describe, expect, it } from 'vitest'
import type { Session } from '@shared/client/types/session'
import type { BotWorker } from '@shared/client/types/worker'
import {
  botChatAction,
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

  it('follows the Home chat so row Stop/Resume matches the banner and Lifecycle card', () => {
    expect(deriveBotActivity([withActivity('idle')])).toBe('idle')
    expect(deriveBotActivity([withActivity('working')])).toBe('working')
    const waitingHome = session({
      id: 'ses_home', botHome: true, activity: withActivity('waiting').activity,
    })
    expect(deriveBotActivity([waitingHome, session({ id: 'ses_side', botHome: false })])).toBe('needs')
    // A busy side chat does not hide a stopped Home chat.
    expect(deriveBotActivity([
      session({ id: 'ses_home', botHome: true, state: 'exited' }),
      session({ id: 'ses_side', botHome: false, state: 'live', activity: withActivity('working').activity }),
    ])).toBe('stopped')
    expect(deriveBotActivity([session({ state: 'starting' })])).toBe('working')
  })

  it('maps status glyphs and labels', () => {
    expect(deriveBotStatus([withActivity('waiting')])).toMatchObject({
      activity: 'needs',
      avatarState: 'needs',
      dotTone: 'warning',
      labelKey: 'Needs you',
    })
    expect(deriveBotStatus([session({ state: 'exited' })])).toMatchObject({
      activity: 'stopped',
      avatarState: 'stopped',
      dotTone: null,
      labelKey: 'Stopped',
    })
  })
})

describe('Bot lifecycle actions', () => {
  it('offers Stop for a live home chat and Resume for a stopped resumable chat', () => {
    const live = session({ botHome: true, state: 'live' })
    expect(botHomeAction([live])).toBe('stop')
    const stopped = session({ botHome: true, state: 'exited', resumeAvailable: true })
    expect(botHomeAction([stopped])).toBe('resume')
    expect(botHomeAction([session({ botHome: true, state: 'exited', resumeAvailable: false })])).toBeNull()
    expect(botHomeAction([session({ state: 'live' })])).toBeNull()
    expect(botHomeAction([session({ botHome: true, state: 'starting' })])).toBeNull()
  })

  it('offers per-chat lifecycle verbs without restart or remove', () => {
    expect(botChatAction(session({ state: 'live' }))).toBe('stop')
    expect(botChatAction(session({ state: 'failed', resumeAvailable: true }))).toBe('resume')
    expect(botChatAction(session({ state: 'failed', resumeAvailable: false }))).toBeNull()
    expect(botChatAction(null)).toBeNull()
  })
})

function worker(overrides: Partial<BotWorker>): BotWorker {
  return {
    id: 'wrk_1',
    botHostId: 'host_1',
    botId: 'bot_1',
    botChatId: 'ses_home',
    hostId: 'host_2',
    hostName: 'WSL',
    hostOnline: true,
    repoId: 'repo_1',
    repoName: 'iCode',
    title: 'Fix login',
    prompt: 'Fix it.',
    status: 'running',
    createdAt: '2026-12-24T10:00:00Z',
    updatedAt: '2026-12-24T10:00:00Z',
    ...overrides,
  }
}

describe('deriveBotActivity with workers', () => {
  it('shows working for running workers and needs for waiting workers', () => {
    const idleChats = [withActivity('idle')]
    expect(deriveBotActivity(idleChats, [worker({ status: 'running' })])).toBe('working')
    expect(deriveBotActivity(idleChats, [worker({ status: 'starting' })])).toBe('working')
    expect(deriveBotActivity(idleChats, [worker({ status: 'waiting', waitReason: 'permission' })])).toBe('needs')
    expect(deriveBotActivity([], [worker({ status: 'waiting' })])).toBe('needs')
    // Completed workers do not change an idle row.
    expect(deriveBotActivity(idleChats, [worker({ status: 'completed' })])).toBe('idle')
    // A stopped Bot still shows work while a worker runs.
    expect(deriveBotActivity([session({ state: 'exited' })], [worker({ status: 'running' })])).toBe('working')
    expect(deriveBotStatus(idleChats, [worker({ status: 'waiting' })])).toMatchObject({
      activity: 'needs',
      dotTone: 'warning',
    })
  })
})
