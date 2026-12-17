import type { GitStatusEntry } from '@shared/client/types/git'

const GENERIC_SCOPES = new Set([
  'src', 'lib', 'app', 'internal', 'server', 'shared', 'web', 'desktop',
  'packages', 'package', 'pkg', 'cmd', 'modules', 'test', 'tests',
])

const DOC_EXTENSIONS = new Set([
  '.md', '.mdx', '.markdown', '.rst', '.txt', '.adoc',
])
const STYLE_EXTENSIONS = new Set(['.css', '.scss', '.sass', '.less', '.styl'])
const BUILD_FILES = new Set([
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package-lock.json',
  'yarn.lock', 'go.mod', 'go.sum', 'cargo.toml', 'cargo.lock',
  'pyproject.toml', 'requirements.txt', 'tsconfig.json', 'tsconfig.base.json',
  'vite.config.ts', 'vite.config.js', 'vitest.config.ts', 'webpack.config.js',
  'dockerfile', 'docker-compose.yml', 'makefile', 'cmakelists.txt',
])

type ChangeClass = 'docs' | 'test' | 'ci' | 'build' | 'style' | 'code'
type EntryAction = 'add' | 'update' | 'remove' | 'rename' | 'copy'

export interface CommitMessageInput {
  entries: readonly GitStatusEntry[]
  /** Existing composer text to keep as the subject while filling in a body. */
  draft?: string
}

function pathParts(path: string): string[] {
  return path.split('/').filter((part) => part !== '')
}

function basename(path: string): string {
  const parts = pathParts(path)
  return parts[parts.length - 1] ?? path
}

function dirname(path: string): string[] {
  const parts = pathParts(path)
  parts.pop()
  return parts
}

function extension(path: string): string {
  const name = basename(path).toLowerCase()
  const index = name.lastIndexOf('.')
  return index > 0 ? name.slice(index) : ''
}

function stemWithoutExtension(name: string): string {
  const index = name.lastIndexOf('.')
  return index > 0 ? name.slice(0, index) : name
}

function classify(path: string): ChangeClass {
  const lower = path.toLowerCase()
  const parts = lower.split('/')
  const name = parts[parts.length - 1] ?? lower
  const ext = extension(path)
  if (
    parts.some((part) => part === 'test' || part === 'tests' || part === '__tests__' || part === 'e2e') ||
    /\.(test|spec)\.[^.]+$/u.test(name) || /_test\.[^.]+$/u.test(name)
  ) {
    return 'test'
  }
  if (
    parts.includes('.github') || parts.includes('.circleci') ||
    name === 'jenkinsfile' || name.startsWith('.gitlab-ci') || name.startsWith('.azure-pipelines')
  ) {
    return 'ci'
  }
  if (BUILD_FILES.has(name) || /^(tsconfig|vite|vitest|webpack|rollup|esbuild)[.-].*\.(json|js|ts|mjs|cjs)$/u.test(name)) {
    return 'build'
  }
  if (STYLE_EXTENSIONS.has(ext)) return 'style'
  if (
    DOC_EXTENSIONS.has(ext) || parts.includes('docs') || parts.includes('doc') ||
    /^(readme|changelog|license|contributing|code_of_conduct|security|privacy|translations)([.-].*)?$/u.test(name)
  ) {
    return 'docs'
  }
  return 'code'
}

function dedupeEntries(entries: readonly GitStatusEntry[]): GitStatusEntry[] {
  const byPath = new Map<string, GitStatusEntry>()
  for (const entry of entries) {
    if (entry.area === 'conflicted') continue
    const existing = byPath.get(entry.path)
    if (existing === undefined) {
      byPath.set(entry.path, { ...entry })
      continue
    }
    const additions = (existing.additions ?? 0) + (entry.additions ?? 0)
    const deletions = (existing.deletions ?? 0) + (entry.deletions ?? 0)
    byPath.set(entry.path, {
      ...existing,
      ...(existing.additions !== undefined || entry.additions !== undefined ? { additions } : {}),
      ...(existing.deletions !== undefined || entry.deletions !== undefined ? { deletions } : {}),
      binary: existing.binary === true || entry.binary === true,
    })
  }
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path))
}

function isAdded(entry: GitStatusEntry): boolean {
  return entry.status === 'added' || entry.status === 'untracked'
}

function actionFor(entry: GitStatusEntry): EntryAction {
  if (isAdded(entry)) return 'add'
  if (entry.status === 'deleted') return 'remove'
  if (entry.status === 'renamed') return 'rename'
  if (entry.status === 'copied') return 'copy'
  return 'update'
}

function inferType(entries: readonly GitStatusEntry[], classes: readonly ChangeClass[]): string {
  const unique = new Set(classes)
  if (unique.size === 1 && classes[0] !== 'code') return classes[0] ?? 'chore'
  if (!unique.has('code')) {
    return unique.has('docs') && unique.size === 1 ? 'docs' : 'chore'
  }
  const primary = entries.filter((entry) => classify(entry.path) === 'code')
  const actions = primary.map(actionFor)
  const allAdded = primary.length > 0 && primary.every(isAdded)
  const allDeleted = primary.length > 0 && primary.every((entry) => entry.status === 'deleted')
  const allRenamed = primary.length > 0 && primary.every((entry) => entry.status === 'renamed')
  if (allAdded) return 'feat'
  if (allDeleted || allRenamed) return 'refactor'
  if (actions.includes('add')) return 'feat'
  const additions = primary.reduce((total, entry) => total + (entry.additions ?? 0), 0)
  const deletions = primary.reduce((total, entry) => total + (entry.deletions ?? 0), 0)
  if (deletions > additions * 1.5 && deletions > 0) return 'refactor'
  if (additions > deletions * 1.5 && additions > 0) return 'feat'
  return 'fix'
}

function inferScope(entries: readonly GitStatusEntry[], type: string): string | undefined {
  if (entries.length === 0) return undefined
  const directories = entries.map((entry) => dirname(entry.path))
  if (directories.some((parts) => parts.length === 0)) return undefined
  let common = directories[0] ?? []
  for (const parts of directories.slice(1)) {
    let length = 0
    while (length < common.length && length < parts.length && common[length] === parts[length]) {
      length += 1
    }
    common = common.slice(0, length)
  }
  for (let index = common.length - 1; index >= 0; index -= 1) {
    const candidate = common[index]?.toLowerCase() ?? ''
    if (candidate === '' || GENERIC_SCOPES.has(candidate)) continue
    if (candidate === type || candidate === `${type}s`) continue
    const scope = candidate.replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 24)
    if (scope !== '') return scope
  }
  return undefined
}

function humanize(value: string): string {
  const stripped = value.replace(/^[._]+/u, '')
  if (stripped === '') return value
  if (stripped === stripped.toUpperCase() && /[A-Z]/u.test(stripped)) return stripped
  return stripped
    .replace(/[._-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

function displayName(path: string): string {
  const name = basename(path)
  const stem = stemWithoutExtension(name)
  const lowerStem = stem.toLowerCase()
  const parent = dirname(path)
  if (['index', 'mod', '__init__', 'setup'].includes(lowerStem) && parent.length > 0) {
    return humanize(parent[parent.length - 1] ?? stem)
  }
  return humanize(stem)
}

function subjectPhrase(entries: readonly GitStatusEntry[], action: string): string {
  const labels: string[] = []
  for (const entry of entries) {
    const label = displayName(entry.path)
    if (label !== '' && !labels.includes(label)) labels.push(label)
    if (labels.length >= 3) break
  }
  if (entries.length === 1) {
    const entry = entries[0] as GitStatusEntry
    if (entry.status === 'renamed' && entry.oldPath !== undefined) {
      return `${action} ${displayName(entry.oldPath)} to ${displayName(entry.path)}`
    }
    return `${action} ${labels[0] ?? 'file'}`
  }
  if (entries.length === 2 && labels.length === 2) {
    return `${action} ${labels[0]} and ${labels[1]}`
  }
  if (entries.length === 3 && labels.length === 3) {
    return `${action} ${labels[0]}, ${labels[1]}, and ${labels[2]}`
  }
  return `${action} ${String(entries.length)} files`
}

function statsSuffix(entry: GitStatusEntry): string {
  if (entry.binary === true) return ' (binary)'
  const pieces: string[] = []
  if (entry.additions !== undefined && entry.additions > 0) pieces.push(`+${String(entry.additions)}`)
  if (entry.deletions !== undefined && entry.deletions > 0) pieces.push(`−${String(entry.deletions)}`)
  return pieces.length > 0 ? ` (${pieces.join('/')})` : ''
}

function entryLine(entry: GitStatusEntry): string {
  const action = actionFor(entry)
  if ((action === 'rename' || action === 'copy') && entry.oldPath !== undefined) {
    return `- ${action} ${entry.oldPath} → ${entry.path}${statsSuffix(entry)}`
  }
  return `- ${action} ${entry.path}${statsSuffix(entry)}`
}

function bodyFor(entries: readonly GitStatusEntry[]): string {
  if (entries.length < 2) return ''
  const limit = 8
  const lines = entries.slice(0, limit).map(entryLine)
  if (entries.length > limit) {
    lines.push(`- and ${String(entries.length - limit)} more files`)
  }
  return lines.join('\n')
}

function normalizeSubject(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().replace(/[.。]+$/u, '')
}

function shapeDraftSubject(
  draft: string,
  inferredType: string,
  scope: string | undefined,
): string {
  const subject = normalizeSubject(draft)
  if (/^[a-z]+(?:\([^)]+\))?!?:\s+\S/u.test(subject)) {
    return subject
  }
  const first = subject.charAt(0)
  const second = subject.charAt(1)
  const lowered = first === first.toUpperCase() && second === second.toLowerCase()
    ? first.toLowerCase() + subject.slice(1)
    : subject
  const prefix = scope === undefined ? inferredType : `${inferredType}(${scope})`
  return `${prefix}: ${lowered}`
}

/**
 * Builds a conventional commit message from the working-tree entries that
 * will be committed. The suggestion is local and deterministic so it works
 * offline and never sends repository content anywhere.
 */
export function suggestCommitMessage(input: CommitMessageInput): string {
  const entries = dedupeEntries(input.entries)
  if (entries.length === 0) return input.draft?.trim() ?? ''
  const classes = entries.map((entry) => classify(entry.path))
  const type = inferType(entries, classes)
  const scope = inferScope(entries, type)
  const draft = (input.draft ?? '').trim()
  if (draft !== '') {
    const lines = draft.split(/\r?\n/u)
    const firstLine = lines.findIndex((line) => line.trim() !== '')
    if (firstLine !== -1) {
      const bodyLines = lines.slice(firstLine + 1)
      const hasBody = bodyLines.some((line) => line.trim() !== '')
      const subject = shapeDraftSubject(lines[firstLine] ?? '', type, scope)
      const body = hasBody ? bodyLines.join('\n').trim() : bodyFor(entries)
      return body === '' ? subject : `${subject}\n\n${body}`
    }
  }
  const actions = entries.map(actionFor)
  let action = 'update'
  if (actions.every((value) => value === 'add')) action = 'add'
  else if (actions.every((value) => value === 'remove')) action = 'remove'
  else if (actions.every((value) => value === 'rename')) action = 'rename'
  const prefix = scope === undefined ? type : `${type}(${scope})`
  let subject = subjectPhrase(entries, action)
  if (prefix.length + 2 + subject.length > 72) {
    subject = `${action} ${String(entries.length)} files`
  }
  const heading = `${prefix}: ${subject}`
  const body = bodyFor(entries)
  return body === '' ? heading : `${heading}\n\n${body}`
}
