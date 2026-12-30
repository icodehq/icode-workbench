/**
 * File-link path parsing and worktree resolution.
 *
 * Adapted from Orca (MIT, Copyright (c) 2026 Lovecast Inc.),
 * `shared/file-links/file-link-location.ts`, `file-link-path-normalization.ts`,
 * `file-uri-path.ts`, and `terminal-file-url-target.ts`.
 */

export type ParsedTerminalFileLink = {
  pathText: string
  line: number | null
  column: number | null
  startIndex: number
  endIndex: number
  displayText: string
}

export type TerminalFileLinkContext = {
  worktreePath?: string | null
  sessionCwd?: string | null
}

export type ResolvedTerminalFileLink = {
  /** Absolute host path when the worktree root is known. */
  absolutePath: string | null
  /** Slash-separated path relative to the worktree root. */
  relativePath: string
  line: number | null
  column: number | null
}

type NormalizedAbsolutePath = {
  normalized: string
  comparisonKey: string
  rootKind: 'posix' | 'windows' | 'unc'
}

export function parseFileLinkLocation(value: string): {
  pathText: string
  line: number | null
  column: number | null
} | null {
  const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/u.exec(value)
  if (match === null) return null
  const pathText = match[1]
  if (pathText === undefined || pathText === '') return null
  const line = match[2] ? Number.parseInt(match[2], 10) : null
  const column = match[3] ? Number.parseInt(match[3], 10) : null
  if ((line !== null && line < 1) || (column !== null && column < 1)) return null
  return { pathText, line, column }
}

function normalizeSegments(pathValue: string): string[] {
  const stack: string[] = []
  for (const segment of pathValue.split(/[\\/]+/u)) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (stack.length > 0) stack.pop()
      continue
    }
    stack.push(segment)
  }
  return stack
}

export function normalizeAbsolutePath(pathValue: string): NormalizedAbsolutePath | null {
  const windowsDrive = /^([A-Za-z]):[\\/]*(.*)$/u.exec(pathValue)
  if (windowsDrive !== null) {
    const drive = (windowsDrive[1] ?? '').toUpperCase()
    const suffix = normalizeSegments(windowsDrive[2] ?? '').join('/')
    const normalized = suffix ? `${drive}:/${suffix}` : `${drive}:/`
    return { normalized, comparisonKey: normalized.toLowerCase(), rootKind: 'windows' }
  }
  const unc = /^(?:\\\\|\/\/)([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]*(.*))?$/u.exec(pathValue)
  if (unc !== null) {
    const suffix = normalizeSegments(unc[3] ?? '').join('/')
    const root = `//${unc[1] ?? ''}/${unc[2] ?? ''}`
    const normalized = suffix ? `${root}/${suffix}` : root
    return { normalized, comparisonKey: normalized.toLowerCase(), rootKind: 'unc' }
  }
  if (pathValue.startsWith('/')) {
    const normalized = `/${normalizeSegments(pathValue).join('/')}`.replace(/\/+$/u, '') || '/'
    return { normalized, comparisonKey: normalized, rootKind: 'posix' }
  }
  return null
}

export function joinAbsolutePath(basePath: string, relativePath: string): string | null {
  const base = normalizeAbsolutePath(basePath)
  if (base === null) return null
  const suffix = relativePath.replace(/^[\\/]+/u, '')
  return normalizeAbsolutePath(`${base.normalized.replace(/\/$/u, '')}/${suffix}`)?.normalized ?? null
}

/** Best-effort home directory (`/home/<user>` or `C:/Users/<user>`) from an absolute path. */
export function inferHomePath(cwd: string): string | null {
  const normalized = normalizeAbsolutePath(cwd)
  if (normalized === null) return null
  const segments = normalizeSegments(normalized.normalized)
  if (normalized.rootKind === 'windows') {
    const [drive, usersSegment, userSegment] = segments
    if (!drive || !usersSegment || !userSegment || usersSegment.toLowerCase() !== 'users') return null
    return `${drive}/${usersSegment}/${userSegment}`
  }
  const [rootParent, userSegment] = segments
  if ((rootParent === 'Users' || rootParent === 'home') && userSegment) {
    return `/${rootParent}/${userSegment}`
  }
  if (rootParent === 'root') return '/root'
  return null
}

function resolveTildePath(pathText: string, worktreePath: string | null | undefined): string | null {
  if (!/^~[\\/]/u.test(pathText) || worktreePath === undefined || worktreePath === null) return null
  const home = inferHomePath(worktreePath)
  if (home === null) return null
  return joinAbsolutePath(home, pathText.slice(2))
}

function joinWorktreeRelative(cwd: string | null | undefined, pathText: string): string | null {
  const stack: string[] = []
  const combined = [cwd ?? '', pathText].filter((part) => part !== '').join('/')
  for (const segment of combined.split(/[\\/]+/u)) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(segment)
  }
  return stack.length > 0 ? stack.join('/') : null
}

function toWorktreeRelative(
  absolute: NormalizedAbsolutePath,
  worktreePath: string | null | undefined,
): string | null {
  if (worktreePath === undefined || worktreePath === null || worktreePath === '') return null
  const root = normalizeAbsolutePath(worktreePath)
  if (root === null || root.rootKind !== absolute.rootKind) return null
  if (absolute.comparisonKey === root.comparisonKey) return null
  if (!absolute.comparisonKey.startsWith(`${root.comparisonKey}/`)) return null
  return absolute.normalized.slice(root.normalized.length + 1)
}

export function resolveTerminalFileLink(
  parsed: ParsedTerminalFileLink,
  context: TerminalFileLinkContext,
): ResolvedTerminalFileLink | null {
  const pathText = parsed.pathText.trim()
  if (pathText === '' || pathText.includes('://')) return null
  const worktreePath = context.worktreePath ?? null
  if (pathText.startsWith('~')) {
    const resolved = resolveTildePath(pathText, worktreePath)
    if (resolved === null) return null
    const normalized = normalizeAbsolutePath(resolved)
    if (normalized === null) return null
    const relativePath = toWorktreeRelative(normalized, worktreePath)
    if (relativePath === null) return null
    return {
      absolutePath: normalized.normalized,
      relativePath,
      line: parsed.line,
      column: parsed.column,
    }
  }
  const absolute = normalizeAbsolutePath(pathText)
  if (absolute !== null) {
    const relativePath = toWorktreeRelative(absolute, worktreePath)
    if (relativePath === null) return null
    return {
      absolutePath: absolute.normalized,
      relativePath,
      line: parsed.line,
      column: parsed.column,
    }
  }
  const relativePath = joinWorktreeRelative(context.sessionCwd, pathText)
  if (relativePath === null) return null
  const absolutePath = worktreePath === null ? null : joinAbsolutePath(worktreePath, relativePath)
  return {
    absolutePath,
    relativePath,
    line: parsed.line,
    column: parsed.column,
  }
}

/** Parse a `file://` URI, preserving an optional #Lline or trailing :line:column. */
export function parseFileUriLink(raw: string): ParsedTerminalFileLink | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'file:') return null
  if (url.hostname !== '' && url.hostname !== 'localhost') return null
  let decoded: string
  try {
    decoded = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (/^\/[A-Za-z]:\//u.test(decoded)) decoded = decoded.slice(1)
  let line: number | null = null
  let column: number | null = null
  if (url.hash !== '') {
    const hash = /^#?L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/iu.exec(url.hash)
    if (hash !== null) {
      line = Number(hash[1])
      column = hash[2] ? Number(hash[2]) : null
    }
  }
  if (line === null) {
    const trailing = /^(.*?)(?::(\d+))(?::(\d+))?$/u.exec(decoded)
    if (trailing !== null && trailing[1] !== undefined && trailing[1] !== '' && !trailing[1].endsWith('/')) {
      decoded = trailing[1]
      line = Number(trailing[2])
      column = trailing[3] ? Number(trailing[3]) : null
    }
  }
  return {
    pathText: decoded,
    line,
    column,
    startIndex: 0,
    endIndex: raw.length,
    displayText: raw,
  }
}
