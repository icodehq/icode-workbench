import { Button } from '@shared/ui'
import { useT } from '@shared/i18n'

export interface ConflictBlock {
  id: string
  start: number
  end: number
  ours: string
  theirs: string
}

/** Line-oriented parser for the conflict markers Git writes into a worktree. */
export function parseConflictBlocks(text: string): ConflictBlock[] {
  const lines = text.split('\n')
  const blocks: ConflictBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (line === undefined || !line.startsWith('<<<<<<<')) {
      index += 1
      continue
    }
    let separator = -1
    let end = -1
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const cursorLine = lines[cursor]
      if (cursorLine === undefined) break
      if (separator === -1 && cursorLine.startsWith('=======')) {
        separator = cursor
      } else if (separator !== -1 && cursorLine.startsWith('>>>>>>>')) {
        end = cursor
        break
      }
    }
    if (separator === -1 || end === -1) break
    blocks.push({
      id: `conflict-${index}`,
      start: index,
      end,
      ours: lines.slice(index + 1, separator).join('\n'),
      theirs: lines.slice(separator + 1, end).join('\n'),
    })
    index = end + 1
  }
  return blocks
}

export function resolveConflictBlock(
  text: string,
  block: ConflictBlock,
  choice: 'ours' | 'theirs' | 'both',
): string {
  const lines = text.split('\n')
  const ours = block.ours === '' ? [] : block.ours.split('\n')
  const theirs = block.theirs === '' ? [] : block.theirs.split('\n')
  const middle = choice === 'ours'
    ? ours
    : choice === 'theirs'
      ? theirs
      : [...ours, ...theirs]
  return [
    ...lines.slice(0, block.start),
    ...middle,
    ...lines.slice(block.end + 1),
  ].join('\n')
}

export function ConflictMergeBar({
  blocks,
  onResolve,
}: {
  blocks: ConflictBlock[]
  onResolve: (block: ConflictBlock, choice: 'ours' | 'theirs' | 'both') => void
}) {
  const t = useT()
  if (blocks.length === 0) return null
  return (
    <section
      aria-label={t('Merge conflicts')}
      className="max-h-40 shrink-0 overflow-y-auto border-b border-warning/30 bg-warning/5 px-2 py-1.5"
    >
      <p className="mb-1 text-[10px] font-medium text-warning">
        {t('{count} unresolved conflict(s)', { count: blocks.length })}
      </p>
      <div className="space-y-1">
        {blocks.map((block, index) => (
          <div key={block.id} className="flex items-center gap-1 text-[10px]">
            <span className="w-16 shrink-0 text-faint">{t('Conflict {n}', { n: index + 1 })}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-muted">
              {block.ours.split('\n')[0] || '—'} / {block.theirs.split('\n')[0] || '—'}
            </span>
            <Button size="sm" variant="ghost" onClick={() => onResolve(block, 'ours')}>
              {t('Ours')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onResolve(block, 'theirs')}>
              {t('Theirs')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onResolve(block, 'both')}>
              {t('Both')}
            </Button>
          </div>
        ))}
      </div>
    </section>
  )
}
