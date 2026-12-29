import type { CommandTrigger } from '../command-picker'

export type ComposerPicker =
  | { kind: 'mention'; query: string; tokenStart: number; tokenKey: string }
  | { kind: 'command'; trigger: CommandTrigger; query: string; tokenStart: number; tokenKey: string }
  | {
    kind: 'member'
    query: string
    tokenStart: number
    tokenKey: string
    /** `typed` follows an `@` in the draft; `button` opens from the hint-row `@` button. */
    source: 'typed' | 'button'
  }

const LEADING_COMMAND_TRIGGER = /^\/(\S*)$/u
const MID_COMMAND_TRIGGER = /\s\/(\S*)$/u
const MENTION_TRIGGER = /(?:^|\s)@(\S*)$/u
const SKILL_SIGIL_TRIGGER = /(?:^|\s)\$(\S*)$/u
const COMMON_ENV_VARS = new Set(
  'PATH HOME USER SHELL PWD TMPDIR TEMP TMP LANG TERM XDG_CONFIG_HOME'.split(' '),
)

/** Match a caret `$` skill query, leaving shell forms like `$HOME` as prose. */
function matchSkillSigil(before: string): string | null {
  const query = before.match(SKILL_SIGIL_TRIGGER)?.[1] ?? null
  if (query === null || query === '') return query
  const name = query.match(/^[\w:-]*/u)?.[0] ?? ''
  if (name === '' || name === '_' || /^[-\d]/u.test(name)) return null
  return !/[a-z]/u.test(name) && COMMON_ENV_VARS.has(name.toUpperCase()) ? null : query
}

/** The `/`, `$`, or `@` token the caret sits in, the way Orca opens its pickers from typed text. */
export function deriveComposerPicker(
  value: string,
  caret: number,
  skillSigil: '$' | '/',
): ComposerPicker | null {
  const before = value.slice(0, caret)
  const command = before.match(LEADING_COMMAND_TRIGGER) ?? before.match(MID_COMMAND_TRIGGER)
  if (command !== null) {
    const query = command[1] ?? ''
    const tokenStart = before.length - query.length - 1
    return { kind: 'command', trigger: '/', query, tokenStart, tokenKey: `/:${String(tokenStart)}` }
  }
  if (skillSigil === '$') {
    const query = matchSkillSigil(before)
    if (query !== null) {
      const tokenStart = before.length - query.length - 1
      return { kind: 'command', trigger: '$', query, tokenStart, tokenKey: `$:${String(tokenStart)}` }
    }
  }
  const mention = before.match(MENTION_TRIGGER)
  if (mention !== null) {
    const query = mention[1] ?? ''
    const tokenStart = before.length - query.length - 1
    return { kind: 'mention', query, tokenStart, tokenKey: `@:${String(tokenStart)}` }
  }
  return null
}

export function mentionPathParts(path: string): { name: string; parent: string; folder: boolean } {
  const folder = path.endsWith('/')
  const clean = folder ? path.slice(0, -1) : path
  const slash = clean.lastIndexOf('/')
  return {
    folder,
    name: `${clean.slice(slash + 1)}${folder ? '/' : ''}`,
    parent: slash === -1 ? '' : clean.slice(0, slash + 1),
  }
}

/** Quote the rare path that a bare `@` token cannot hold, the way Orca writes it. */
export function formatMentionPath(path: string): string {
  if (!/[\s@]/u.test(path) && !/^["']/u.test(path)) return `@${path}`
  if (!path.includes('"')) return `@"${path}"`
  if (!path.includes("'")) return `@'${path}'`
  return `@"${path.replaceAll('"', '\\"')}"`
}

export function draftKey(hostId: string, sessionId: string): string {
  return `icode.chat.draft.${hostId}.${sessionId}`
}

export function readDraft(hostId: string, sessionId: string): string {
  try {
    return localStorage.getItem(draftKey(hostId, sessionId)) ?? ''
  } catch {
    return ''
  }
}

export function writeDraft(hostId: string, sessionId: string, value: string): void {
  try {
    if (value === '') localStorage.removeItem(draftKey(hostId, sessionId))
    else localStorage.setItem(draftKey(hostId, sessionId), value)
  } catch {
    // Storage can be unavailable; the draft still lives in the pane.
  }
}
