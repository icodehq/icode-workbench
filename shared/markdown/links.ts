/**
 * Pure resolution of Markdown hrefs/images against a worktree-relative
 * document path. No filesystem or client API access happens here.
 */

export type MarkdownBlockReason =
  | 'insecure'
  | 'unsupported'
  | 'outside-worktree'
  | 'invalid'

export type MarkdownHref =
  | { kind: 'external'; href: string }
  | { kind: 'anchor'; anchor: string }
  | { kind: 'file'; path: string; anchor: string | null }
  | { kind: 'blocked'; reason: MarkdownBlockReason }

export type MarkdownImage =
  | { kind: 'remote'; url: string }
  | { kind: 'local'; path: string }
  | { kind: 'blocked'; reason: MarkdownBlockReason }

interface SplitTarget {
  path: string
  anchor: string | null
  directory: boolean
}

function baseDirectory(path: string): string {
  const index = path.lastIndexOf('/')
  return index === -1 ? '' : path.slice(0, index)
}

function decodePercent(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/** Resolve `.`/`..` segments; null means the path escaped the worktree root. */
function normalizeWorktreePath(baseDir: string, rawPath: string): string | null {
  const combined = rawPath.startsWith('/')
    ? rawPath.slice(1)
    : baseDir === ''
      ? rawPath
      : `${baseDir}/${rawPath}`
  const out: string[] = []
  for (const segment of combined.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    if (segment.includes('\0')) return null
    out.push(segment)
  }
  return out.join('/')
}

function splitTarget(href: string): SplitTarget | null {
  const hashIndex = href.indexOf('#')
  const beforeHash = hashIndex === -1 ? href : href.slice(0, hashIndex)
  const anchorRaw = hashIndex === -1 ? null : href.slice(hashIndex + 1)
  const queryIndex = beforeHash.indexOf('?')
  const pathRaw = queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex)
  const path = decodePercent(pathRaw)
  if (path === null) return null
  let anchor: string | null = null
  if (anchorRaw !== null) {
    anchor = decodePercent(anchorRaw)
    if (anchor === null) return null
  }
  return {
    path,
    anchor,
    directory: pathRaw.endsWith('/') || path.endsWith('/'),
  }
}

function schemeOf(href: string): string | null {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href)
  return match === null ? null : (match[1] ?? '').toLowerCase()
}

export function resolveMarkdownHref(href: string, currentPath: string): MarkdownHref {
  const trimmed = href.trim()
  if (trimmed === '') return { kind: 'blocked', reason: 'invalid' }

  if (trimmed.startsWith('#')) {
    const anchor = decodePercent(trimmed.slice(1))
    return anchor === null
      ? { kind: 'blocked', reason: 'invalid' }
      : { kind: 'anchor', anchor }
  }
  if (trimmed.startsWith('//')) {
    return { kind: 'external', href: `https:${trimmed}` }
  }

  const scheme = schemeOf(trimmed)
  if (scheme !== null) {
    if (scheme === 'https' || scheme === 'mailto') {
      return { kind: 'external', href: trimmed }
    }
    if (scheme === 'http') return { kind: 'blocked', reason: 'insecure' }
    return { kind: 'blocked', reason: 'unsupported' }
  }

  const target = splitTarget(trimmed)
  if (target === null) return { kind: 'blocked', reason: 'invalid' }
  if (target.directory) return { kind: 'blocked', reason: 'unsupported' }
  if (target.path === '') {
    return target.anchor === null
      ? { kind: 'blocked', reason: 'invalid' }
      : { kind: 'anchor', anchor: target.anchor }
  }

  const path = normalizeWorktreePath(baseDirectory(currentPath), target.path)
  if (path === null) return { kind: 'blocked', reason: 'outside-worktree' }
  if (path === '') return { kind: 'blocked', reason: 'invalid' }
  return { kind: 'file', path, anchor: target.anchor }
}

export function resolveMarkdownImage(src: string, currentPath: string): MarkdownImage {
  const trimmed = src.trim()
  if (trimmed === '') return { kind: 'blocked', reason: 'invalid' }
  if (trimmed.startsWith('//')) return { kind: 'remote', url: `https:${trimmed}` }

  const scheme = schemeOf(trimmed)
  if (scheme !== null) {
    if (scheme === 'https') return { kind: 'remote', url: trimmed }
    if (scheme === 'http') return { kind: 'blocked', reason: 'insecure' }
    return { kind: 'blocked', reason: 'unsupported' }
  }

  const target = splitTarget(trimmed)
  if (target === null) return { kind: 'blocked', reason: 'invalid' }
  if (target.path === '' || target.directory) {
    return { kind: 'blocked', reason: 'invalid' }
  }
  const path = normalizeWorktreePath(baseDirectory(currentPath), target.path)
  if (path === null) return { kind: 'blocked', reason: 'outside-worktree' }
  if (path === '') return { kind: 'blocked', reason: 'invalid' }
  return { kind: 'local', path }
}
