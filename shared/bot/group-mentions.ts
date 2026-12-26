/**
 * Pure mention helpers shared by the group composer, transcript display, and
 * tests. They mirror the server parser: mentions outside code spans and fenced
 * code blocks match active member names case-insensitively using longest-match
 * precedence, with `@everyone` available for owner posts only.
 */

export interface GroupMentionMember {
  id: string
  name: string
}

export interface GroupMentionMatch {
  /** UTF-16 start offset of the `@`. */
  start: number
  /** UTF-16 end offset (exclusive). */
  end: number
  raw: string
  kind: 'member' | 'everyone'
  memberId?: string
  name?: string
}

export interface GroupMentionSegment {
  type: 'text' | 'mention'
  text: string
  match?: GroupMentionMatch
}

const WORD_CHAR = /[\p{L}\p{N}_]/u
const FENCE_CHARS = new Set(['`', '~'])

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && char !== '' && WORD_CHAR.test(char)
}

function spacesLike(value: string): string {
  let out = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    out += char === '\n' || char === '\r' ? char : ' '
  }
  return out
}

function maskInlineCode(line: string): string {
  if (!line.includes('`')) return line
  let out = ''
  let index = 0
  while (index < line.length) {
    if (line[index] !== '`') {
      out += line[index]
      index += 1
      continue
    }
    let openCount = 0
    while (line[index + openCount] === '`') openCount += 1
    let search = index + openCount
    let closeStart = -1
    let closeLen = 0
    while (search < line.length) {
      if (line[search] !== '`') {
        search += 1
        continue
      }
      let runLen = 0
      while (line[search + runLen] === '`') runLen += 1
      if (runLen === openCount) {
        closeStart = search
        closeLen = runLen
        break
      }
      search += runLen
    }
    if (closeStart < 0) {
      out += line.slice(index, index + openCount)
      index += openCount
      continue
    }
    out += spacesLike(line.slice(index, closeStart + closeLen))
    index = closeStart + closeLen
  }
  return out
}

/** Replace fenced code blocks and inline code spans with spaces (same length). */
export function maskGroupMentionsCode(text: string): string {
  const lines = text.split(/(?<=\n)/)
  let out = ''
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  for (const line of lines) {
    const trimmed = line.replace(/^[ \t]+/, '')
    if (!inFence) {
      const first = trimmed[0]
      if (first !== undefined && FENCE_CHARS.has(first)) {
        let count = 0
        while (trimmed[count] === first) count += 1
        if (count >= 3) {
          inFence = true
          fenceChar = first
          fenceLen = count
          out += spacesLike(line)
          continue
        }
      }
      out += maskInlineCode(line)
      continue
    }
    const trimmedNoNL = trimmed.replace(/[\r\n]+$/, '')
    let closes = false
    if (trimmedNoNL[0] === fenceChar) {
      let count = 0
      while (trimmedNoNL[count] === fenceChar) count += 1
      if (count >= fenceLen && trimmedNoNL.slice(count).trim() === '') closes = true
    }
    out += spacesLike(line)
    if (closes) inFence = false
  }
  return out
}

function foldName(value: string): string {
  return value.trim().toLocaleLowerCase()
}

/**
 * Find mention spans in text. Matches inside code are ignored, `@everyone`
 * is only recognized when `everyone` is enabled (owner posts), and the
 * longest member name that fits at each `@` wins.
 */
export function findGroupMentions(
  text: string,
  members: readonly GroupMentionMember[],
  options: { everyone?: boolean } = {},
): GroupMentionMatch[] {
  const masked = maskGroupMentionsCode(text)
  const sorted = [...members]
    .filter((member) => member.name.trim() !== '')
    .sort((left, right) => {
      const lengthDiff = right.name.length - left.name.length
      if (lengthDiff !== 0) return lengthDiff
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    })
  const matches: GroupMentionMatch[] = []
  const everyoneEnabled = options.everyone !== false
  let index = 0
  while (index < masked.length) {
    if (masked[index] !== '@') {
      index += 1
      continue
    }
    if (index > 0) {
      const previous = masked[index - 1]
      if (isWordChar(previous) || previous === '.' || previous === '@') {
        index += 1
        continue
      }
    }
    if (everyoneEnabled && masked.slice(index, index + 9).toLowerCase() === '@everyone') {
      const after = masked[index + 9]
      if (!isWordChar(after)) {
        matches.push({
          start: index,
          end: index + 9,
          raw: text.slice(index, index + 9),
          kind: 'everyone',
        })
        index += 9
        continue
      }
    }
    let matched = false
    for (const member of sorted) {
      const name = member.name.trim()
      const end = index + 1 + name.length
      if (end > masked.length) continue
      if (masked.slice(index + 1, end).toLocaleLowerCase() !== foldName(name)) continue
      if (isWordChar(masked[end])) continue
      matches.push({
        start: index,
        end,
        raw: text.slice(index, end),
        kind: 'member',
        memberId: member.id,
        name,
      })
      index = end
      matched = true
      break
    }
    if (!matched) index += 1
  }
  return matches
}

/** Unique mentioned member IDs in first-mention order (excludes `@everyone`). */
export function mentionedGroupMemberIds(
  text: string,
  members: readonly GroupMentionMember[],
  options: { everyone?: boolean } = {},
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const match of findGroupMentions(text, members, options)) {
    if (match.kind !== 'member' || match.memberId === undefined) continue
    if (seen.has(match.memberId)) continue
    seen.add(match.memberId)
    out.push(match.memberId)
  }
  return out
}

/** Split text into plain and mention segments for rendering owner posts. */
export function splitGroupMentions(
  text: string,
  members: readonly GroupMentionMember[],
): GroupMentionSegment[] {
  const matches = findGroupMentions(text, members, { everyone: true })
  if (matches.length === 0) return [{ type: 'text', text }]
  const segments: GroupMentionSegment[] = []
  let cursor = 0
  for (const match of matches) {
    if (match.start > cursor) {
      segments.push({ type: 'text', text: text.slice(cursor, match.start) })
    }
    segments.push({
      type: 'mention',
      text: text.slice(match.start, match.end),
      match,
    })
    cursor = match.end
  }
  if (cursor < text.length) {
    segments.push({ type: 'text', text: text.slice(cursor) })
  }
  return segments
}

/** Append a mention chip to a composer draft, keeping word spacing tidy. */
export function appendGroupMention(draft: string, name: string): string {
  const clean = name.trim().replace(/^@+/, '')
  if (clean === '') return draft
  const prefix = draft !== '' && !/\s$/.test(draft) ? ' ' : ''
  return `${draft}${prefix}@${clean} `
}
