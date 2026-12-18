import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { gitDiff, gitStatus } from '@shared/client/api/git'
import { readFile } from '@shared/client/api/files'
import type { GitDiff, GitStatus, GitStatusEntry } from '@shared/client/types/git'

type Scope = 'staged' | 'unstaged' | 'untracked' | 'conflict'
type Selection = { entry: GitStatusEntry; scope: Scope }

interface PatchLine {
  kind: 'context' | 'add' | 'del' | 'hunk' | 'meta'
  oldNumber: number | null
  newNumber: number | null
  text: string
}

function statusLetter(entry: GitStatusEntry): string {
  if (entry.area === 'untracked') return 'A'
  if (entry.area === 'conflicted') return '!'
  const code = entry.code.trim()
  const first = code[0] ?? ''
  if (first === 'A' || first === 'D' || first === 'R' || first === 'C') return first
  if (entry.status === 'added') return 'A'
  if (entry.status === 'deleted') return 'D'
  if (entry.status === 'renamed') return 'R'
  return 'M'
}

function statusTone(letter: string): string {
  if (letter === 'A' || letter === '?') return 'text-[var(--ic-green)]'
  if (letter === 'D' || letter === '!') return 'text-[var(--ic-red)]'
  return 'text-[var(--ic-orange)]'
}

function splitPath(path: string): { dir: string; name: string } {
  const at = path.lastIndexOf('/')
  if (at < 0) return { dir: '', name: path }
  return { dir: path.slice(0, at + 1), name: path.slice(at + 1) }
}

function parsePatch(patch: string): PatchLine[] {
  const result: PatchLine[] = []
  let oldLine = 0
  let newLine = 0
  for (const line of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line)
    if (hunk !== null) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      result.push({ kind: 'hunk', oldNumber: null, newNumber: null, text: line })
      continue
    }
    if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('new file') || line.startsWith('deleted file') || line.startsWith('similarity ') || line.startsWith('rename ') || line.startsWith('old mode') || line.startsWith('new mode') || line.startsWith('Binary files')) {
      result.push({ kind: 'meta', oldNumber: null, newNumber: null, text: line })
      continue
    }
    if (line.startsWith('\\ No newline')) continue
    if (line.startsWith('+')) {
      result.push({ kind: 'add', oldNumber: null, newNumber: newLine, text: line.slice(1) })
      newLine += 1
      continue
    }
    if (line.startsWith('-')) {
      result.push({ kind: 'del', oldNumber: oldLine, newNumber: null, text: line.slice(1) })
      oldLine += 1
      continue
    }
    if (line.startsWith(' ') || line === '') {
      result.push({ kind: 'context', oldNumber: oldLine, newNumber: newLine, text: line.slice(1) })
      oldLine += 1
      newLine += 1
    }
  }
  return result
}

function entriesOf(status: GitStatus): Array<{ area: Scope; entry: GitStatusEntry }> {
  const groups: Array<[Scope, GitStatusEntry[] | undefined]> = [
    ['conflict', status.conflicted],
    ['staged', status.staged],
    ['unstaged', status.unstaged],
    ['untracked', status.untracked],
  ]
  return groups.flatMap(([scope, list]) => (list ?? []).map((entry) => ({ area: scope, entry })))
}

export function ChangesView({
  hostId,
  worktreeId,
  repoName,
  branch,
  onCountChange,
}: {
  hostId: string
  worktreeId: string
  repoName: string
  branch: string
  onCountChange?: (count: number) => void
}) {
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [diff, setDiff] = useState<GitDiff | null>(null)
  const [diffText, setDiffText] = useState<string | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)
  const requestSeq = useRef(0)

  const refresh = useCallback(() => {
    setLoading(true)
    setError(null)
    void gitStatus(hostId, worktreeId, true)
      .then((result) => {
        setStatus(result)
        onCountChange?.(entriesOf(result).length)
        setSelection((current) => {
          if (current !== null) {
            const stillPresent = entriesOf(result).some(
              (candidate) => candidate.entry.path === current.entry.path && candidate.area === current.scope,
            )
            if (stillPresent) return current
          }
          const first = entriesOf(result)[0]
          return first === undefined ? null : { entry: first.entry, scope: first.area }
        })
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Could not load changes.')
      })
      .finally(() => setLoading(false))
  }, [hostId, worktreeId, onCountChange])

  useEffect(() => {
    refresh()
  }, [refresh])

  const entries = useMemo(() => (status === null ? [] : entriesOf(status)), [status])
  const totalAdditions = entries.reduce((sum, item) => sum + (item.entry.additions ?? 0), 0)
  const totalDeletions = entries.reduce((sum, item) => sum + (item.entry.deletions ?? 0), 0)

  useEffect(() => {
    if (selection === null) {
      setDiff(null)
      setDiffText(null)
      setDiffError(null)
      return
    }
    const seq = requestSeq.current + 1
    requestSeq.current = seq
    setDiffLoading(true)
    setDiffError(null)
    setDiff(null)
    setDiffText(null)
    const { entry, scope } = selection
    void gitDiff(hostId, worktreeId, entry.path, scope)
      .then(async (result) => {
        if (requestSeq.current !== seq) return
        setDiff(result)
        if (result.patch.trim() === '' && scope === 'untracked') {
          const content = await readFile(hostId, worktreeId, entry.path)
          if (requestSeq.current !== seq) return
          const text = content.data ?? ''
          const lines = text.split('\n').map((line) => `+${line}`).join('\n')
          setDiffText(`diff --git a/${entry.path} b/${entry.path}\nnew file\n--- /dev/null\n+++ b/${entry.path}\n@@ -0,0 +1,${text.split('\n').length} @@\n${lines}`)
        }
      })
      .catch((cause: unknown) => {
        if (requestSeq.current !== seq) return
        setDiffError(cause instanceof Error ? cause.message : 'Could not load the diff.')
      })
      .finally(() => {
        if (requestSeq.current === seq) setDiffLoading(false)
      })
  }, [hostId, worktreeId, selection])

  const patch = diffText ?? diff?.patch ?? ''
  const lines = useMemo(() => parsePatch(patch), [patch])

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
      <div className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] font-medium text-ink">
            {status?.branch || branch || repoName || 'Worktree'}
            {status !== null && (status.ahead > 0 || status.behind > 0) ? (
              <span className="ml-2 text-[11px] font-normal text-muted">
                {status.ahead > 0 ? `↑${status.ahead}` : ''}
                {status.behind > 0 ? ` ↓${status.behind}` : ''}
              </span>
            ) : null}
          </div>
          <div className="truncate text-[11px] text-muted">
            {loading
              ? 'Refreshing changes…'
              : entries.length === 0
                ? 'Working tree clean'
                : `${entries.length} ${entries.length === 1 ? 'file' : 'files'}`}
            {!loading && entries.length > 0 ? (
              <span className="ml-2">
                <span className="text-[var(--ic-green)]">+{totalAdditions}</span>
                {' '}
                <span className="text-[var(--ic-red)]">−{totalDeletions}</span>
              </span>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          className="shrink-0 rounded-md border border-line bg-panel px-2.5 py-1.5 text-[11.5px] font-medium text-ink active:scale-[0.97]"
          onClick={refresh}
          disabled={loading}
        >
          Refresh
        </button>
      </div>

      <div className="shell-scroll min-h-0 flex-1">
        {error !== null ? (
          <div className="m-4 rounded-md border border-line bg-panel p-3 text-[12.5px] text-[var(--ic-red)]">
            {error}
          </div>
        ) : null}
        {!loading && error === null && entries.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
            <div className="text-[13.5px] font-medium text-ink">No changes</div>
            <div className="text-[12px] text-muted">Edits from the agent will appear here.</div>
          </div>
        ) : null}

        {entries.length > 0 ? (
          <div className="border-b border-line bg-panel px-2 py-1.5">
            {entries.map(({ area, entry }) => {
              const active = selection?.entry.path === entry.path
                && selection.entry.area === entry.area
              const letter = statusLetter(entry)
              const { dir, name } = splitPath(entry.path)
              return (
                <button
                  key={`${area}:${entry.path}`}
                  type="button"
                  className={`shell-file-row flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left ${active ? 'bg-raised' : ''}`}
                  onClick={() => setSelection({ entry, scope: area })}
                >
                  <span className={`shell-mono w-4 shrink-0 text-center text-[11.5px] font-semibold ${statusTone(letter)}`}>
                    {letter}
                  </span>
                  <span className="shell-mono min-w-0 flex-1 truncate text-[12px] text-ink">
                    {dir !== '' ? <span className="text-muted">{dir}</span> : null}
                    {name}
                  </span>
                  {entry.additions !== undefined || entry.deletions !== undefined ? (
                    <span className="shell-mono shrink-0 text-[10.5px]">
                      <span className="text-[var(--ic-green)]">+{entry.additions ?? 0}</span>
                      {' '}
                      <span className="text-[var(--ic-red)]">−{entry.deletions ?? 0}</span>
                    </span>
                  ) : null}
                  {area === 'staged' ? (
                    <span className="shrink-0 rounded border border-line px-1 py-px text-[9.5px] text-muted">staged</span>
                  ) : null}
                </button>
              )
            })}
          </div>
        ) : null}

        {selection !== null ? (
          <div className="pb-6">
            <div className="flex items-center gap-2 border-b border-line bg-canvas px-4 py-2">
              <span className="shell-mono min-w-0 flex-1 truncate text-[11.5px] text-muted">
                {selection.entry.path}
              </span>
              {diffLoading ? <span className="shrink-0 text-[11px] text-muted">Loading diff…</span> : null}
              {!diffLoading && diff !== null && diff.binary === true ? (
                <span className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] text-muted">Binary</span>
              ) : null}
            </div>
            {diffError !== null ? (
              <div className="m-4 rounded-md border border-line bg-panel p-3 text-[12.5px] text-[var(--ic-red)]">
                {diffError}
              </div>
            ) : null}
            {!diffLoading && diffError === null && patch.trim() === '' ? (
              <div className="px-4 py-6 text-center text-[12px] text-muted">No textual diff for this file.</div>
            ) : null}
            {!diffLoading && lines.length > 0 ? (
              <div className="shell-mono overflow-x-auto text-[11px] leading-[1.55]">
                {lines.map((line, index) => {
                  if (line.kind === 'meta') return null
                  if (line.kind === 'hunk') {
                    return (
                      <div key={index} className="shell-diff-hunk whitespace-pre px-3 py-0.5 text-[10.5px]">
                        {line.text}
                      </div>
                    )
                  }
                  const number = line.newNumber ?? line.oldNumber
                  return (
                    <div
                      key={index}
                      className={`flex min-w-max ${line.kind === 'add' ? 'shell-diff-add' : line.kind === 'del' ? 'shell-diff-del' : ''}`}
                    >
                      <span className="w-9 shrink-0 select-none pr-2 text-right text-[10px] text-muted">
                        {number ?? ''}
                      </span>
                      <span className="w-4 shrink-0 select-none text-center text-[10.5px] text-muted">
                        {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
                      </span>
                      <span className="whitespace-pre pr-4 text-ink">{line.text === '' ? ' ' : line.text}</span>
                    </div>
                  )
                })}
                {diff?.truncated === true ? (
                  <div className="px-4 py-2 text-[11px] text-muted">This diff was truncated by the host.</div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
