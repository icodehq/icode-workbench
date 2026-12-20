export type ChatDiffLineKind = 'add' | 'del' | 'context' | 'meta'

export interface ChatDiffLine {
  kind: ChatDiffLineKind
  text: string
}

const META_LINE = /^(?:@@|diff --git |index |new file mode |deleted file mode |similarity index |rename from |rename to |\\ No newline|⋯|…)/u

function isFileHeaderPair(lines: readonly string[], index: number): boolean {
  return (lines[index] ?? '').startsWith('--- ') && (lines[index + 1] ?? '').startsWith('+++ ')
}

/**
 * Parse unified diff text into display rows. Hunk headers and file headers stay
 * meta rows; context rows lose their single unified-diff prefix so code does
 * not gain a leading space.
 */
export function parseDiffText(value: string): ChatDiffLine[] {
  if (value === '') return []
  const raw = value.split('\n')
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop()
  const lines: ChatDiffLine[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const line = raw[index] ?? ''
    if (isFileHeaderPair(raw, index)) {
      lines.push({ kind: 'meta', text: line })
      lines.push({ kind: 'meta', text: raw[index + 1] ?? '' })
      index += 1
      continue
    }
    if (META_LINE.test(line)) {
      lines.push({ kind: 'meta', text: line })
      continue
    }
    if (line.startsWith('+')) {
      lines.push({ kind: 'add', text: line.slice(1) })
      continue
    }
    if (line.startsWith('-')) {
      lines.push({ kind: 'del', text: line.slice(1) })
      continue
    }
    lines.push({ kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line })
  }
  return lines
}

export function diffTextStats(value: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of parseDiffText(value)) {
    if (line.kind === 'add') additions += 1
    else if (line.kind === 'del') deletions += 1
  }
  return { additions, deletions }
}
