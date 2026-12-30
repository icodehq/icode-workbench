import {
  inferHomePath,
  joinAbsolutePath,
  normalizeAbsolutePath,
} from '@shared/terminal/links/file-link-paths'

/** How one raw provider path should be shown and matched. */
export interface ChatPathDisplay {
  /** Raw provider path, unchanged. */
  rawPath: string
  /** Display path: workspace-relative inside the root, or a shortened fallback. */
  displayPath: string
  /** Directory part of `displayPath`, including its trailing slash when present. */
  directory: string
  /** File name part of `displayPath` (empty for a directory-only path). */
  name: string
  /** True when a known workspace root proves the path lies outside it. */
  outsideWorkspace: boolean
  /** True when `displayPath` was shortened (`~/...` or `…/...`). */
  shortened: boolean
  /** Canonical key for matching duplicate file events across absolute/relative paths. */
  matchKey: string
  /** Workspace-relative path when the path lies inside the known root. */
  relativePath: string | null
  /** Home-relative path when displayed as `~/...`. */
  homeRelativePath: string | null
  /** Normalized absolute path when the raw path is absolute or resolves from the root. */
  absolutePath: string | null
}

type NormalizedPath = NonNullable<ReturnType<typeof normalizeAbsolutePath>>

function slashify(value: string): string {
  return value.replace(/\\/gu, '/')
}

function relativeSide(target: NormalizedPath, root: NormalizedPath): string | null {
  if (root.rootKind !== target.rootKind) return null
  if (target.comparisonKey === root.comparisonKey) return ''
  const baseKey = root.comparisonKey.endsWith('/')
    ? root.comparisonKey
    : `${root.comparisonKey}/`
  if (!target.comparisonKey.startsWith(baseKey)) return null
  const offset = root.normalized.endsWith('/')
    ? root.normalized.length
    : root.normalized.length + 1
  return target.normalized.slice(offset)
}

function relativeSegments(value: string): { segments: string[]; escaped: boolean } {
  const segments: string[] = []
  let escaped = false
  for (const segment of slashify(value).split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length > 0) segments.pop()
      else escaped = true
      continue
    }
    segments.push(segment)
  }
  return { segments, escaped }
}

function tailDisplay(pathValue: string): string {
  const segments = pathValue.split('/').filter((segment) => segment !== '')
  const kept = segments.slice(-3)
  if (kept.length === 0) return '…/'
  return `…/${kept.join('/')}`
}

function outsideDisplay(target: NormalizedPath): {
  displayPath: string
  homeRelativePath: string | null
} {
  const home = inferHomePath(target.normalized)
  if (home !== null) {
    const normalizedHome = normalizeAbsolutePath(home)
    if (normalizedHome !== null) {
      const relative = relativeSide(target, normalizedHome)
      if (relative !== null && relative !== '') {
        return { displayPath: `~/${relative}`, homeRelativePath: relative }
      }
    }
  }
  return { displayPath: tailDisplay(target.normalized), homeRelativePath: null }
}

function fromAbsolute(
  target: NormalizedPath,
  root: NormalizedPath | null,
): Omit<ChatPathDisplay, 'rawPath' | 'directory' | 'name'> {
  if (root !== null) {
    const relative = relativeSide(target, root)
    if (relative !== null && relative !== '') {
      const keyBody = root.rootKind === 'windows' ? relative.toLowerCase() : relative
      return {
        displayPath: relative,
        outsideWorkspace: false,
        shortened: false,
        matchKey: `rel:${keyBody}`,
        relativePath: relative,
        homeRelativePath: null,
        absolutePath: target.normalized,
      }
    }
    if (relative === '') {
      return {
        displayPath: target.normalized,
        outsideWorkspace: false,
        shortened: true,
        matchKey: `abs:${target.comparisonKey}`,
        relativePath: '',
        homeRelativePath: null,
        absolutePath: target.normalized,
      }
    }
  }
  const outside = root !== null
  const display = outside
    ? outsideDisplay(target)
    : { displayPath: tailDisplay(target.normalized), homeRelativePath: null }
  return {
    displayPath: display.displayPath,
    outsideWorkspace: outside,
    shortened: true,
    matchKey: `abs:${target.comparisonKey}`,
    relativePath: null,
    homeRelativePath: display.homeRelativePath,
    absolutePath: target.normalized,
  }
}

/** Split a display path into its muted directory and primary file name. */
export function splitDisplayPath(displayPath: string): { directory: string; name: string } {
  const value = slashify(displayPath)
  if (value.endsWith('/')) return { directory: value, name: '' }
  const index = value.lastIndexOf('/')
  if (index === -1) return { directory: '', name: value }
  return { directory: value.slice(0, index + 1), name: value.slice(index + 1) }
}

function middleEllipsisText(text: string, budget: number): string {
  if (text.length <= budget) return text
  if (budget <= 1) return '…'
  const inner = budget - 1
  const start = Math.ceil(inner / 2)
  const end = inner - start
  return `${text.slice(0, start)}…${end > 0 ? text.slice(text.length - end) : ''}`
}

/**
 * Compress only the directory part of a path to fit `maxChars`, keeping the
 * start and end of the directory (`shared/…/rows/`) rather than clipping the
 * file name. The trailing slash is preserved when present.
 */
export function shortenDirectory(directory: string, maxChars: number): string {
  if (directory === '' || maxChars <= 0 || directory.length <= maxChars) return directory
  const trailing = directory.endsWith('/')
  const body = trailing ? directory.slice(0, -1) : directory
  const rawSegments = body.split('/').filter((segment) => segment !== '')
  const hasLeadingEllipsis = rawSegments[0] === '…'
  const segments = hasLeadingEllipsis ? rawSegments.slice(1) : rawSegments
  const trailingSlash = trailing ? '/' : ''
  if (segments.length === 0) {
    return maxChars >= 2 && trailing ? '…/' : '…'
  }
  if (segments.length === 1) {
    const marker = hasLeadingEllipsis ? '…/' : ''
    const budget = maxChars - marker.length - trailingSlash.length
    if (budget < 2) return maxChars >= 2 && trailing ? '…/' : '…'
    return `${marker}${middleEllipsisText(segments[0] ?? '', budget)}${trailingSlash}`
  }
  const render = (prefix: string[], suffix: string[]): string => {
    const parts = hasLeadingEllipsis
      ? ['…', ...prefix, ...suffix]
      : [...prefix, '…', ...suffix]
    return `${parts.join('/')}${trailingSlash}`
  }
  let prefix = hasLeadingEllipsis ? [] : [segments[0] ?? '']
  let suffix = [segments[segments.length - 1] ?? '']
  let pIndex = hasLeadingEllipsis ? 0 : 1
  let sIndex = segments.length - 2
  if (render(prefix, suffix).length > maxChars) {
    prefix = []
    suffix = [segments[segments.length - 1] ?? '']
    if (render(prefix, suffix).length > maxChars) {
      const last = segments[segments.length - 1] ?? ''
      const marker = '…/'
      const budget = maxChars - marker.length - trailingSlash.length
      if (budget >= 2 && last.length > budget) {
        return `${marker}${middleEllipsisText(last, budget)}${trailingSlash}`
      }
      return maxChars >= 2 && trailing ? '…/' : '…'
    }
  }
  while (sIndex >= pIndex) {
    const next = [segments[sIndex] ?? '', ...suffix]
    if (render(prefix, next).length > maxChars) break
    suffix = next
    sIndex -= 1
  }
  while (pIndex <= sIndex) {
    const next = [...prefix, segments[pIndex] ?? '']
    if (render(next, suffix).length > maxChars) break
    prefix = next
    pIndex += 1
  }
  return render(prefix, suffix)
}

/** Describe how one provider path should be displayed and matched. */
export function describeChatPath(
  rawPath: string,
  workspaceRoot?: string | null,
): ChatPathDisplay {
  const rootInput = workspaceRoot === undefined || workspaceRoot === null || workspaceRoot === ''
    ? null
    : normalizeAbsolutePath(workspaceRoot)
  const trailing = rawPath.length > 1 && /[\\/]$/u.test(rawPath)
  const absolute = normalizeAbsolutePath(rawPath)
  let core: Omit<ChatPathDisplay, 'rawPath' | 'directory' | 'name'>
  if (absolute !== null) {
    core = fromAbsolute(absolute, rootInput)
  } else if (/^~[\\/]/u.test(rawPath)) {
    const rest = relativeSegments(rawPath.slice(2))
    const home = workspaceRoot === undefined || workspaceRoot === null
      ? null
      : inferHomePath(workspaceRoot)
    if (home !== null) {
      const resolved = joinAbsolutePath(home, rest.segments.join('/'))
      const resolvedAbsolute = resolved === null ? null : normalizeAbsolutePath(resolved)
      if (resolvedAbsolute !== null) {
        core = fromAbsolute(resolvedAbsolute, rootInput)
      } else {
        const relative = rest.segments.join('/')
        core = {
          displayPath: `~/${relative}`,
          outsideWorkspace: rootInput !== null,
          shortened: true,
          matchKey: `tilde:${relative}`,
          relativePath: null,
          homeRelativePath: relative,
          absolutePath: null,
        }
      }
    } else {
      const relative = rest.segments.join('/')
      core = {
        displayPath: relative === '' ? '~/' : `~/${relative}`,
        outsideWorkspace: false,
        shortened: true,
        matchKey: `tilde:${relative}`,
        relativePath: null,
        homeRelativePath: relative,
        absolutePath: null,
      }
    }
  } else {
    const parsed = relativeSegments(rawPath)
    if (parsed.escaped && rootInput !== null && workspaceRoot !== undefined && workspaceRoot !== null) {
      const resolved = joinAbsolutePath(workspaceRoot, rawPath)
      const resolvedAbsolute = resolved === null ? null : normalizeAbsolutePath(resolved)
      if (resolvedAbsolute !== null) {
        core = fromAbsolute(resolvedAbsolute, rootInput)
      } else {
        const tail = tailDisplay(parsed.segments.join('/'))
        core = {
          displayPath: tail,
          outsideWorkspace: false,
          shortened: true,
          matchKey: `rel:${parsed.segments.join('/')}`,
          relativePath: null,
          homeRelativePath: null,
          absolutePath: null,
        }
      }
    } else if (parsed.escaped) {
      const tail = tailDisplay(parsed.segments.join('/'))
      core = {
        displayPath: tail,
        outsideWorkspace: false,
        shortened: true,
        matchKey: `rel:${parsed.segments.join('/')}`,
        relativePath: null,
        homeRelativePath: null,
        absolutePath: null,
      }
    } else {
      const relative = parsed.segments.join('/')
      const absolutePath = rootInput !== null && relative !== ''
        ? joinAbsolutePath(rootInput.normalized, relative)
        : null
      core = {
        displayPath: relative === '' ? rawPath : relative,
        outsideWorkspace: false,
        shortened: false,
        matchKey: `rel:${rootInput?.rootKind === 'windows' ? relative.toLowerCase() : relative}`,
        relativePath: relative === '' ? null : relative,
        homeRelativePath: null,
        absolutePath,
      }
    }
  }
  const displayPath = trailing && !core.displayPath.endsWith('/') && core.displayPath !== '~'
    ? `${core.displayPath}/`
    : core.displayPath
  const parts = splitDisplayPath(displayPath)
  return {
    ...core,
    rawPath,
    displayPath,
    directory: parts.directory,
    name: parts.name,
  }
}

/**
 * Shorten an absolute path inside `workspaceRoot` to a slash-separated
 * workspace-relative path. Relative paths, paths outside the workspace, and
 * calls without a root are returned unchanged.
 */
export function workspaceRelativePath(
  path: string,
  workspaceRoot: string | null | undefined,
): string {
  if (path === '' || workspaceRoot === undefined || workspaceRoot === null || workspaceRoot === '') {
    return path
  }
  const target = normalizeAbsolutePath(path)
  if (target === null) return path
  const root = normalizeAbsolutePath(workspaceRoot)
  if (root === null || root.rootKind !== target.rootKind) return path
  if (target.comparisonKey === root.comparisonKey) return path
  const baseKey = root.comparisonKey.endsWith('/')
    ? root.comparisonKey
    : `${root.comparisonKey}/`
  if (!target.comparisonKey.startsWith(baseKey)) return path
  const offset = root.normalized.endsWith('/')
    ? root.normalized.length
    : root.normalized.length + 1
  return target.normalized.slice(offset)
}

/** Text for tooltips and accessible names: readable path first, full path retained. */
export function chatPathAccessibleLabel(displayPath: string, absolutePath?: string | null): string {
  if (absolutePath === undefined || absolutePath === null || absolutePath === '' || absolutePath === displayPath) {
    return displayPath
  }
  return `${displayPath} (${absolutePath})`
}

/** Two-line tooltip with the readable path and the full absolute path. */
export function chatPathTooltip(displayPath: string, absolutePath?: string | null): string {
  if (absolutePath === undefined || absolutePath === null || absolutePath === '' || absolutePath === displayPath) {
    return displayPath
  }
  return `${displayPath}\n${absolutePath}`
}
