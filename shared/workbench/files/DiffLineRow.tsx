import type { DiffLine } from '@shared/workbench/files/parse-unified-diff'

export const DIFF_LINE_CLASS: Record<DiffLine['kind'], string> = {
  context: 'text-muted',
  add: 'bg-success/10 text-success',
  remove: 'bg-danger/10 text-danger',
  meta: 'text-muted italic',
}

export const WORKING_SCOPE_LABEL: Record<'staged' | 'unstaged' | 'untracked' | 'conflict', string> = {
  staged: 'Staged',
  unstaged: 'Changes',
  untracked: 'Untracked',
  conflict: 'Conflict',
}

export interface DiffRowProps {
  line: DiffLine
  onAddNote?: () => void
}

export function DiffRow({ line, onAddNote }: DiffRowProps) {
  const marker = line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '
  const lineNumber = line.newLine ?? line.oldLine ?? ''
  return (
    <div className={`group flex min-w-max leading-[17px] ${DIFF_LINE_CLASS[line.kind]}`}>
      <span className="w-9 shrink-0 select-none border-r border-line/60 pr-1 text-right text-[9.5px] tabular-nums text-muted/60">
        {line.oldLine ?? ''}
      </span>
      <span className="w-9 shrink-0 select-none border-r border-line/60 pr-1 text-right text-[9.5px] tabular-nums text-muted/60">
        {line.newLine ?? ''}
      </span>
      <span className="w-4 shrink-0 select-none text-center">{line.kind === 'meta' ? '' : marker}</span>
      <span className="whitespace-pre pr-4">{line.text.length > 0 ? line.text : ' '}</span>
      {onAddNote !== undefined ? (
        <button
          type="button"
          className="ml-2 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center self-center rounded border border-line-strong bg-panel font-sans text-[12px] leading-none text-muted opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          title="Add a review comment on this line"
          aria-label={`Add a review comment on line ${String(lineNumber)}`}
          onClick={onAddNote}
        >
          +
        </button>
      ) : null}
    </div>
  )
}
