import type { ReviewThread } from '@shared/client/types/review'
import { pendingReviewComments } from './review-state'

export interface ReviewPromptInput {
  threads: readonly ReviewThread[]
  summary?: string
}

function escapeComment(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
}

/**
 * Build one agent prompt from every pending comment, grouped by file. Sent
 * comments are excluded so a second Finish review only carries new replies.
 */
export function formatReviewPrompt({ threads, summary = '' }: ReviewPromptInput): string {
  const pending = threads
    .filter((thread) => thread.resolvedAt === undefined)
    .map((thread) => ({ thread, comments: pendingReviewComments(thread) }))
    .filter((entry) => entry.comments.length > 0)
    .sort((left, right) =>
      left.thread.filePath.localeCompare(right.thread.filePath)
      || left.thread.line - right.thread.line
      || left.thread.createdAt - right.thread.createdAt)
  if (pending.length === 0) return ''
  const lines: string[] = ['Review the current changes in this worktree and address these notes.']
  const trimmedSummary = summary.trim()
  if (trimmedSummary !== '') {
    lines.push('', `Summary: ${trimmedSummary}`)
  }
  for (const { thread, comments } of pending) {
    lines.push('')
    lines.push(`File: ${thread.filePath}`)
    lines.push(
      thread.side === 'old'
        ? `Line: ${String(thread.line)} (removed line)`
        : `Line: ${String(thread.line)}`,
    )
    if (thread.excerpt.trim() !== '') {
      lines.push(`Excerpt: ${thread.excerpt}`)
    }
    for (const comment of comments) {
      lines.push(`User comment: "${escapeComment(comment.body)}"`)
    }
  }
  return lines.join('\n')
}
