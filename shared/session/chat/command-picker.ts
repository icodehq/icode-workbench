import type { ChatCommand } from '../../client/types/chat'

/** The character that opens the command picker: every agent uses `/`. */
export type CommandTrigger = '/' | '$'

export type CommandSection = 'commands' | 'skills'

/** One row in the composer's command menu. */
export interface CommandPickerItem {
  /** Row identity: name alone is not unique across scopes. */
  id: string
  command: ChatCommand
  /** The form the agent invokes, e.g. `/review` or `$deploy`. */
  token: string
  section: CommandSection
  /** Secondary line, e.g. a skill file path. */
  annotation?: string
  /** Right-aligned skill scope, e.g. Project or Personal. */
  scopeLabel?: string
  rank: number
}

const COMMAND_LIMIT = 50
const SKILL_LIMIT = 100

/** Codex invokes skills with `$`; every other harness uses `/`. */
export function skillSigilFor(harness: string | null | undefined): '$' | '/' {
  return harness === 'codex' ? '$' : '/'
}

/** The agent-reported scope in the user's words; unknown scopes pass through. */
export function commandScopeLabel(scope: string | null | undefined): string | undefined {
  switch (scope?.toLowerCase()) {
    case undefined:
    case '':
      return undefined
    case 'repo':
    case 'project':
      return 'Project'
    case 'home':
    case 'user':
    case 'personal':
      return 'Personal'
    case 'bundled':
    case 'system':
    case 'builtin':
      return 'Built-in'
    case 'plugin':
      return 'Plugin'
    default:
      return scope ?? undefined
  }
}

export interface BuildCommandPickerOptions {
  trigger: CommandTrigger
  skillSigil: '$' | '/'
}

/**
 * Merges commands and skills into the sections Orca shows: commands first,
 * skills second, with an exact name always beating a fuzzy match elsewhere.
 */
export function buildCommandPickerItems(
  commands: readonly ChatCommand[],
  query: string,
  options: BuildCommandPickerOptions,
): CommandPickerItem[] {
  const normalized = query.trim().toLowerCase()
  const sharedSigil = options.skillSigil === '/'
  const skillNames = new Set(
    commands.filter((command) => command.kind === 'skill').map((command) => command.name),
  )
  const commandNames = new Set(
    commands.filter((command) => command.kind !== 'skill').map((command) => command.name),
  )

  const commandItems: CommandPickerItem[] = []
  const skillItems: CommandPickerItem[] = []
  commands.forEach((command, index) => {
    const skill = command.kind === 'skill'
    if (options.trigger === '$' && !skill) return
    const rank = matchRank(command, normalized, options.trigger === '/' || !skill)
    if (rank === null) return
    // With a shared sigil the command wins and the namesake skill stays hidden.
    if (skill && sharedSigil && commandNames.has(command.name)) return
    const token = `${skill ? options.skillSigil : '/'}${command.name}`
    const item: CommandPickerItem = {
      id: `${command.kind}:${command.path ?? command.name}`,
      command,
      token,
      section: skill ? 'skills' : 'commands',
      ...(skill && command.path !== undefined && command.path !== ''
        ? { annotation: command.path }
        : {}),
      ...(skill && commandScopeLabel(command.scope) !== undefined
        ? { scopeLabel: commandScopeLabel(command.scope) }
        : {}),
      ...(sharedSigil && !skill && skillNames.has(command.name)
        ? { annotation: 'Also a skill name - agent decides' }
        : {}),
      rank: rank ?? index,
    }
    if (skill) skillItems.push(item)
    else commandItems.push(item)
  })

  const ordered = (items: CommandPickerItem[]): CommandPickerItem[] =>
    normalized === ''
      ? items.slice()
      : items.slice().sort((a, b) => a.rank - b.rank)

  return [
    ...ordered(commandItems).slice(0, COMMAND_LIMIT),
    ...ordered(skillItems).slice(0, SKILL_LIMIT),
  ]
}

/**
 * The row Enter should land on. The list is sectioned, so the best-ranked
 * item is not always index 0.
 */
export function preferredCommandPickerIndex(
  items: readonly CommandPickerItem[],
  query: string,
): number {
  const normalized = query.trim().toLowerCase()
  if (normalized === '') return 0
  let best = 0
  let bestRank = Number.POSITIVE_INFINITY
  items.forEach((item, index) => {
    const rank = matchRank(item.command, normalized, true)
    if (rank !== null && rank < bestRank) {
      bestRank = rank
      best = index
    }
  })
  return best
}

function matchRank(
  command: ChatCommand,
  query: string,
  matchDescription: boolean,
): number | null {
  if (query === '') return 0
  let rank = nameRank(command.name.toLowerCase(), query)
  for (const alias of command.aliases ?? []) {
    const aliasRank = nameRank(alias.toLowerCase(), query)
    // A provider's own name match outranks an alias match of the same tier.
    if (aliasRank !== null && (rank === null || aliasRank + 0.5 < rank)) {
      rank = aliasRank + 0.5
    }
  }
  if (rank !== null) return rank
  if (matchDescription && command.description?.toLowerCase().includes(query) === true) {
    return 4
  }
  return null
}

function nameRank(name: string, query: string): number | null {
  if (name === query) return 0
  if (name.startsWith(query)) return 1
  if (name.includes(query)) return 2
  return isSubsequence(query, name) ? 3 : null
}

function isSubsequence(query: string, value: string): boolean {
  if (query === '') return true
  let queryIndex = 0
  for (const character of value) {
    if (character === query[queryIndex]) queryIndex += 1
    if (queryIndex === query.length) return true
  }
  return false
}
