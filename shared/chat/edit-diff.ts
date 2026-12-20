import { diffTextStats, type ChatDiffLine } from './diff'

export type ChatFileChangeKind = 'added' | 'deleted' | 'edited' | 'renamed'

export interface ChatFileChange {
  path: string
  oldPath?: string
  changeKind: ChatFileChangeKind
  diff: string
  additions: number
  deletions: number
}

const MAX_EDIT_LINES = 2_000
const MAX_EDIT_CHARS = 96_000
const MAX_DIFF_CELLS = 200_000
const DIFF_GAP = '⋯'
const DIFF_TRUNCATED = '… diff truncated …'

const EDIT_TOOL_NAMES = new Set([
  'edit',
  'multiedit',
  'multi_edit',
  'write',
  'str_replace',
  'apply_patch',
  'patch',
])

const PATCH_FILE_METADATA = /^(?:index |new file mode |deleted file mode |similarity index |dissimilarity index |old mode |new mode |rename from |rename to |copy from |copy to )/u

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string') return value
  }
  return undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function isEditToolName(name: string): boolean {
  return EDIT_TOOL_NAMES.has(name.trim().toLowerCase())
}

export function fileChangeLabel(kind: ChatFileChangeKind | undefined): string {
  switch (kind) {
    case 'added': return 'Added'
    case 'deleted': return 'Deleted'
    case 'renamed': return 'Renamed'
    default: return 'Edited'
  }
}

function normalizeChangeKind(value: unknown): ChatFileChangeKind {
  if (typeof value === 'string') {
    const kind = value.toLowerCase()
    if (kind === 'add' || kind === 'added' || kind === 'create' || kind === 'created') return 'added'
    if (kind === 'delete' || kind === 'deleted' || kind === 'remove' || kind === 'removed') return 'deleted'
    if (kind === 'rename' || kind === 'renamed' || kind === 'move' || kind === 'moved') return 'renamed'
  }
  return 'edited'
}

function splitContent(value: string): { lines: string[]; truncated: boolean } {
  if (value === '') return { lines: [], truncated: false }
  const truncated = value.length > MAX_EDIT_CHARS
  const body = truncated ? value.slice(0, MAX_EDIT_CHARS) : value
  const lines = body.split(/\r?\n/u)
  if (body.endsWith('\n') && lines.length > 0) lines.pop()
  if (lines.length > MAX_EDIT_LINES) {
    return { lines: lines.slice(0, MAX_EDIT_LINES), truncated: true }
  }
  return { lines, truncated }
}

function rawContext(text: string): ChatDiffLine { return { kind: 'context', text } }
function rawAdd(text: string): ChatDiffLine { return { kind: 'add', text } }
function rawDel(text: string): ChatDiffLine { return { kind: 'del', text } }

function lcsDiff(original: string[], modified: string[]): ChatDiffLine[] {
  if (original.length * modified.length > MAX_DIFF_CELLS) {
    return prefixSuffixDiff(original, modified)
  }
  const width = modified.length + 1
  const dp = new Uint32Array((original.length + 1) * width)
  for (let i = original.length - 1; i >= 0; i -= 1) {
    for (let j = modified.length - 1; j >= 0; j -= 1) {
      dp[i * width + j] = original[i] === modified[j]
        ? (dp[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(dp[(i + 1) * width + j] ?? 0, dp[i * width + j + 1] ?? 0)
    }
  }
  const lines: ChatDiffLine[] = []
  let oldIndex = 0
  let newIndex = 0
  while (oldIndex < original.length && newIndex < modified.length) {
    if (original[oldIndex] === modified[newIndex]) {
      lines.push(rawContext(original[oldIndex] ?? ''))
      oldIndex += 1
      newIndex += 1
    } else if ((dp[(oldIndex + 1) * width + newIndex] ?? 0) >= (dp[oldIndex * width + newIndex + 1] ?? 0)) {
      lines.push(rawDel(original[oldIndex] ?? ''))
      oldIndex += 1
    } else {
      lines.push(rawAdd(modified[newIndex] ?? ''))
      newIndex += 1
    }
  }
  while (oldIndex < original.length) {
    lines.push(rawDel(original[oldIndex] ?? ''))
    oldIndex += 1
  }
  while (newIndex < modified.length) {
    lines.push(rawAdd(modified[newIndex] ?? ''))
    newIndex += 1
  }
  return lines
}

function prefixSuffixDiff(original: string[], modified: string[]): ChatDiffLine[] {
  let prefix = 0
  while (
    prefix < original.length &&
    prefix < modified.length &&
    original[prefix] === modified[prefix]
  ) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix + prefix < original.length &&
    suffix + prefix < modified.length &&
    original[original.length - suffix - 1] === modified[modified.length - suffix - 1]
  ) {
    suffix += 1
  }
  const lines: ChatDiffLine[] = []
  for (let index = 0; index < prefix; index += 1) {
    lines.push(rawContext(original[index] ?? ''))
  }
  for (let index = prefix; index < original.length - suffix; index += 1) {
    lines.push(rawDel(original[index] ?? ''))
  }
  for (let index = prefix; index < modified.length - suffix; index += 1) {
    lines.push(rawAdd(modified[index] ?? ''))
  }
  for (let index = original.length - suffix; index < original.length; index += 1) {
    lines.push(rawContext(original[index] ?? ''))
  }
  return lines
}

function renderDiffLines(lines: ChatDiffLine[], truncated: boolean): {
  diff: string
  additions: number
  deletions: number
} {
  const output: string[] = []
  let additions = 0
  let deletions = 0
  for (const line of lines) {
    if (line.kind === 'add') {
      additions += 1
      output.push('+' + line.text)
    } else if (line.kind === 'del') {
      deletions += 1
      output.push('-' + line.text)
    } else if (line.kind === 'meta') {
      output.push(line.text)
    } else {
      output.push(' ' + line.text)
    }
  }
  if (truncated) output.push(DIFF_TRUNCATED)
  return { diff: output.join('\n'), additions, deletions }
}

function changeFromSnippet(
  oldValue: string,
  newValue: string,
  path: string,
  changeKind: ChatFileChangeKind = 'edited',
): ChatFileChange | null {
  const original = splitContent(oldValue)
  const modified = splitContent(newValue)
  const lines = lcsDiff(original.lines, modified.lines)
  const truncated = original.truncated || modified.truncated
  const rendered = renderDiffLines(lines, truncated)
  if (rendered.additions === 0 && rendered.deletions === 0 && oldValue === newValue) return null
  return { path, changeKind, ...rendered }
}

function changeFromWholeFile(
  content: string,
  path: string,
  changeKind: ChatFileChangeKind,
  mode: 'add' | 'del',
): ChatFileChange {
  const source = splitContent(content)
  const lines = source.lines.map((text) => mode === 'add' ? rawAdd(text) : rawDel(text))
  const rendered = renderDiffLines(lines, source.truncated)
  return { path, changeKind, ...rendered }
}

function pathFromInput(input: Record<string, unknown>): string | undefined {
  return firstString(input['file_path'], input['filePath'], input['path'], input['file'], input['filename'])
}

function pathFromHeader(line: string): string | null {
  const value = (line.slice(4).split('\t')[0] ?? '').trim()
  if (value === '' || value === '/dev/null') return null
  return value.replace(/^[ab]\//u, '')
}

function gitHeaderPaths(line: string): { oldPath: string | null; newPath: string | null } {
  const rest = line.slice('diff --git '.length)
  const split = rest.lastIndexOf(' b/')
  if (split === -1) return { oldPath: null, newPath: null }
  return {
    oldPath: rest.slice(0, split).replace(/^a\//u, '') || null,
    newPath: rest.slice(split + 1).replace(/^b\//u, '') || null,
  }
}

interface PatchSection {
  oldPath: string | null
  newPath: string | null
  fromGit: boolean
  hasHeaderPair: boolean
  lines: string[]
}

function parseUnifiedPatch(value: string, fallbackPath?: string): ChatFileChange[] {
  const source = splitContent(value)
  if (source.lines.length === 0) return []
  const rows = source.lines
  const hasStructure = rows.some((line, index) =>
    line.startsWith('diff --git ') ||
    line.startsWith('@@') ||
    (line.startsWith('--- ') && (rows[index + 1] ?? '').startsWith('+++ ')))
  const sections: PatchSection[] = []
  const start = (): PatchSection => {
    const section: PatchSection = {
      oldPath: null,
      newPath: null,
      fromGit: false,
      hasHeaderPair: false,
      lines: [],
    }
    sections.push(section)
    return section
  }
  let current: PatchSection | null = null
  let inHunk = false
  if (!hasStructure) {
    current = start()
    current.lines = [...rows]
    inHunk = true
  }
  for (let index = 0; index < rows.length && hasStructure; index += 1) {
    const line = rows[index] ?? ''
    if (line.startsWith('diff --git ')) {
      current = start()
      current.fromGit = true
      const paths = gitHeaderPaths(line)
      current.oldPath = paths.oldPath
      current.newPath = paths.newPath
      inHunk = false
      continue
    }
    const next = rows[index + 1] ?? ''
    const headerPair = line.startsWith('--- ') && next.startsWith('+++ ') &&
      (!inHunk || (rows[index + 2] ?? '').startsWith('@@'))
    if (headerPair) {
      if (current === null || current.hasHeaderPair || current.lines.length > 0) {
        current = start()
      }
      current.hasHeaderPair = true
      current.oldPath = pathFromHeader(line)
      current.newPath = pathFromHeader(next)
      inHunk = false
      index += 1
      continue
    }
    if (line.startsWith('@@')) {
      inHunk = true
      current ??= start()
      current.lines.push(line)
      continue
    }
    if (PATCH_FILE_METADATA.test(line)) {
      inHunk = false
      continue
    }
    if (inHunk && current !== null) current.lines.push(line)
  }
  const files: ChatFileChange[] = []
  for (const section of sections) {
    let truncated = source.truncated
    const lines: ChatDiffLine[] = []
    const body = [...section.lines]
    while (body.length > 0 && body[body.length - 1] === '') body.pop()
    for (const raw of body) {
      if (raw.startsWith('@@')) {
        lines.push({ kind: 'meta', text: raw })
      } else if (raw.startsWith('\\')) {
        lines.push({ kind: 'meta', text: raw })
      } else if (raw.startsWith('+')) {
        lines.push(rawAdd(raw.slice(1)))
      } else if (raw.startsWith('-')) {
        lines.push(rawDel(raw.slice(1)))
      } else if (raw.startsWith(' ')) {
        lines.push(rawContext(raw.slice(1)))
      } else {
        lines.push(rawContext(raw))
      }
    }
    if (lines.length > MAX_EDIT_LINES) {
      lines.length = MAX_EDIT_LINES
      truncated = true
    }
    const named = section.oldPath !== null || section.newPath !== null
    let path = section.newPath ?? section.oldPath ?? fallbackPath ?? 'file'
    let oldPath: string | undefined
    let changeKind: ChatFileChangeKind = 'edited'
    if (section.hasHeaderPair || section.fromGit) {
      if (section.oldPath === null && section.newPath !== null) {
        changeKind = 'added'
      } else if (section.newPath === null && section.oldPath !== null) {
        changeKind = 'deleted'
      } else if (
        section.oldPath !== null &&
        section.newPath !== null &&
        section.oldPath !== section.newPath
      ) {
        path = section.newPath
        if (section.fromGit) {
          changeKind = 'renamed'
          oldPath = section.oldPath
        }
      }
    }
    if (!named && lines.length === 0) continue
    const rendered = renderDiffLines(lines, truncated)
    files.push({
      path,
      ...(oldPath === undefined ? {} : { oldPath }),
      changeKind,
      ...rendered,
    })
  }
  return files
}

function changeFromChangeEntry(entry: unknown, fallbackPath?: string): ChatFileChange[] {
  const change = record(entry)
  if (change === null) return []
  const path = firstString(change['path'], change['filePath'], change['file_path'], fallbackPath)
  if (path === undefined) return []
  const kindRecord = record(change['kind'])
  const kindType = firstString(kindRecord?.['type'], change['kind'], change['changeKind']) ?? 'update'
  const movePath = firstString(kindRecord?.['move_path'], kindRecord?.['movePath'], change['movePath'])
  const patch = firstString(change['diff'], change['patch']) ?? ''
  const normalized = normalizeChangeKind(kindType)
  if (normalized === 'added' || normalized === 'deleted') {
    const file = changeFromWholeFile(
      patch,
      movePath ?? path,
      normalized,
      normalized === 'added' ? 'add' : 'del',
    )
    return [file]
  }
  if (patch.trim() === '') {
    return [{
      path: movePath ?? path,
      ...(movePath === undefined ? {} : { oldPath: path }),
      changeKind: movePath === undefined ? 'edited' : 'renamed',
      diff: '',
      additions: 0,
      deletions: 0,
    }]
  }
  const parsed = parseUnifiedPatch(patch, path)
  if (parsed.length === 0) {
    return [{
      path: movePath ?? path,
      ...(movePath === undefined ? {} : { oldPath: path }),
      changeKind: movePath === undefined ? 'edited' : 'renamed',
      diff: '',
      additions: 0,
      deletions: 0,
    }]
  }
  return parsed.map((file) => {
    if (movePath !== undefined) {
      return {
        ...file,
        path: movePath,
        oldPath: path,
        changeKind: 'renamed',
      }
    }
    if (file.path === 'file') return { ...file, path }
    return file
  })
}

function multiEditChange(input: Record<string, unknown>, path: string): ChatFileChange | null {
  if (!Array.isArray(input['edits'])) return null
  const parts: ChatFileChange[] = []
  for (const entry of input['edits']) {
    const edit = record(entry)
    if (edit === null) continue
    const oldValue = firstString(
      edit['old_string'], edit['oldString'], edit['old_text'], edit['oldText'], edit['old_str'], edit['old'],
    )
    const newValue = firstString(
      edit['new_string'], edit['newString'], edit['new_text'], edit['newText'], edit['new_str'], edit['new'],
    )
    if (oldValue === undefined && newValue === undefined) continue
    const change = changeFromSnippet(oldValue ?? '', newValue ?? '', path)
    if (change !== null) parts.push(change)
  }
  if (parts.length === 0) return null
  let additions = 0
  let deletions = 0
  const diffs: string[] = []
  for (const part of parts) {
    additions += part.additions
    deletions += part.deletions
    if (part.diff !== '') diffs.push(part.diff)
  }
  return {
    path,
    changeKind: 'edited',
    diff: diffs.join('\n' + DIFF_GAP + '\n'),
    additions,
    deletions,
  }
}

/**
 * Derive a file-change card from an agent's edit tool input. This keeps
 * historical transcripts and providers without native file-change events
 * showing the same green/red diff rows as Claude Code and Orca.
 */
export function deriveEditToolChanges(
  name: string,
  input: unknown,
  options: { resultText?: string } = {},
): ChatFileChange[] {
  if (!isEditToolName(name)) return []
  const tool = name.trim().toLowerCase()
  if (typeof input === 'string') {
    return parseUnifiedPatch(input)
  }
  const value = record(input)
  if (value === null) return []
  if (Array.isArray(value['changes'])) {
    const changes = value['changes'].flatMap((entry) => changeFromChangeEntry(entry))
    if (changes.length > 0) return changes
  }
  const patchText = firstString(value['patch'], value['diff'])
  if (patchText !== undefined) {
    const parsed = parseUnifiedPatch(patchText, pathFromInput(value))
    if (parsed.length > 0) return parsed
  }
  const path = pathFromInput(value)
  if (Array.isArray(value['edits'])) {
    const change = multiEditChange(value, path ?? 'file')
    return change === null ? [] : [change]
  }
  const oldValue = firstString(
    value['old_string'], value['oldString'], value['old_text'], value['oldText'], value['old_str'], value['old'],
  )
  const contentValue = firstString(value['content'], value['file_text'], value['fileText'])
  const newValue = firstString(
    value['new_string'], value['newString'], value['new_text'], value['newText'], value['new_str'], value['new'],
  ) ?? contentValue
  if (tool === 'write' || (oldValue === undefined && contentValue !== undefined)) {
    if (contentValue === undefined) return []
    const resultText = options.resultText ?? ''
    const created = value['command'] === 'create'
      || value['type'] === 'create'
      || /File created successfully/iu.test(resultText)
    return [changeFromWholeFile(contentValue, path ?? 'file', created ? 'added' : 'edited', 'add')]
  }
  if (oldValue === undefined && newValue === undefined) return []
  const change = changeFromSnippet(oldValue ?? '', newValue ?? '', path ?? 'file')
  return change === null ? [] : [change]
}

/** Normalize any provider's `file.changed` payload into visible file rows. */
export function fileChangesFromEventPayload(payload: unknown): ChatFileChange[] {
  const data = record(payload)
  if (data === null) return []
  if (Array.isArray(data['changes'])) {
    const changes = data['changes'].flatMap((entry) => changeFromChangeEntry(entry))
    if (changes.length > 0) return changes
  }
  const path = firstString(data['path'], data['filePath'], data['file_path'])
  if (path === undefined || path === '') return []
  const diff = firstString(data['diff'], data['patch']) ?? ''
  const changeKind = normalizeChangeKind(
    firstString(data['changeKind'], data['change_kind']) ?? record(data['kind'])?.['type'] ?? data['kind'],
  )
  const oldPath = firstString(data['oldPath'], data['old_path'])
  const stats = diff !== '' ? diffTextStats(diff) : { additions: 0, deletions: 0 }
  const additions = numberValue(data['additions']) ?? stats.additions
  const deletions = numberValue(data['deletions']) ?? stats.deletions
  return [{
    path,
    ...(oldPath === undefined || oldPath === '' ? {} : { oldPath }),
    changeKind,
    diff,
    additions,
    deletions,
  }]
}
