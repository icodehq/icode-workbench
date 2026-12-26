import type { BotGroup, BotGroupMemberPresence, BotGroupSummary } from '@shared/client/types/group'
import type { BotAvatarState } from './BotAvatar'

export type GroupRoomActivity = 'needs' | 'working' | 'idle' | 'stopped' | 'offline'
export type GroupStatusTone = 'success' | 'warning' | 'info' | null

export interface GroupRoomStatus {
  activity: GroupRoomActivity
  labelKey: string
  labelParams?: Record<string, number>
  dotTone: GroupStatusTone
  avatarState: BotAvatarState
}

type GroupStatusInput = Pick<BotGroupSummary, 'hostOnline' | 'workingCount' | 'needsYouCount' | 'stopped'>

/**
 * Sidebar and header status for a room: offline room host first, then pending
 * approvals/questions, then active member turns, then stopped/idle.
 */
export function deriveGroupRoomStatus(summary: GroupStatusInput): GroupRoomStatus {
  if (!summary.hostOnline) {
    return { activity: 'offline', labelKey: 'Offline', dotTone: null, avatarState: 'stopped' }
  }
  if (summary.needsYouCount > 0) {
    return { activity: 'needs', labelKey: 'Needs you', dotTone: 'warning', avatarState: 'needs' }
  }
  if (summary.workingCount > 0) {
    return {
      activity: 'working',
      labelKey: '{count} working',
      labelParams: { count: summary.workingCount },
      dotTone: 'info',
      avatarState: 'working',
    }
  }
  if (summary.stopped) {
    return { activity: 'stopped', labelKey: 'Stopped', dotTone: null, avatarState: 'stopped' }
  }
  return { activity: 'idle', labelKey: 'Idle', dotTone: 'success', avatarState: 'idle' }
}

export function groupRoomStatusLabel(
  status: GroupRoomStatus,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  return t(status.labelKey, status.labelParams)
}

/** Counts for a full room snapshot (header badge and member rows). */
export function deriveGroupCounts(
  group: Pick<BotGroup, 'members' | 'pendingRequests'> & { localMemberCount?: number },
): { workingCount: number; needsYouCount: number; localMemberCount: number } {
  let working = 0
  let needs = 0
  for (const member of group.members) {
    if (member.presence === 'working') working += 1
    if (member.presence === 'needs') needs += 1
  }
  if (needs === 0 && group.pendingRequests.length > 0) needs = group.pendingRequests.length
  return { workingCount: working, needsYouCount: needs, localMemberCount: group.localMemberCount ?? 0 }
}

export function groupSnapshotRoomStatus(
  group: Pick<BotGroup, 'hostOnline' | 'stopped' | 'members' | 'pendingRequests'>,
): GroupRoomStatus {
  const counts = deriveGroupCounts(group)
  return deriveGroupRoomStatus({
    hostOnline: group.hostOnline,
    workingCount: counts.workingCount,
    needsYouCount: counts.needsYouCount,
    stopped: group.stopped,
  })
}

/** Badge status for the header status chip. */
export function groupBadgeStatus(
  tone: GroupStatusTone,
): 'success' | 'processing' | 'warning' | 'default' {
  if (tone === 'info') return 'processing'
  return tone ?? 'default'
}

export function memberPresenceLabelKey(presence: BotGroupMemberPresence): string {
  switch (presence) {
    case 'working':
      return 'Working'
    case 'needs':
      return 'Needs you'
    case 'offline':
      return 'Offline'
    default:
      return 'Idle'
  }
}

export function memberPresenceTone(presence: BotGroupMemberPresence): GroupStatusTone {
  switch (presence) {
    case 'working':
      return 'info'
    case 'needs':
      return 'warning'
    case 'idle':
      return 'success'
    default:
      return null
  }
}

export function memberAvatarState(presence: BotGroupMemberPresence): BotAvatarState {
  switch (presence) {
    case 'working':
      return 'working'
    case 'needs':
      return 'needs'
    case 'offline':
      return 'stopped'
    default:
      return 'idle'
  }
}
