import type { ParsedDiff, DiffLine, DiffHunk } from '@shared/workbench/files/parse-unified-diff'
import type { ReviewSide, ReviewThread } from '@shared/client/types/review'

export const REVIEW_EXCERPT_MAX_LENGTH = 500

export function excerptForLineText(text: string): string {
  return text.length > REVIEW_EXCERPT_MAX_LENGTH ? text.slice(0, REVIEW_EXCERPT_MAX_LENGTH) : text
}

function excerptMatches(lineText: string, excerpt: string): boolean {
  if (lineText === excerpt) return true
  return excerpt.length === REVIEW_EXCERPT_MAX_LENGTH && lineText.startsWith(excerpt)
}

export function sideLineNumber(line: DiffLine, side: ReviewSide): number | null {
  return side === 'new' ? line.newLine : line.oldLine
}

export interface ReviewLineAnchor {
  side: ReviewSide
  line: number
  excerpt: string
}

/** Pick the review side and line number for one diff row. */
export function anchorForDiffLine(line: DiffLine): ReviewLineAnchor | null {
  if (line.kind === 'meta') return null
  if (line.kind === 'remove' || (line.newLine === null && line.oldLine !== null)) {
    if (line.oldLine === null) return null
    return { side: 'old', line: line.oldLine, excerpt: excerptForLineText(line.text) }
  }
  const lineNumber = line.newLine ?? line.oldLine
  if (lineNumber === null) return null
  return { side: 'new', line: lineNumber, excerpt: excerptForLineText(line.text) }
}

export interface ReviewAnchorMatch {
  line: DiffLine | null
  /** The thread was found by its excerpt somewhere other than its stored line. */
  relocated: boolean
  /** No unique line in this diff matches the thread's anchor. */
  outdated: boolean
}

/**
 * Attach one thread to its current diff line. Prefer the stored side and line
 * with a matching excerpt, then a unique exact excerpt match on that side.
 */
export function matchReviewThreadToLines(
  thread: Pick<ReviewThread, 'side' | 'line' | 'excerpt'>,
  lines: readonly DiffLine[],
): ReviewAnchorMatch {
  const candidates = lines.filter((line) => sideLineNumber(line, thread.side) !== null)
  const exact = candidates.find((line) =>
    sideLineNumber(line, thread.side) === thread.line && excerptMatches(line.text, thread.excerpt))
  if (exact !== undefined) {
    return { line: exact, relocated: false, outdated: false }
  }
  const byExcerpt = candidates.filter((line) => excerptMatches(line.text, thread.excerpt))
  if (byExcerpt.length === 1) {
    return { line: byExcerpt[0] ?? null, relocated: true, outdated: false }
  }
  return { line: null, relocated: false, outdated: true }
}

/** Flatten all lines of every hunk for anchor matching. */
export function parsedDiffLines(parsed: ParsedDiff): DiffLine[] {
  const lines: DiffLine[] = []
  for (const hunk of parsed.hunks) {
    for (const line of hunk.lines) lines.push(line)
  }
  return lines
}

export function hunkLines(hunk: DiffHunk): DiffLine[] {
  return hunk.lines
}

/** A thread belongs to the diff of either its current or original path. */
export function threadMatchesPath(
  thread: Pick<ReviewThread, 'filePath' | 'oldPath'>,
  path: string,
): boolean {
  return thread.filePath === path || thread.oldPath === path
}

/**
 * Stable hash used for per-file Viewed state. It does not need cryptographic
 * strength; it only needs to change when the rendered patch changes.
 */
export function diffContentHash(patch: string): string {
  let hash = 2166136261
  for (let index = 0; index < patch.length; index += 1) {
    hash ^= patch.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}
