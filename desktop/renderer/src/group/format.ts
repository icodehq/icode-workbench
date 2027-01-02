import type { BotGroup, BotGroupFileEntry, BotGroupMember, BotGroupSummary, BotGroupTurn } from '@shared/client/types/group'
import { deriveGroupCounts } from '@shared/bot/group-status'

/** Short elapsed label like `12s`, `2m 05s`, `1h 3m`. */
export function formatGroupDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, '0')}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

export function groupTurnTimeLabel(
  turn: BotGroupTurn,
  nowMs: number,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const created = Date.parse(turn.createdAt)
  const started = turn.startedAt !== undefined ? Date.parse(turn.startedAt) : created
  const ended = turn.endedAt !== undefined ? Date.parse(turn.endedAt) : turn.updatedAt !== undefined ? Date.parse(turn.updatedAt) : nowMs
  const base = Number.isFinite(started) ? started : created
  const elapsed = Math.max(0, (Number.isFinite(ended) ? ended : nowMs) - (Number.isFinite(base) ? base : nowMs))
  const liveElapsed = Math.max(0, nowMs - (Number.isFinite(started) ? started : nowMs))
  switch (turn.status) {
    case 'completed':
      return t('Replied · {time}', { time: formatGroupDuration(elapsed) })
    case 'running':
    case 'delivering':
      return t('Working · {time}', { time: formatGroupDuration(liveElapsed) })
    case 'waiting':
      return t('Waiting for you')
    case 'failed':
      return t('Failed')
    case 'cancelled':
      return t('Stopped')
    case 'waiting_host':
      return t('Waiting for host')
    default:
      return t('Queued')
  }
}

/** Hide a user's home prefix so the shared workspace path reads like `~/.icode/...`. */
export function displayGroupWorkspacePath(path: string): string {
  const cleaned = path.replace(/\\/g, '/')
  const marker = cleaned.indexOf('/.icode/')
  if (marker >= 0) return `~${cleaned.slice(marker)}`
  const home = cleaned.indexOf('/.config/')
  if (home >= 0 && cleaned.slice(home).includes('/host/')) return `~${cleaned.slice(home)}`
  return cleaned
}

/** Writer name for each local room-workspace path, using the latest indexed write. */
export function groupLocalFileHints(group: { files: readonly BotGroupFileEntry[] }): Map<string, string> {
  const latest = new Map<string, BotGroupFileEntry>()
  for (const entry of group.files) {
    if (entry.workspaceKind !== 'group') continue
    const existing = latest.get(entry.path)
    if (existing === undefined || Date.parse(entry.updatedAt) >= Date.parse(existing.updatedAt)) {
      latest.set(entry.path, entry)
    }
  }
  const hints = new Map<string, string>()
  for (const [path, entry] of latest) {
    if (entry.memberName !== '') hints.set(path, entry.memberName)
  }
  return hints
}

/** Remote members' indexed files, grouped by member in first-seen order. */
export function groupRemoteFiles(
  group: { files: readonly BotGroupFileEntry[]; members: readonly BotGroupMember[] },
): Array<{ memberId: string; memberName: string; hostName: string; files: BotGroupFileEntry[] }> {
  const active = new Map(group.members.map((member) => [member.id, member]))
  const groups = new Map<string, { memberId: string; memberName: string; hostName: string; files: BotGroupFileEntry[] }>()
  for (const entry of group.files) {
    if (entry.workspaceKind !== 'bot') continue
    const member = active.get(entry.memberId)
    if (member === undefined) continue
    const bucket = groups.get(entry.memberId) ?? {
      memberId: entry.memberId,
      memberName: member.name,
      hostName: member.hostName,
      files: [],
    }
    bucket.files.push(entry)
    groups.set(entry.memberId, bucket)
  }
  for (const bucket of groups.values()) {
    bucket.files.sort((left, right) => left.path.localeCompare(right.path))
  }
  return [...groups.values()]
}

/** Build a sidebar summary from a full snapshot so the directory updates immediately. */
export function groupSummaryFromSnapshot(group: BotGroup, previous?: BotGroupSummary): BotGroupSummary {
  const counts = deriveGroupCounts(group)
  return {
    id: group.id,
    name: group.name,
    hostId: group.hostId,
    hostName: group.hostName,
    hostOnline: group.hostOnline,
    folder: group.folder,
    workspacePath: group.workspacePath,
    stopped: group.stopped,
    replyMode: group.replyMode,
    localMemberCount: counts.localMemberCount,
    members: group.members,
    workingCount: counts.workingCount,
    needsYouCount: counts.needsYouCount,
    createdAt: previous?.createdAt ?? group.createdAt,
    updatedAt: group.updatedAt,
  }
}

export function groupFileTabLabel(path: string): string {
  const segments = path.split('/').filter((segment) => segment !== '')
  return segments[segments.length - 1] ?? path
}
