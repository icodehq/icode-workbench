import type { Session } from '@shared/client/types/session'
import { sessionActionAvailability } from '@shared/session/session-status'

export type BotActivity = 'needs' | 'working' | 'idle' | 'stopped'

export interface BotStatus {
  activity: BotActivity
  /** CSS tone for the status dot; null uses the faint default. */
  dotTone: 'success' | 'warning' | 'info' | null
  labelKey: string
}

const STATUS: Record<BotActivity, BotStatus> = {
  needs: {
    activity: 'needs',
    dotTone: 'warning',
    labelKey: 'Needs you',
  },
  working: {
    activity: 'working',
    dotTone: 'info',
    labelKey: 'Working',
  },
  idle: {
    activity: 'idle',
    dotTone: 'success',
    labelKey: 'Idle',
  },
  stopped: {
    activity: 'stopped',
    dotTone: null,
    labelKey: 'Stopped',
  },
}

export function botStatusFor(activity: BotActivity): BotStatus {
  return STATUS[activity]
}

/** A Bot's Home chat is its one active conversation. */
export function findHomeChat(chats: readonly Session[]): Session | undefined {
  return chats.find((session) => session.botHome === true)
}

function activityOfHome(session: Session): BotActivity {
  if (session.state === 'starting') return 'working'
  if (session.state !== 'live') return 'stopped'
  if (session.activity?.state === 'waiting') return 'needs'
  if (session.activity?.state === 'working') return 'working'
  return 'idle'
}

/**
 * Sidebar, workspace header, banner, composer, and Lifecycle card all follow
 * the Bot's one active chat. A Bot that has never opened a chat is Idle.
 * Workers are separate sessions and never change the Bot's own status.
 */
export function deriveBotActivity(chats: readonly Session[]): BotActivity {
  if (chats.length === 0) return 'idle'
  const chat = findHomeChat(chats) ?? chats[0]
  return chat === undefined ? 'idle' : activityOfHome(chat)
}

export function deriveBotStatus(chats: readonly Session[]): BotStatus {
  return STATUS[deriveBotActivity(chats)]
}

/**
 * The single lifecycle verb available for a Bot's active chat, mirroring the
 * server's Stop / Resume rules. Starting or non-resumable chats have none.
 */
export function botHomeAction(chats: readonly Session[]): 'stop' | 'resume' | null {
  const home = findHomeChat(chats) ?? chats[0]
  if (home === undefined) return null
  const availability = sessionActionAvailability(home, { isAdmin: false })
  if (availability.stop) return 'stop'
  if (availability.resume) return 'resume'
  return null
}
