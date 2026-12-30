import { findGroupMentions, type GroupMentionMember } from '@shared/bot/group-mentions'
import type { BotGroupReplyMode } from '@shared/client/types/group'

export interface GroupAudienceMember extends GroupMentionMember {
  /** Bot id used by replyMode; defaults to `id` for simple mention tests. */
  botId?: string
}

export type GroupCompactCommand = { name: 'compact'; instructions?: string }

export interface GroupCompactDetection {
  command: GroupCompactCommand
  at: number
  members: GroupMentionMember[]
  everyone: boolean
}

const COMPACT = /^\/compact(?:\s+([\s\S]*))?$/i

function isSeparator(char: string): boolean {
  return /[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]/u.test(char)
}

function skipSeparators(text: string, from: number): number {
  let index = from
  while (index < text.length && isSeparator(text[index] ?? '')) index += 1
  return index
}

function hasIndentedCode(prefix: string): boolean {
  const lines = prefix.split('\n')
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim() === '') continue
    if (/^ {4}/u.test(line) || /^\t/u.test(line) || /^ {0,3}\t/u.test(line)) return true
  }
  return false
}

/**
 * Mirror of the Go parser: a `/compact [instructions]` post only takes the
 * leading mention list before the command as its audience; words after the
 * command steer the summary. Code/quotes/invalid shapes return null.
 */
export function parseGroupCompactCommand(
  text: string,
  members: readonly GroupAudienceMember[],
  hasAttachments = false,
): GroupCompactDetection | null {
  if (hasAttachments) return null
  const mentions = findGroupMentions(text, members, { everyone: true })
  let index = skipSeparators(text, 0)
  let start = index
  let addressed = false
  const selected: GroupMentionMember[] = []
  const seen = new Set<string>()
  let everyone = false
  while (index < text.length) {
    const match = mentions.find((candidate) => candidate.start === index)
    if (match === undefined) break
    if (match.kind === 'everyone') {
      everyone = true
    } else if (match.memberId !== undefined && match.name !== undefined) {
      if (!seen.has(match.memberId)) {
        seen.add(match.memberId)
        const member = members.find((candidate) => candidate.id === match.memberId)
        selected.push(member ?? { id: match.memberId, name: match.name })
      }
    }
    index = skipSeparators(text, match.end)
    start = index
    addressed = true
  }
  if (!addressed && text.slice(0, index).trim() !== '') return null
  if (start > text.length) return null
  if (hasIndentedCode(text.slice(0, start + 1))) return null
  const rest = text.slice(start).trimEnd()
  const found = COMPACT.exec(rest)
  if (found === null) return null
  const instructions = (found[1] ?? '').trim()
  return {
    command: { name: 'compact', ...(instructions === '' ? {} : { instructions }) },
    at: start,
    members: selected,
    everyone,
  }
}

export type GroupAudienceKind = 'member' | 'members' | 'mentions-only' | 'none'

export interface GroupAudiencePreview {
  command: GroupCompactCommand | null
  recipients: GroupAudienceMember[]
  everyone: boolean
  kind: GroupAudienceKind
}

function botTarget(
  members: readonly GroupAudienceMember[],
  replyMode: BotGroupReplyMode,
): GroupAudienceMember | undefined {
  if (replyMode.kind !== 'bot') return undefined
  return members.find((member) => (member.botId ?? member.id) === replyMode.botId)
}

/** Who a composer draft reaches, matching the server's post audience rules. */
export function resolveGroupAudiencePreview(
  draft: string,
  members: readonly GroupAudienceMember[],
  replyMode: BotGroupReplyMode,
  hasAttachments = false,
): GroupAudiencePreview {
  const compact = parseGroupCompactCommand(draft, members, hasAttachments)
  if (compact !== null) {
    if (compact.everyone) {
      return { command: compact.command, recipients: [...members], everyone: true, kind: 'members' }
    }
    if (compact.members.length > 0) {
      return {
        command: compact.command,
        recipients: compact.members,
        everyone: false,
        kind: compact.members.length === 1 ? 'member' : 'members',
      }
    }
    if (replyMode.kind === 'bot') {
      const target = botTarget(members, replyMode)
      return target === undefined
        ? { command: compact.command, recipients: [], everyone: false, kind: 'mentions-only' }
        : { command: compact.command, recipients: [target], everyone: false, kind: 'member' }
    }
    if (replyMode.kind === 'all') {
      return { command: compact.command, recipients: [...members], everyone: false, kind: 'members' }
    }
    return { command: compact.command, recipients: [], everyone: false, kind: 'mentions-only' }
  }
  const mentions = findGroupMentions(draft, members, { everyone: true })
  if (mentions.some((mention) => mention.kind === 'everyone')) {
    return { command: null, recipients: [...members], everyone: true, kind: 'members' }
  }
  const ids: string[] = []
  for (const mention of mentions) {
    if (mention.kind === 'member' && mention.memberId !== undefined && !ids.includes(mention.memberId)) {
      ids.push(mention.memberId)
    }
  }
  if (ids.length > 0) {
    const recipients = ids
      .map((id) => members.find((member) => member.id === id))
      .filter((member): member is GroupAudienceMember => member !== undefined)
    return {
      command: null,
      recipients,
      everyone: false,
      kind: recipients.length === 1 ? 'member' : 'members',
    }
  }
  if (replyMode.kind === 'bot') {
    const target = botTarget(members, replyMode)
    return target === undefined
      ? { command: null, recipients: [], everyone: false, kind: 'mentions-only' }
      : { command: null, recipients: [target], everyone: false, kind: 'member' }
  }
  if (replyMode.kind === 'all') {
    return { command: null, recipients: [...members], everyone: false, kind: 'members' }
  }
  return { command: null, recipients: [], everyone: false, kind: 'mentions-only' }
}

export function groupAudienceLabel(
  preview: GroupAudiencePreview,
  translate: (key: string, vars?: Record<string, string | number>) => string,
): string {
  if (preview.kind === 'mentions-only') return translate('Only when mentioned')
  if (preview.recipients.length === 0) return translate('No bot asked')
  if (preview.recipients.length === 1) return preview.recipients[0]!.name
  if (preview.everyone) return translate('All bots')
  return translate('{count} bots', { count: preview.recipients.length })
}
