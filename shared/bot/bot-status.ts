import type { Session } from '@shared/client/types/session'
import type { BotWorker } from '@shared/client/types/worker'
import { sessionActionAvailability } from '@shared/session/session-status'
import type { BotAvatarState } from './BotAvatar'
import { isActiveWorker, isWaitingWorker } from './worker-status'

export type BotActivity = 'needs' | 'working' | 'idle' | 'stopped'

export interface BotStatus {
  activity: BotActivity
  avatarState: BotAvatarState
  /** CSS tone for the status dot; null uses the faint default. */
  dotTone: 'success' | 'warning' | 'info' | null
  labelKey: string
}

const STATUS: Record<BotActivity, BotStatus> = {
  needs: {
    activity: 'needs',
    avatarState: 'needs',
    dotTone: 'warning',
    labelKey: 'Needs you',
  },
  working: {
    activity: 'working',
    avatarState: 'working',
    dotTone: 'info',
    labelKey: 'Working',
  },
  idle: {
    activity: 'idle',
    avatarState: 'idle',
    dotTone: 'success',
    labelKey: 'Idle',
  },
  stopped: {
    activity: 'stopped',
    avatarState: 'stopped',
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
 */
export function deriveBotActivity(
  chats: readonly Session[],
  workers: readonly BotWorker[] = [],
): BotActivity {
  const base = deriveChatActivity(chats)
  // A waiting worker needs a person even when the Bot chat is idle.
  if (workers.some(isWaitingWorker)) return 'needs'
  if (base === 'needs' || base === 'working') return base
  if (workers.some(isActiveWorker)) return 'working'
  return base
}

function deriveChatActivity(chats: readonly Session[]): BotActivity {
  if (chats.length === 0) return 'idle'
  const chat = findHomeChat(chats) ?? chats[0]
  return chat === undefined ? 'idle' : activityOfHome(chat)
}

export function deriveBotStatus(
  chats: readonly Session[],
  workers: readonly BotWorker[] = [],
): BotStatus {
  return STATUS[deriveBotActivity(chats, workers)]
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
