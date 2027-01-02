import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '@shared/client/api/client'
import {
  cancelFileSearch,
  replaceFiles,
  searchFiles,
  type FileSearchInput,
} from '@shared/client/api/files'
import type { FileReplaceResult, FileSearchMatch, FileSearchResult } from '@shared/client/types/files'
import type { WorktreeTabIdentity } from '@shared/workbench/workspace-tabs'
import { Alert, Button, Dialog, Input } from '@shared/ui'
import { CloseIcon, SearchIcon } from '@shared/workbench/icons'
import { folderIncludePattern } from './search-scope'
import { useT } from '@shared/i18n'

interface SearchPanelProps {
  identity: WorktreeTabIdentity
  /** Folder scope opened from the Files tree; pre-fills and labels include. */
  scopePath?: string | null
  onClearScope?: () => void
  onOpenFile: (identity: WorktreeTabIdentity, path: string, line: number) => void
  onFilesChanged?: () => void
}

interface MatchGroup {
  path: string
  matches: FileSearchMatch[]
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function splitPatterns(value: string): string[] {
  return value.split(/[\n,]/u).map((entry) => entry.trim()).filter(Boolean)
}

function searchID(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `search_${String(Date.now())}_${Math.random().toString(36).slice(2)}`
}

/** Highlights literal or regex query hits inside one match line. */
export function highlightSearchHit(
  text: string,
  query: string,
  caseSensitive: boolean,
  regex: boolean,
): ReactNode {
  const needle = query.trim()
  if (needle === '' || text === '') return text
  const ranges: Array<[number, number]> = []
  if (regex) {
    try {
      const pattern = new RegExp(needle, caseSensitive ? 'gu' : 'giu')
      let match: RegExpExecArray | null
      let guard = 0
      while ((match = pattern.exec(text)) !== null && guard < 200) {
        guard += 1
        if (match[0].length === 0) {
          pattern.lastIndex += 1
          continue
        }
        ranges.push([match.index, match.index + match[0].length])
      }
    } catch {
      return text
    }
  } else {
    const haystack = caseSensitive ? text : text.toLowerCase()
    const target = caseSensitive ? needle : needle.toLowerCase()
    let from = 0
    while (from < haystack.length && ranges.length < 200) {
      const at = haystack.indexOf(target, from)
      if (at === -1) break
      ranges.push([at, at + target.length])
      from = at + Math.max(1, target.length)
    }
  }
  if (ranges.length === 0) return text
  const parts: ReactNode[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) parts.push(text.slice(cursor, start))
    parts.push(
      <mark key={`${String(start)}:${String(end)}`} className="ic-search-hit rounded-[2px]">
        {text.slice(start, end)}
      </mark>,
    )
    cursor = end
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

/** Inspector search mode with literal/regex search and literal replace. */
export function SearchPanel({
  identity,
  scopePath = null,
  onClearScope,
  onOpenFile,
  onFilesChanged,
}: SearchPanelProps) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [regex, setRegex] = useState(false)
  const [include, setInclude] = useState(() =>
    scopePath === null ? '' : folderIncludePattern(scopePath))
  const [exclude, setExclude] = useState('')
  const [result, setResult] = useState<FileSearchResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [replacement, setReplacement] = useState('')
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [replaceReport, setReplaceReport] = useState<FileReplaceResult | null>(null)
  const [replacing, setReplacing] = useState(false)
  const searchIDRef = useRef<string | null>(null)
  const sequence = useRef(0)

  useEffect(() => {
    if (scopePath === null) return
    setInclude(folderIncludePattern(scopePath))
  }, [scopePath])

  function clearScope(): void {
    if (scopePath !== null && include.trim() === folderIncludePattern(scopePath)) {
      setInclude('')
    }
    onClearScope?.()
  }

  const groups = useMemo<MatchGroup[]>(() => {
    if (result === null) return []
    const map = new Map<string, FileSearchMatch[]>()
    for (const match of result.matches) {
      const list = map.get(match.path)
      if (list === undefined) map.set(match.path, [match])
      else list.push(match)
    }
    return [...map.entries()].map(([path, matches]) => ({ path, matches }))
  }, [result])

  async function runSearch(): Promise<void> {
    const trimmed = query.trim()
    if (trimmed === '') {
      setResult(null)
      setError(null)
      return
    }
    if (searchIDRef.current !== null) {
      void cancelFileSearch(identity.hostId, identity.worktreeId, searchIDRef.current).catch(() => undefined)
    }
    const id = searchID()
    searchIDRef.current = id
    const request = ++sequence.current
    setLoading(true)
    setError(null)
    const input: FileSearchInput = {
      searchId: id,
      query: trimmed,
      caseSensitive,
      wholeWord,
      regex,
      include: splitPatterns(include),
      exclude: splitPatterns(exclude),
    }
    try {
      const found = await searchFiles(identity.hostId, identity.worktreeId, input)
      if (request !== sequence.current) return
      setResult(found)
      if (found.cancelled) setLoading(false)
    } catch (cause) {
      if (request !== sequence.current) return
      setError(errorText(cause, t('Unable to search this worktree.')))
      setResult(null)
    } finally {
      if (request === sequence.current) setLoading(false)
    }
  }

  async function cancel(): Promise<void> {
    const id = searchIDRef.current
    if (id === null) return
    searchIDRef.current = null
    sequence.current += 1
    setLoading(false)
    try {
      await cancelFileSearch(identity.hostId, identity.worktreeId, id)
    } catch {
      // The search may already have finished.
    }
  }

  async function replaceAll(): Promise<void> {
    if (result === null || replacing) return
    const paths = [...new Set(result.matches.map((match) => match.path))]
    setConfirmReplace(false)
    setReplacing(true)
    setError(null)
    setReplaceReport(null)
    try {
      const report = await replaceFiles(identity.hostId, identity.worktreeId, {
        query: query.trim(),
        replacement,
        caseSensitive,
        wholeWord,
        regex: false,
        paths,
      })
      onFilesChanged?.()
      await runSearch()
      setReplaceReport(report)
    } catch (cause) {
      setError(errorText(cause, t('Unable to replace in these files.')))
    } finally {
      setReplacing(false)
    }
  }

  const toggle = (
    label: string,
    title: string,
    pressed: boolean,
    onToggle: () => void,
  ) => (
    <button
      type="button"
      aria-pressed={pressed}
      title={title}
      onClick={onToggle}
      className={`ic-search-toggle inline-flex h-6 min-w-6 items-center justify-center rounded px-1.5 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
        pressed ? 'ic-search-toggle-active bg-accent/20 text-accent' : 'text-muted hover:bg-panel-raised hover:text-ink'
      }`}
    >
      {label}
    </button>
  )

  return (
    <section aria-label={t('Search files')} className="ic-search-panel flex min-h-0 flex-1 flex-col">
      <div className="ic-search-controls space-y-1.5 border-b border-line px-2 py-2">
        {scopePath !== null ? (
          <div className="ic-search-scope flex items-center gap-1.5 rounded border border-line bg-panel-raised/50 px-2 py-1 text-[10.5px] text-muted">
            <span className="min-w-0 flex-1 truncate" title={scopePath}>
              {t('Searching in {path}', { path: scopePath })}
            </span>
            <button
              type="button"
              aria-label={t('Clear search scope')}
              title={t('Clear search scope')}
              onClick={clearScope}
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <CloseIcon className="h-3 w-3" />
            </button>
          </div>
        ) : null}
        <div className="flex items-center gap-1">
          <span className="shrink-0 text-muted"><SearchIcon className="h-3.5 w-3.5" /></span>
          <Input
            size="small"
            className="min-w-0 flex-1"
            value={query}
            placeholder={t('Search')}
            aria-label={t('Search query')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void runSearch()
              }
            }}
          />
          {loading ? (
            <Button size="sm" variant="ghost" className="shrink-0 whitespace-nowrap" onClick={() => void cancel()}>{t('Cancel')}</Button>
          ) : (
            <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={() => void runSearch()}>{t('Search')}</Button>
          )}
        </div>
        <div className="ic-search-toggles flex items-center gap-1">
          {toggle('Aa', t('Match case'), caseSensitive, () => setCaseSensitive((value) => !value))}
          {toggle('W', t('Whole word'), wholeWord, () => setWholeWord((value) => !value))}
          {toggle('.*', t('Use regular expression'), regex, () => setRegex((value) => !value))}
        </div>
        <Input
          size="small"
          value={include}
          placeholder={t('files to include (e.g. src/**, *.ts)')}
          aria-label={t('Files to include')}
          onChange={(event) => setInclude(event.target.value)}
        />
        <Input
          size="small"
          value={exclude}
          placeholder={t('files to exclude')}
          aria-label={t('Files to exclude')}
          onChange={(event) => setExclude(event.target.value)}
        />
        <div className="flex items-center gap-1">
          <Input
            size="small"
            className="min-w-0 flex-1"
            value={replacement}
            placeholder={t('Replace with')}
            aria-label={t('Replace with')}
            disabled={regex}
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && result !== null && result.matches.length > 0) {
                event.preventDefault()
                setConfirmReplace(true)
              }
            }}
          />
          <Button
            size="sm"
            className="shrink-0 whitespace-nowrap"
            disabled={regex || result === null || result.matches.length === 0 || replacing}
            loading={replacing}
            onClick={() => setConfirmReplace(true)}
          >
            {t('Replace all')}
          </Button>
        </div>
      </div>

      {error !== null ? (
        <div className="px-2 py-1.5">
          <Alert type="error" showIcon message={error} closable onClose={() => setError(null)} />
        </div>
      ) : null}
      {replaceReport !== null ? (
        <div className="px-2 py-1.5">
          <Alert
            type="success"
            showIcon
            message={t('{count} replacements in {files} files.', { count: replaceReport.replacements, files: replaceReport.files })}
            description={replaceReport.results.filter((entry) => !entry.ok).length > 0
              ? t('{count} files were skipped.', { count: replaceReport.results.filter((entry) => !entry.ok).length })
              : undefined}
            closable
            onClose={() => setReplaceReport(null)}
          />
        </div>
      ) : null}

      <div className="ic-search-results min-h-0 flex-1 overflow-y-auto">
        {result === null && !loading ? (
          <p className="ic-inspector-empty px-3 py-4 text-[11px] text-muted">
            {t('Search this worktree for text. Regex uses RE2 syntax; regex replace is not supported.')}
          </p>
        ) : result !== null && result.matches.length === 0 && !loading ? (
          <p className="ic-inspector-empty px-3 py-4 text-[11px] text-muted">{t('No matches.')}</p>
        ) : (
          groups.map((group) => (
            <div key={group.path} className="ic-search-result border-b border-line/60">
              <button
                type="button"
                className="ic-search-result-head flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-panel-raised/60"
                onClick={() => onOpenFile(identity, group.path, group.matches[0]?.line ?? 1)}
              >
                <span className="ic-search-path min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink">
                  {group.path}
                </span>
                <span className="ic-chip shrink-0 rounded bg-panel-raised px-1 text-[9px] tabular-nums text-muted">
                  {group.matches.length}
                </span>
              </button>
              {group.matches.map((match) => (
                <button
                  key={`${match.path}:${String(match.line)}:${String(match.column)}`}
                  type="button"
                  className="ic-search-match flex w-full items-start gap-2 px-2 py-0.5 pl-5 text-left hover:bg-panel-raised/60"
                  title={t('Line {line}, column {column}', { line: match.line, column: match.column })}
                  onClick={() => onOpenFile(identity, match.path, match.line)}
                >
                  <span className="ic-search-line w-8 shrink-0 text-right font-mono text-[9.5px] tabular-nums text-muted">
                    {match.line}
                  </span>
                  <span className="ic-search-text min-w-0 flex-1 truncate font-mono text-[10.5px] text-muted">
                    {highlightSearchHit(match.text, query, caseSensitive, regex)}
                  </span>
                </button>
              ))}
            </div>
          ))
        )}
        {result !== null ? (
          <p className="ic-search-summary px-2 py-1.5 text-[9.5px] text-muted">
            {t('{matches} matches · {files} files scanned', { matches: result.matches.length, files: result.scannedFiles })}
            {result.truncated ? t(' · results truncated') : ''}
            {result.cancelled ? t(' · cancelled') : ''}
          </p>
        ) : null}
      </div>

      <Dialog
        open={confirmReplace}
        title={t('Replace all?')}
        description={t('Replace {matches} matches in {files} files with "{value}".', { matches: result?.matches.length ?? 0, files: groups.length, value: replacement })}
        onClose={() => setConfirmReplace(false)}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setConfirmReplace(false)}>{t('Cancel')}</Button>
            <Button variant="primary" tone="danger" onClick={() => void replaceAll()}>
              {t('Replace all')}
            </Button>
          </>
        )}
      >
        <p className="text-[11.5px] leading-relaxed text-muted">
          {t('This writes every listed file. Files that changed since the search are skipped.')}
        </p>
      </Dialog>
    </section>
  )
}
