/**
 * Pure helpers behind the group room `@` member picker. The trigger boundary
 * mirrors `findGroupMentions` (and the server parser): a `@` starts a mention
 * only when the preceding rune is not a word rune, `.` or `@`.
 */

export interface GroupMentionPickerMember {
  id: string
  name: string
}

export interface GroupMentionPickerOptions {
  /** Include the `@everyone` candidate (owner composers). Defaults to true. */
  everyone?: boolean
  /** Longest query text after `@` that still opens the picker. */
  maxQueryLength?: number
}

export interface GroupMentionTrigger {
  /** UTF-16 index of the `@` in the draft. */
  tokenStart: number
  /** Text between `@` and the caret. */
  query: string
  /** Stable identity for this trigger position, e.g. `@:0`. */
  tokenKey: string
}

export type GroupMentionCandidate<T extends GroupMentionPickerMember = GroupMentionPickerMember> =
  | { kind: 'member'; id: string; name: string; member: T }
  | { kind: 'everyone'; id: string; name: string }

export interface GroupMentionHighlightParts {
  before: string
  match: string
  after: string
}

export interface GroupMentionInsertion {
  value: string
  caret: number
}

export const GROUP_MENTION_MAX_QUERY = 64

const WORD_CHAR = /[\p{L}\p{N}_]/u
const WHITESPACE = /\s/u
const LINE_BREAK = /[\r\n]/u
const URL_SCHEME = '://'

function runeBefore(value: string, index: number): string {
  if (index <= 0) return ''
  const low = value.charCodeAt(index - 1)
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = value.charCodeAt(index - 2)
    if (high >= 0xd800 && high <= 0xdbff) return value.slice(index - 2, index)
  }
  return value.slice(index - 1, index)
}

/** True when an `@` at `atIndex` sits on the parser's mention boundary. */
export function isGroupMentionBoundaryBefore(value: string, atIndex: number): boolean {
  if (atIndex <= 0) return true
  const previous = runeBefore(value, atIndex)
  return !(WORD_CHAR.test(previous) || previous === '.' || previous === '@')
}

function isInsideUrlToken(value: string, atIndex: number): boolean {
  let start = atIndex
  while (start > 0 && !WHITESPACE.test(value[start - 1] ?? '')) start -= 1
  return value.slice(start, atIndex).includes(URL_SCHEME)
}

function foldQuery(query: string): string {
  return query.toLowerCase()
}

/** Case-insensitive substring match against a member name. */
export function groupMentionNameMatches(name: string, query: string): boolean {
  const clean = name.trim().toLowerCase()
  if (clean === '') return false
  const needle = foldQuery(query)
  return needle === '' || clean.includes(needle)
}

function everyoneMatches(query: string): boolean {
  return 'everyone'.includes(foldQuery(query))
}

function queryMatchesAny(
  members: readonly GroupMentionPickerMember[],
  query: string,
  everyone: boolean,
): boolean {
  if (everyone && everyoneMatches(query)) return true
  return members.some((member) => groupMentionNameMatches(member.name, query))
}

/**
 * Find the `@` token at the caret. Spaces stay inside the query while a member
 * name still matches (multi-word names); once nothing matches a spaced query
 * the picker closes. A single-word query with no match stays open so the menu
 * can show "No matching member".
 */
export function deriveGroupMentionTrigger(
  value: string,
  caret: number,
  members: readonly GroupMentionPickerMember[],
  options: GroupMentionPickerOptions = {},
): GroupMentionTrigger | null {
  const limit = options.maxQueryLength ?? GROUP_MENTION_MAX_QUERY
  const everyone = options.everyone !== false
  const safeCaret = Math.max(0, Math.min(caret, value.length))
  const minIndex = Math.max(0, safeCaret - 1 - limit)
  for (let index = safeCaret - 1; index >= minIndex; index -= 1) {
    if (value[index] !== '@') continue
    if (!isGroupMentionBoundaryBefore(value, index)) continue
    if (isInsideUrlToken(value, index)) continue
    const query = value.slice(index + 1, safeCaret)
    if (query.length > limit) continue
    if (LINE_BREAK.test(query)) continue
    if (query.includes('@')) continue
    if (!queryMatchesAny(members, query, everyone) && WHITESPACE.test(query)) continue
    return { tokenStart: index, query, tokenKey: `@:${String(index)}` }
  }
  return null
}

/** Filter room members (in room order) by substring; `@everyone` is last. */
export function filterGroupMentionCandidates<T extends GroupMentionPickerMember>(
  members: readonly T[],
  query: string,
  options: { everyone?: boolean } = {},
): GroupMentionCandidate<T>[] {
  const candidates: GroupMentionCandidate<T>[] = []
  for (const member of members) {
    const name = member.name.trim()
    if (name === '') continue
    if (!groupMentionNameMatches(name, query)) continue
    candidates.push({ kind: 'member', id: member.id, name, member })
  }
  if (options.everyone !== false && everyoneMatches(query)) {
    candidates.push({ kind: 'everyone', id: 'everyone', name: 'everyone' })
  }
  return candidates
}

/** Split a candidate name around the first case-insensitive query match. */
export function highlightGroupMentionName(name: string, query: string): GroupMentionHighlightParts {
  const clean = name.trim()
  const needle = foldQuery(query)
  if (needle === '') return { before: clean, match: '', after: '' }
  const index = clean.toLowerCase().indexOf(needle)
  if (index < 0) return { before: clean, match: '', after: '' }
  return {
    before: clean.slice(0, index),
    match: clean.slice(index, index + needle.length),
    after: clean.slice(index + needle.length),
  }
}

export function mentionTokenFor(name: string): string {
  const clean = name.trim().replace(/^@+/u, '')
  return clean === '' ? '' : `@${clean}`
}

/** Replace a typed `@query` token (`tokenStart..caret`) with `@Name `. */
export function insertGroupMentionAtToken(
  value: string,
  tokenStart: number,
  caret: number,
  name: string,
): GroupMentionInsertion | null {
  const token = mentionTokenFor(name)
  if (token === '') return null
  const start = Math.max(0, Math.min(tokenStart, value.length))
  const end = Math.max(start, Math.min(caret, value.length))
  const insertion = `${token} `
  return {
    value: value.slice(0, start) + insertion + value.slice(end),
    caret: start + insertion.length,
  }
}

/**
 * Insert a mention at the caret/selection with `appendGroupMention` spacing
 * (used by the hint-row `@` button when there is no typed token).
 */
export function insertGroupMentionAtSelection(
  value: string,
  start: number,
  end: number,
  name: string,
): GroupMentionInsertion | null {
  const token = mentionTokenFor(name)
  if (token === '') return null
  const from = Math.max(0, Math.min(start, value.length))
  const to = Math.max(from, Math.min(end, value.length))
  const prefix = from > 0 && !WHITESPACE.test(value[from - 1] ?? '') ? ' ' : ''
  const insertion = `${prefix}${token} `
  return {
    value: value.slice(0, from) + insertion + value.slice(to),
    caret: from + insertion.length,
  }
}
