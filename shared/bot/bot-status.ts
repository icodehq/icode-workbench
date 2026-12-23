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

/** A Bot's Home chat is the first chat opened from its sidebar row. */
export function findHomeChat(chats: readonly Session[]): Session | undefined {
  return chats.find((session) => session.botHome === true)
}

function isActive(session: Session): boolean {
  return session.state === 'live' || session.state === 'starting'
}

function activityOfHome(session: Session): BotActivity {
  if (session.state === 'starting') return 'working'
  if (session.state !== 'live') return 'stopped'
  if (session.activity?.state === 'waiting') return 'needs'
  if (session.activity?.state === 'working') return 'working'
  return 'idle'
}

/**
 * Sidebar status follows the Bot's Home chat, so Stop and Resume on the row
 * line up with the Chat tab, banner, composer, and Lifecycle card. Side chats
 * carry their own tab dot. A Bot that has never opened a chat is Idle.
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
  const home = findHomeChat(chats)
  if (home !== undefined) return activityOfHome(home)
  const active = chats.filter(isActive)
  if (active.length === 0) return 'stopped'
  if (chats.some((session) => session.state === 'live' && session.activity?.state === 'waiting')) {
    return 'needs'
  }
  if (active.some((session) => (
    session.state === 'starting'
    || session.activity?.state === 'working'
  ))) {
    return 'working'
  }
  return 'idle'
}

export function deriveBotStatus(
  chats: readonly Session[],
  workers: readonly BotWorker[] = [],
): BotStatus {
  return STATUS[deriveBotActivity(chats, workers)]
}

/**
 * The single lifecycle verb available for a Bot's Home chat, mirroring the
 * server's Stop / Resume rules. Starting or non-resumable chats have none.
 */
export function botHomeAction(chats: readonly Session[]): 'stop' | 'resume' | null {
  const home = findHomeChat(chats)
  if (home === undefined) return null
  const availability = sessionActionAvailability(home, { isAdmin: false })
  if (availability.stop) return 'stop'
  if (availability.resume) return 'resume'
  return null
}

/** The lifecycle verb available for one chat tab (Stop or Resume). */
export function botChatAction(session: Session | null): 'stop' | 'resume' | null {
  if (session === null) return null
  const availability = sessionActionAvailability(session, { isAdmin: false })
  if (availability.stop) return 'stop'
  if (availability.resume) return 'resume'
  return null
}
