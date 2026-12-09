import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ApiError } from '@shared/client/api/client'
import {
  cancelFileSearch,
  searchFiles,
  type FileSearchInput,
} from '@shared/client/api/files'
import type { FileSearchMatch, FileSearchResult } from '@shared/client/types/files'
import type { Worktree } from '@shared/client/types/worktree'
import { Button, Input } from '@shared/ui'

interface SearchPaneProps {
  hostId: string | null
  worktree: Worktree | null
  onOpenFile: (path: string, line: number) => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function searchID(): string {
  return `desktop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function SearchPane({ hostId, worktree, onOpenFile }: SearchPaneProps) {
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [regex, setRegex] = useState(false)
  const [result, setResult] = useState<FileSearchResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const searchRef = useRef('')

  useEffect(() => {
    abortRef.current?.abort()
    abortRef.current = null
    searchRef.current = ''
    setResult(null)
    setError(null)
    setLoading(false)
  }, [hostId, worktree?.id])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      if (hostId && worktree && searchRef.current) {
        void cancelFileSearch(hostId, worktree.id, searchRef.current).catch(() => {})
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, worktree?.id])

  const groups = useMemo(() => {
    if (!result) return []
    const map = new Map<string, FileSearchMatch[]>()
    for (const match of result.matches) {
      const existing = map.get(match.path)
      if (existing) existing.push(match)
      else map.set(match.path, [match])
    }
    return Array.from(map.entries())
  }, [result])

  async function runSearch(overrides: Partial<FileSearchInput> = {}): Promise<void> {
    const trimmed = (overrides.query ?? query).trim()
    if (!hostId || !worktree || trimmed.length === 0) {
      abortRef.current?.abort()
      abortRef.current = null
      if (hostId && worktree && searchRef.current) {
        void cancelFileSearch(hostId, worktree.id, searchRef.current).catch(() => {})
        searchRef.current = ''
      }
      setLoading(false)
      setResult(null)
      setError(null)
      return
    }
    abortRef.current?.abort()
    if (searchRef.current) {
      void cancelFileSearch(hostId, worktree.id, searchRef.current).catch(() => {})
    }
    const id = searchID()
    searchRef.current = id
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError(null)
    setResult(null)
    try {
      const next = await searchFiles(hostId, worktree.id, {
        searchId: id,
        query: trimmed,
        caseSensitive: overrides.caseSensitive ?? caseSensitive,
        wholeWord: overrides.wholeWord ?? wholeWord,
        regex: overrides.regex ?? regex,
        limit: 200,
      }, controller.signal)
      if (searchRef.current !== id) return
      setResult(next)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (searchRef.current === id) setError(errorText(cause, 'The search failed.'))
    } finally {
      if (searchRef.current === id) setLoading(false)
    }
  }

  function submit(event: FormEvent): void {
    event.preventDefault()
    void runSearch()
  }

  function toggle(kind: 'case' | 'word' | 'regex'): void {
    const nextCase = kind === 'case' ? !caseSensitive : caseSensitive
    const nextWord = kind === 'word' ? !wholeWord : wholeWord
    const nextRegex = kind === 'regex' ? !regex : regex
    if (kind === 'case') setCaseSensitive(nextCase)
    if (kind === 'word') setWholeWord(nextWord)
    if (kind === 'regex') setRegex(nextRegex)
    if (query.trim().length > 0) {
      void runSearch({
        caseSensitive: nextCase,
        wholeWord: nextWord,
        regex: nextRegex,
      })
    }
  }

  function cancel(): void {
    abortRef.current?.abort()
    if (hostId && worktree && searchRef.current) {
      void cancelFileSearch(hostId, worktree.id, searchRef.current).catch(() => {})
    }
    setLoading(false)
  }

  const toggleClass = (active: boolean) =>
    `grid h-5 min-w-5 place-items-center rounded px-1 text-[10px] font-medium transition-colors ${
      active ? 'bg-panel text-ink' : 'text-muted hover:bg-panel hover:text-ink'
    }`

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form className="flex shrink-0 items-center gap-1.5 border-b border-line px-2 py-1.5" onSubmit={submit}>
        <Input
          size="small"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search this worktree"
          spellCheck={false}
          aria-label="Search query"
          autoFocus
        />
        <Button size="small" htmlType="submit" loading={loading} disabled={query.trim().length === 0 || !worktree}>
          Search
        </Button>
      </form>
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1">
        <button type="button" className={toggleClass(caseSensitive)} aria-pressed={caseSensitive} title="Match case" onClick={() => toggle('case')}>Aa</button>
        <button type="button" className={toggleClass(wholeWord)} aria-pressed={wholeWord} title="Whole word" onClick={() => toggle('word')}>W</button>
        <button type="button" className={toggleClass(regex)} aria-pressed={regex} title="Regular expression (RE2)" onClick={() => toggle('regex')}>.*</button>
        <span className="ml-auto min-w-0 truncate text-[10px] text-faint">
          {loading
            ? 'Searching…'
            : result
              ? `${result.matches.length} matches · ${groups.length} files · ${result.scannedFiles} scanned`
              : 'Literal search by default'}
        </span>
        {loading ? (
          <button type="button" onClick={cancel} className="rounded px-1 py-0.5 text-[10px] text-danger hover:bg-danger/10">
            Cancel
          </button>
        ) : null}
      </div>

      {result?.truncated ? (
        <div className="border-b border-line bg-panel px-2 py-1 text-[10.5px] text-muted">
          Results were truncated; narrow the query or add include filters later.
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto">
        {error !== null ? (
          <p className="p-2 text-[11px] text-[var(--ic-red)]">{error}</p>
        ) : !worktree ? (
          <p className="p-2 text-[11px] text-muted">No worktree selected.</p>
        ) : loading ? (
          <p className="p-2 text-[11px] text-faint">Searching…</p>
        ) : result === null ? (
          <p className="p-2 text-[11px] text-faint">Type a query and press Enter.</p>
        ) : result.cancelled ? (
          <p className="p-2 text-[11px] text-muted">Search cancelled.</p>
        ) : groups.length === 0 ? (
          <p className="p-2 text-[11px] text-muted">No matches.</p>
        ) : (
          groups.map(([path, matches]) => (
            <div key={path} className="pb-1">
              <div className="flex items-center gap-2 px-2 py-1">
                <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-faint">{path}</span>
                <span className="shrink-0 text-[10px] text-faint">{matches.length}</span>
              </div>
              {matches.map((match) => (
                <button
                  key={`${match.line}:${match.column}`}
                  type="button"
                  onClick={() => onOpenFile(match.path, match.line)}
                  className="flex w-full items-start gap-2 px-2 py-1 text-left text-[10.5px] hover:bg-panel"
                >
                  <span className="w-10 shrink-0 text-right font-mono text-[9.5px] text-faint">{match.line}:{match.column}</span>
                  <span className="min-w-0 flex-1 truncate whitespace-pre font-mono text-muted">{match.text.trim().slice(0, 180)}</span>
                </button>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
