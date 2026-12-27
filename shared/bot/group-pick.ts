import type { BotGroupReplyMode } from '@shared/client/types/group'

/** Matches the API's 120-rune room name limit; the UI cuts suggestions to it. */
export const BOT_GROUP_NAME_MAX_LENGTH = 120

export interface GroupCoordinatorCandidate {
  role: string
}

/** A manager role in any of the rooms' common languages ("Coordinator", "总管"). */
export function isCoordinatorRole(role: string): boolean {
  const trimmed = role.trim()
  if (trimmed === '') return false
  return trimmed.toLocaleLowerCase().includes('coordinator') || trimmed.includes('总管')
}

/** Index of the suggested coordinator: first coordinator role, else first member. */
export function suggestedCoordinatorIndex(members: readonly GroupCoordinatorCandidate[]): number {
  if (members.length === 0) return -1
  const index = members.findIndex((member) => isCoordinatorRole(member.role))
  return index >= 0 ? index : 0
}

export type BotGroupNameSuggestion =
  | { kind: 'two'; a: string; b: string }
  | { kind: 'three'; a: string; b: string; c: string }
  | { kind: 'more'; a: string; b: string; count: number }

/** "Nova & Scribe", "Nova, Scribe & Patch", "Nova, Scribe & 2 more". */
export function botGroupNameSuggestion(names: readonly string[]): BotGroupNameSuggestion | null {
  const clean = names.map((name) => name.trim()).filter((name) => name !== '')
  const [a, b, c] = clean
  if (!a || !b) return null
  if (!c) return { kind: 'two', a, b }
  return clean.length === 3
    ? { kind: 'three', a, b, c }
    : { kind: 'more', a, b, count: clean.length - 2 }
}

/**
 * Where the room lives, derived from its picked members: a single computer
 * hosts the room; a cross-computer room lives on the local computer when one
 * of its picked bots is there, otherwise on the first picked member's.
 */
export function deriveGroupHostId(
  hostIds: readonly string[],
  localHostId: string | null,
): string | null {
  const unique: string[] = []
  for (const hostId of hostIds) {
    if (hostId !== '' && !unique.includes(hostId)) unique.push(hostId)
  }
  if (unique.length === 0) return null
  if (unique.length === 1) return unique[0] ?? null
  if (localHostId !== null && unique.includes(localHostId)) return localHostId
  return unique[0] ?? null
}

export function replyModeKey(mode: BotGroupReplyMode): string {
  return mode.kind === 'bot' ? `bot:${mode.botId}` : mode.kind
}

export function sameReplyMode(left: BotGroupReplyMode, right: BotGroupReplyMode): boolean {
  return replyModeKey(left) === replyModeKey(right)
}
