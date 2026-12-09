import type { GitDiff } from '@shared/client/types/git'

export function DiffLines({ diff }: { diff: GitDiff | null }) {
  if (!diff) return <p className="p-3 text-[11.5px] text-faint">Select a changed file.</p>
  if (diff.binary) return <p className="p-3 text-[11.5px] text-muted">Binary file — no text diff.</p>
  const lines = diff.patch.split('\n').slice(0, 500)
  return (
    <div className="min-h-0 overflow-auto font-mono text-[10.5px] leading-5">
      {lines.map((line, index) => {
        const add = line.startsWith('+') && !line.startsWith('+++')
        const del = line.startsWith('-') && !line.startsWith('---')
        const hunk = line.startsWith('@@')
        const meta = line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++')
        return (
          <div
            key={index}
            className={`whitespace-pre px-2 ${
              add ? 'bg-[var(--ic-add)] text-ink' : del ? 'bg-[var(--ic-del)] text-ink' : hunk ? 'text-accent' : meta ? 'text-faint' : 'text-ink'
            }`}
          >
            {line || ' '}
          </div>
        )
      })}
      {(diff.truncated || diff.patch.split('\n').length > 500) ? (
        <p className="px-2 py-2 text-faint">Diff truncated. Open the file for the full change.</p>
      ) : null}
    </div>
  )
}
