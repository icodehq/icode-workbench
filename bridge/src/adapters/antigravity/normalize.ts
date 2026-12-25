/**
 * Antigravity tool-field normalization. agy's ACP payloads use capitalised
 * argument and command field names; map them to the spellings iCode's chat
 * transcript reads while preserving canonical fields when both are sent.
 */

const TOOL_INPUT_ALIASES: Readonly<Record<string, string>> = {
  Path: 'file_path',
  AbsolutePath: 'file_path',
  TargetFile: 'file_path',
  Content: 'content',
  CodeContent: 'content',
  Url: 'url',
  Query: 'query',
  Pattern: 'pattern',
  SearchDirectory: 'directory',
  DirectoryPath: 'directory',
  Edits: 'edits',
  TargetContent: 'old_string',
  ReplacementContent: 'new_string',
  ReplacementChunks: 'edits',
}

const EDIT_ENTRY_ALIASES: Readonly<Record<string, string>> = {
  Target: 'old_string',
  Replacement: 'new_string',
  TargetContent: 'old_string',
  ReplacementContent: 'new_string',
}

// A rewrite sends Replacement (the whole file) with Target on a replacement;
// other tools (for example ask_permission's { Action, Target, Reason }) keep
// their own Target.
const EDIT_KEY_ALIASES: Readonly<Record<string, string>> = {
  ...TOOL_INPUT_ALIASES,
  ...EDIT_ENTRY_ALIASES,
}

export interface NormalizedToolState {
  toolCallId: string
  name: string
  title?: string
  kind?: string
  status?: string
  input: unknown
  command?: string
  cwd?: string
  path?: string
  diff?: string
  stdout?: string
  output?: string
  result?: unknown
  exitCode?: number
}

export interface NormalizedPermissionOption {
  optionId: string
  name: string
  kind: string
  warning?: string
}

export function normalizeAntigravityToolInput(input: unknown): unknown {
  if (!isRecord(input)) return input
  const command = firstString(
    input['CommandLine'],
    input['command_line'],
    input['commandLine'],
    input['command'],
  )
  const cwd = firstString(
    input['Cwd'],
    input['WorkingDirectory'],
    input['working_dir'],
    input['workingDir'],
    input['cwd'],
  )
  if (command !== undefined) {
    return {
      command,
      ...(cwd === undefined ? {} : { cwd }),
    }
  }
  return aliasKeys(
    input,
    Object.hasOwn(input, 'Replacement') ? EDIT_KEY_ALIASES : TOOL_INPUT_ALIASES,
  )
}

export function normalizeAntigravityToolState(
  update: Record<string, unknown>,
  previous?: NormalizedToolState,
): NormalizedToolState {
  const toolCallId = typeof update['toolCallId'] === 'string'
    ? update['toolCallId']
    : previous?.toolCallId ?? ''
  const kind = nonEmptyString(update['kind']) ?? previous?.kind
  const name = nonEmptyString(update['name']) ?? previous?.name
    ?? (kind === 'execute' ? 'execute' : kind ?? 'tool')
  const title = nonEmptyString(update['title']) ?? previous?.title
  const status = nonEmptyString(update['status']) ?? previous?.status

  const rawInput = Object.hasOwn(update, 'rawInput') ? update['rawInput'] : undefined
  const normalizedInput = rawInput === undefined
    ? previous?.input ?? {}
    : normalizeAntigravityToolInput(rawInput)
  const inputRecord = isRecord(normalizedInput) ? normalizedInput : undefined
  const command = inputRecord === undefined ? undefined : nonEmptyString(inputRecord['command'])
  const cwd = inputRecord === undefined ? undefined : nonEmptyString(inputRecord['cwd'])

  const content = Object.hasOwn(update, 'content') ? update['content'] : undefined
  const parsedContent = parseToolContent(content)
  const rawOutput = Object.hasOwn(update, 'rawOutput') ? update['rawOutput'] : undefined
  const parsedOutput = parseToolOutput(rawOutput)
  const rawInputDiff = rawInput !== undefined && isRecord(rawInput)
    ? nonEmptyString(rawInput['diff'])
    : undefined

  const locationPath = firstLocationPath(update['locations'])
  const path = locationPath ?? parsedContent.path ?? pathFromInput(normalizedInput) ?? previous?.path
  const diff = rawInputDiff ?? parsedContent.diff ?? previous?.diff
  const outputText = parsedOutput.output ?? parsedContent.text
  const stdout = parsedOutput.stdout ?? (parsedOutput.output === undefined ? undefined : parsedOutput.output)
  const result = outputText
    ?? stdout
    ?? parsedOutput.error
    ?? (rawOutput !== undefined && rawOutput !== null ? rawOutput : undefined)
    ?? previous?.result
  const exitCode = parsedOutput.exitCode ?? previous?.exitCode

  return {
    toolCallId,
    name,
    ...(title === undefined ? {} : { title }),
    ...(kind === undefined ? {} : { kind }),
    ...(status === undefined ? {} : { status }),
    input: normalizedInput,
    ...(command === undefined ? {} : { command }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(path === undefined ? {} : { path }),
    ...(diff === undefined ? {} : { diff }),
    ...(stdout === undefined ? {} : { stdout }),
    ...(outputText === undefined ? {} : { output: outputText }),
    ...(result === undefined ? {} : { result }),
    ...(exitCode === undefined ? {} : { exitCode }),
  }
}

/** Extract offered ACP permission options, including any agy security warning. */
export function normalizePermissionOptions(options: unknown): NormalizedPermissionOption[] {
  if (!Array.isArray(options)) return []
  const normalized: NormalizedPermissionOption[] = []
  for (const option of options) {
    if (!isRecord(option)) continue
    const optionId = nonEmptyString(option['optionId'])
    if (optionId === undefined) continue
    const name = nonEmptyString(option['name']) ?? optionId
    const kind = nonEmptyString(option['kind']) ?? 'other'
    const warning = securityWarningFromMeta(option['_meta'])
    normalized.push({
      optionId,
      name,
      kind,
      ...(warning === undefined ? {} : { warning }),
    })
  }
  return normalized
}

/** The first `agy.security.warning` message or title offered on a permission request. */
export function permissionSecurityWarning(options: readonly NormalizedPermissionOption[]): string | undefined {
  for (const option of options) {
    if (option.warning !== undefined) return option.warning
  }
  return undefined
}

export function permissionOptionForDecision(
  options: readonly NormalizedPermissionOption[],
  decision: 'allow' | 'always' | 'deny',
): NormalizedPermissionOption | undefined {
  if (decision === 'allow') {
    return options.find((option) => option.kind === 'allow_once')
      ?? options.find((option) => option.kind.startsWith('allow'))
  }
  if (decision === 'always') {
    return options.find((option) => option.kind === 'allow_always')
      ?? options.find((option) => option.kind === 'allow_once')
      ?? options.find((option) => option.kind.startsWith('allow'))
  }
  return options.find((option) => option.kind === 'reject_once')
    ?? options.find((option) => option.kind === 'reject_always')
    ?? options.find((option) => option.kind.startsWith('reject'))
}

function aliasKeys(
  source: Record<string, unknown>,
  aliases: Readonly<Record<string, string>>,
): Record<string, unknown> {
  let changed = false
  const aliased: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    const next = Object.hasOwn(aliases, key) ? aliases[key] : undefined
    if (next === undefined || hasCanonicalKey(source, next)) {
      aliased[key] = value
      continue
    }
    changed = true
    aliased[next] = next === 'edits' ? aliasEdits(value) : value
  }
  return changed ? aliased : source
}

function aliasEdits(value: unknown): unknown {
  return Array.isArray(value)
    ? value.map((entry) => (isRecord(entry) ? aliasKeys(entry, EDIT_ENTRY_ALIASES) : entry))
    : value
}

function hasCanonicalKey(source: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(source, key) || (key === 'file_path' && Object.hasOwn(source, 'path'))
}

function parseToolOutput(rawOutput: unknown): {
  stdout?: string
  output?: string
  exitCode?: number
  error?: string
} {
  if (typeof rawOutput === 'string') {
    return rawOutput === '' ? {} : { stdout: rawOutput, output: rawOutput }
  }
  if (!isRecord(rawOutput)) return {}
  const combined = firstString(
    rawOutput['combinedOutput'],
    rawOutput['combined_output'],
    rawOutput['CombinedOutput'],
  )
  const stdout = combined ?? firstString(rawOutput['stdout'])
  const output = combined ?? firstString(rawOutput['output'])
  const exitCode = firstNumber(rawOutput['exitCode'], rawOutput['exit_code'], rawOutput['ExitCode'])
  const error = firstString(rawOutput['error'])
  return {
    ...(stdout === undefined ? {} : { stdout }),
    ...(output === undefined ? {} : { output }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(error === undefined ? {} : { error }),
  }
}

function parseToolContent(content: unknown): { text?: string; diff?: string; path?: string } {
  if (!Array.isArray(content)) return {}
  const texts: string[] = []
  const diffs: string[] = []
  let path: string | undefined
  for (const entry of content) {
    if (!isRecord(entry)) continue
    if (entry['type'] === 'content') {
      const block = isRecord(entry['content']) ? entry['content'] : undefined
      if (block?.['type'] === 'text' && typeof block['text'] === 'string') {
        texts.push(block['text'])
      }
      continue
    }
    if (entry['type'] === 'diff') {
      const diffPath = nonEmptyString(entry['path'])
      if (diffPath !== undefined && path === undefined) path = diffPath
      const oldText = typeof entry['oldText'] === 'string' ? entry['oldText'] : ''
      const newText = typeof entry['newText'] === 'string' ? entry['newText'] : ''
      diffs.push(formatDiff(diffPath ?? 'file', oldText, newText))
    }
  }
  return {
    ...(texts.length === 0 ? {} : { text: texts.join('') }),
    ...(diffs.length === 0 ? {} : { diff: diffs.join('\n') }),
    ...(path === undefined ? {} : { path }),
  }
}

function formatDiff(path: string, oldText: string, newText: string): string {
  const lines = [`--- ${path}`, `+++ ${path}`]
  appendDiffLines(lines, '-', oldText)
  appendDiffLines(lines, '+', newText)
  return lines.join('\n')
}

function appendDiffLines(lines: string[], prefix: string, text: string): void {
  if (text === '') return
  const parts = text.split('\n')
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop()
  for (const part of parts) lines.push(`${prefix}${part}`)
}

function firstLocationPath(locations: unknown): string | undefined {
  if (!Array.isArray(locations)) return undefined
  const first = locations[0]
  return isRecord(first) ? nonEmptyString(first['path']) : undefined
}

function pathFromInput(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined
  return firstString(input['file_path'], input['path'], input['directory'], input['url'])
}

/** Read an `_meta['agy.security.warning']` message or title, capped for the card. */
export function securityWarningFromMeta(meta: unknown): string | undefined {
  if (!isRecord(meta)) return undefined
  const warning = meta['agy.security.warning']
  if (!isRecord(warning)) return undefined
  const text = firstString(warning['message'], warning['title'])?.trim()
  if (text === undefined || text === '') return undefined
  return text.length > 512 ? text.slice(0, 512) : text
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function firstNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
