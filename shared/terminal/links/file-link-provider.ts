import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm'

import { extractTerminalFileLinks } from './file-link-detection'
import {
  resolveTerminalFileLink,
  type ResolvedTerminalFileLink,
  type TerminalFileLinkContext,
} from './file-link-paths'
import { bufferRangeHasOscLink } from './link-hit-testing'
import { buildWrappedLogicalLine, rangeForParsedLink } from './wrapped-line'

type FileLinkProviderOptions = {
  term: Terminal
  getContext: () => (TerminalFileLinkContext & { worktreeId?: string | null }) | null
  fileExists: (relativePath: string, signal?: AbortSignal) => Promise<boolean>
  signal?: AbortSignal
  onActivate: (event: MouseEvent, target: ResolvedTerminalFileLink) => void
  onHover: (event: MouseEvent, target: ResolvedTerminalFileLink) => void
  onLeave: () => void
  isDisposed: () => boolean
}

const EXISTS_CACHE_TTL_MS = 10_000

function rangeIntersectsRow(
  range: { start: { y: number }; end: { y: number } },
  bufferLineNumber: number,
): boolean {
  return range.start.y <= bufferLineNumber && range.end.y >= bufferLineNumber
}

/**
 * File paths, file URIs and markdown file links. Candidates become links only
 * after the host confirms the worktree-relative path exists, so prose numbers
 * and missing paths never turn into clickable targets.
 */
export function createFileLinkProvider(options: FileLinkProviderOptions): ILinkProvider {
  const existenceCache = new Map<string, { at: number; value: Promise<boolean> }>()

  const exists = (relativePath: string): Promise<boolean> => {
    const now = Date.now()
    const cached = existenceCache.get(relativePath)
    if (cached !== undefined && now - cached.at < EXISTS_CACHE_TTL_MS) return cached.value
    const value = options.fileExists(relativePath, options.signal).catch(() => false)
    existenceCache.set(relativePath, { at: now, value })
    if (existenceCache.size > 500) {
      const oldest = existenceCache.keys().next().value
      if (oldest !== undefined) existenceCache.delete(oldest)
    }
    return value
  }

  return {
    provideLinks(bufferLineNumber, callback) {
      if (options.isDisposed()) {
        callback(undefined)
        return
      }
      try {
        const context = options.getContext()
        if (context === null || context.worktreeId === undefined || context.worktreeId === null || context.worktreeId === '') {
          callback(undefined)
          return
        }
        const buffer = options.term.buffer.active
        const logicalLine = buildWrappedLogicalLine(buffer, bufferLineNumber)
        if (logicalLine === null) {
          callback(undefined)
          return
        }
        const candidates = extractTerminalFileLinks(logicalLine.text).slice(0, 24).flatMap((parsed) => {
          const range = rangeForParsedLink(logicalLine, parsed.startIndex, parsed.endIndex)
          if (range === null || !rangeIntersectsRow(range, bufferLineNumber)) return []
          if (bufferRangeHasOscLink(buffer, range)) return []
          const target = resolveTerminalFileLink(parsed, context)
          if (target === null) return []
          return [{ parsed, range, target }]
        })
        if (candidates.length === 0) {
          callback(undefined)
          return
        }
        void Promise.all(
          candidates.map(async (candidate) => ({
            ...candidate,
            exists: await exists(candidate.target.relativePath),
          })),
        ).then((settled) => {
          if (options.isDisposed()) {
            callback(undefined)
            return
          }
          const links: ILink[] = settled
            .filter((candidate) => candidate.exists)
            .map(({ parsed, range, target }) => ({
              range,
              text: parsed.displayText,
              activate: (event) => options.onActivate(event, target),
              hover: (event) => options.onHover(event, target),
              leave: () => options.onLeave(),
            }))
          callback(links.length > 0 ? links : undefined)
        }).catch(() => {
          callback(undefined)
        })
      } catch {
        // A link provider must never break xterm's hover/render path.
        callback(undefined)
      }
    },
  }
}
