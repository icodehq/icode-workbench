export type ClaudeFileChangeKind = 'added' | 'deleted' | 'edited' | 'renamed'

export interface ClaudeFileChange {
  path: string
  oldPath?: string
  changeKind: ClaudeFileChangeKind
  diff: string
  additions: number
  deletions: number
}

function record(value: unknown): Record<string, any> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, any>
    : null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function formatRange(start: number, count: number): string {
  if (count === 0) return `${String(start)},0`
  return count === 1 ? String(start) : `${String(start)},${String(count)}`
}

interface StructuredHunk {
  oldStart?: unknown
  oldLines?: unknown
  newStart?: unknown
  newLines?: unknown
  lines?: unknown
}

function renderStructuredPatch(raw: unknown): {
  diff: string
  additions: number
  deletions: number
} | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const output: string[] = []
  let additions = 0
  let deletions = 0
  let sawHunk = false
  for (const entry of raw) {
    const hunk = record(entry) as StructuredHunk | null
    if (hunk === null || !Array.isArray(hunk.lines)) continue
    const oldStart = numberValue(hunk.oldStart) ?? 0
    const oldLines = numberValue(hunk.oldLines) ?? 0
    const newStart = numberValue(hunk.newStart) ?? 0
    const newLines = numberValue(hunk.newLines) ?? 0
    const lines: string[] = []
    for (const value of hunk.lines) {
      if (typeof value !== 'string') continue
      if (value.startsWith('@@')) {
        lines.push(value)
      } else if (value.startsWith('+')) {
        additions += 1
        lines.push(value)
      } else if (value.startsWith('-')) {
        deletions += 1
        lines.push(value)
      } else if (value.startsWith(' ')) {
        lines.push(value)
      } else {
        lines.push(' ' + value)
      }
    }
    if (lines.length === 0) continue
    output.push(`@@ -${formatRange(oldStart, oldLines)} +${formatRange(newStart, newLines)} @@`)
    output.push(...lines)
    sawHunk = true
  }
  if (!sawHunk) return null
  return { diff: output.join('\n'), additions, deletions }
}

function countPatchLines(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split(/\r?\n/u)) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
  }
  return { additions, deletions }
}

function wholeFileAdditions(content: string): { diff: string; additions: number } {
  if (content === '') return { diff: '', additions: 0 }
  const lines = content.split(/\r?\n/u)
  if (content.endsWith('\n') && lines.length > 0) lines.pop()
  return {
    diff: lines.map((line) => '+' + line).join('\n'),
    additions: lines.length,
  }
}

/**
 * Convert Claude's structured tool result (FileEditOutput / FileWriteOutput)
 * into the diff payload consumed by the host's `file.changed` event.
 */
export function fileChangesFromClaudeToolResult(result: unknown): ClaudeFileChange[] {
  if (Array.isArray(result)) {
    return result.flatMap((entry) => fileChangesFromClaudeToolResult(entry))
  }
  const output = record(result)
  if (output === null || output['staged'] === true) return []
  const path = text(output['filePath']) ?? text(output['path']) ?? text(output['file_path'])
  if (path === undefined || path === '') return []
  const gitDiff = record(output['gitDiff'])
  const gitStatus = text(gitDiff?.['status'])
  const writeType = text(output['type'])
  const changeKind: ClaudeFileChangeKind =
    gitStatus === 'added' || writeType === 'create' ? 'added' : 'edited'
  const structured = renderStructuredPatch(output['structuredPatch'])
  if (structured !== null) {
    return [{ path, changeKind, ...structured }]
  }
  const patch = text(gitDiff?.['patch']) ?? text(output['patch']) ?? text(output['diff'])
  if (patch !== undefined && patch.trim() !== '') {
    const counts = countPatchLines(patch)
    const additions = numberValue(gitDiff?.['additions']) ?? counts.additions
    const deletions = numberValue(gitDiff?.['deletions']) ?? counts.deletions
    return [{ path, changeKind, diff: patch, additions, deletions }]
  }
  if (writeType === 'create') {
    const content = text(output['content'])
    if (content !== undefined) {
      const whole = wholeFileAdditions(content)
      return [{
        path,
        changeKind: 'added',
        diff: whole.diff,
        additions: whole.additions,
        deletions: 0,
      }]
    }
  }
  return []
}

/** Pick the structured result belonging to one tool_result block. */
export function claudeToolResultForBlock(
  message: Record<string, unknown>,
  blockCount: number,
  blockIndex: number,
): unknown {
  const result = message['tool_use_result'] ?? message['toolUseResult']
  if (Array.isArray(result)) return result[blockIndex]
  return blockCount === 1 ? result : undefined
}
