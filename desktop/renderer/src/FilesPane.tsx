import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { ApiError } from '@shared/client/api/client'
import { listFiles, readFile, writeFile } from '@shared/client/api/files'
import type { FileEntry } from '@shared/client/types/files'
import type { Worktree } from '@shared/client/types/worktree'
import { Alert, Button } from '@shared/ui'
import {
  buffersFor,
  editable,
  isDirty,
  MAX_EDIT_BYTES,
  type FileBuffer,
} from './file-buffers'

interface FilesPaneProps {
  hostId: string | null
  worktree: Worktree | null
  refreshKey: string
  openRequest?: { path: string; line: number; nonce: number } | null
  onOpenHandled?: () => void
  onFileSaved?: () => void
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function sortEntries(entries: FileEntry[]): FileEntry[] {
  return entries
    .filter((entry) => entry.name !== '.git')
    .slice()
    .sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === 'directory' ? -1 : 1
      return left.name.localeCompare(right.name)
    })
}

const MAX_VIEW_LINES = 2000

export function FilesPane({ hostId, worktree, refreshKey, openRequest, onOpenHandled, onFileSaved }: FilesPaneProps) {
  const store = worktree ? buffersFor(worktree.id) : null
  const storeRef = useRef(store)
  storeRef.current = store
  const [dirs, setDirs] = useState<Record<string, FileEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState('')
  const [buffers, setBuffers] = useState<Map<string, FileBuffer>>(
    () => new Map(store ?? []),
  )
  const [rootLoading, setRootLoading] = useState(false)
  const [fileLoading, setFileLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const inFlight = useRef<Set<string>>(new Set())
  const selectedRef = useRef('')
  const lastRefreshKey = useRef(refreshKey)
  const generation = useRef(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const pendingLine = useRef(0)

  selectedRef.current = selected
  const buffer = selected.length > 0 ? buffers.get(selected) ?? null : null
  const dirty = buffer !== null && isDirty(buffer)
  const canEdit = buffer !== null && editable(buffer)
  const lineNumbers = useMemo(() => {
    if (buffer === null) return []
    const count = buffer.text.split('\n').length
    return Array.from({ length: count }, (_, index) => index + 1)
  }, [buffer?.text])

  function writeBuffer(path: string, next: FileBuffer): void {
    store?.set(path, next)
    if (storeRef.current !== store) return
    setBuffers((current) => {
      const copy = new Map(current)
      copy.set(path, next)
      return copy
    })
  }

  async function loadDir(path: string): Promise<void> {
    if (!hostId || !worktree || inFlight.current.has(path)) return
    const epoch = generation.current
    inFlight.current.add(path)
    if (path === '') setRootLoading(true)
    try {
      const listing = await listFiles(hostId, worktree.id, path)
      if (generation.current !== epoch) return
      setDirs((current) => ({ ...current, [path]: listing.entries }))
    } catch (cause) {
      if (generation.current === epoch) {
        setError(errorText(cause, `Unable to read ${path || 'the project root'}.`))
      }
    } finally {
      inFlight.current.delete(path)
      if (generation.current === epoch && path === '') setRootLoading(false)
    }
  }

  async function loadBuffer(path: string, force = false): Promise<void> {
    if (!hostId || !worktree || path.length === 0) return
    const existing = store?.get(path)
    if (existing !== undefined && !force) return
    const epoch = generation.current
    setFileLoading(true)
    setError(null)
    try {
      const result = await readFile(hostId, worktree.id, path)
      if (generation.current !== epoch) return
      const latest = store?.get(path)
      if (latest !== undefined && isDirty(latest)) return
      const text = result.data ?? ''
      writeBuffer(path, {
        text,
        savedText: text,
        size: result.size,
        ...(result.etag !== undefined ? { etag: result.etag } : {}),
        binary: result.binary,
        tooLarge: result.tooLarge,
        missingTrailingNewline: result.missingTrailingNewline,
        conflict: null,
      })
    } catch (cause) {
      if (generation.current === epoch) {
        setError(errorText(cause, 'The file could not be read.'))
      }
    } finally {
      if (generation.current === epoch) setFileLoading(false)
    }
  }

  function refreshAll(): void {
    if (!hostId || !worktree) return
    for (const path of ['', ...expanded]) void loadDir(path)
    if (selected.length > 0) {
      const current = store?.get(selected)
      if (current === undefined || !isDirty(current)) void loadBuffer(selected, true)
    }
  }

  useEffect(() => {
    generation.current += 1
    setDirs({})
    setExpanded(new Set())
    setSelected('')
    selectedRef.current = ''
    setBuffers(new Map(store ?? []))
    setError(null)
    setNotice(null)
    setFileLoading(false)
    inFlight.current.clear()
    if (hostId && worktree) void loadDir('')
    // loadDir is intentionally read from the current render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, worktree?.id])

  useEffect(() => {
    if (refreshTick === 0) return
    refreshAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick])

  useEffect(() => {
    if (lastRefreshKey.current === refreshKey) return
    lastRefreshKey.current = refreshKey
    if (!hostId || !worktree) return
    refreshAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  useEffect(() => {
    if (!openRequest) return
    pendingLine.current = openRequest.line
    setSelected(openRequest.path)
    selectedRef.current = openRequest.path
    setError(null)
    setNotice(null)
    const existing = store?.get(openRequest.path)
    if (existing === undefined) void loadBuffer(openRequest.path)
    else if (!isDirty(existing)) void loadBuffer(openRequest.path, true)
    onOpenHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest?.nonce])

  useEffect(() => {
    if (pendingLine.current === 0 || buffer === null || selected.length === 0) return
    if (buffer.binary || buffer.tooLarge) {
      pendingLine.current = 0
      return
    }
    const textarea = textareaRef.current
    if (!textarea) {
      pendingLine.current = 0
      return
    }
    const lines = buffer.text.split('\n')
    const line = Math.max(1, Math.min(pendingLine.current, lines.length))
    textarea.scrollTop = Math.max(0, (line - 1) * 20)
    const start = lines.slice(0, line - 1).reduce((sum, value) => sum + value.length + 1, 0)
    textarea.focus()
    textarea.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0))
    pendingLine.current = 0
  }, [buffer?.text, selected])

  function toggleDir(path: string): void {
    const next = new Set(expanded)
    if (next.has(path)) {
      next.delete(path)
      setExpanded(next)
      return
    }
    next.add(path)
    setExpanded(next)
    if (dirs[path] === undefined) void loadDir(path)
  }

  function selectFile(path: string): void {
    setSelected(path)
    selectedRef.current = path
    setError(null)
    setNotice(null)
    const existing = store?.get(path)
    if (existing === undefined) void loadBuffer(path)
    else if (!isDirty(existing)) void loadBuffer(path, true)
  }

  function updateText(next: string): void {
    if (!selected) return
    const current = store?.get(selected)
    if (!current || !editable(current)) return
    setNotice(null)
    writeBuffer(selected, { ...current, text: next })
  }

  async function save(overwrite = false): Promise<void> {
    if (!hostId || !worktree || !selected || !buffer || saving || !canEdit) return
    if (!overwrite && !isDirty(buffer)) return
    const path = selected
    const data = buffer.text
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const result = await writeFile(hostId, worktree.id, {
        path,
        data,
        ...(overwrite
          ? {}
          : buffer.etag !== undefined
            ? { expectedEtag: buffer.etag }
            : {}),
      })
      const latest = store?.get(path)
      if (latest === undefined) return
      writeBuffer(path, {
        ...latest,
        savedText: data,
        size: result.size,
        ...(result.etag !== undefined ? { etag: result.etag } : {}),
        missingTrailingNewline: data.length > 0 && !data.endsWith('\n'),
        conflict: null,
      })
      if (storeRef.current === store) {
        setNotice(`Saved ${path}.`)
        onFileSaved?.()
      }
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 409 || cause.code === 'changed_on_disk')) {
        const details = cause.details ?? {}
        const latest = store?.get(path)
        if (latest !== undefined) {
          writeBuffer(path, {
            ...latest,
            conflict: {
              ...(typeof details.currentEtag === 'string' ? { currentEtag: details.currentEtag } : {}),
              missing: details.missing === true,
            },
          })
        }
      } else if (storeRef.current === store) {
        setError(cause instanceof ApiError ? cause.message : 'The file could not be saved.')
      }
    } finally {
      setSaving(false)
    }
  }

  function reloadFromDisk(): void {
    if (selected) void loadBuffer(selected, true)
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void save()
      return
    }
    if (event.key !== 'Tab' || buffer === null) return
    event.preventDefault()
    const target = event.currentTarget
    const start = target.selectionStart
    const end = target.selectionEnd
    updateText(`${buffer.text.slice(0, start)}  ${buffer.text.slice(end)}`)
    requestAnimationFrame(() => {
      const next = start + 2
      target.selectionStart = next
      target.selectionEnd = next
    })
  }

  function renderDir(path: string, depth: number): ReactNode {
    const entries = dirs[path]
    if (!entries) return null
    return sortEntries(entries).map((entry) => {
      const directory = entry.kind === 'directory'
      const open = expanded.has(entry.path)
      const entryBuffer = buffers.get(entry.path)
      const entryDirty = entryBuffer !== undefined && isDirty(entryBuffer)
      return (
        <div key={entry.path}>
          <button
            type="button"
            onClick={() => (directory ? toggleDir(entry.path) : selectFile(entry.path))}
            className={`flex h-7 w-full items-center gap-1 rounded text-left text-[11px] ${
              selected === entry.path ? 'bg-panel text-ink' : 'text-ink hover:bg-panel'
            }`}
            style={{ paddingLeft: 6 + depth * 12 }}
            aria-expanded={directory ? open : undefined}
          >
            <span className="w-3 shrink-0 text-center text-[9px] text-faint" aria-hidden="true">
              {directory ? (open ? '▾' : '▸') : '·'}
            </span>
            <span className="truncate">{entry.name}</span>
            {entryDirty ? (
              <span className="ml-auto shrink-0 pr-1 text-[11px] leading-none text-accent" aria-label="Unsaved changes">•</span>
            ) : null}
          </button>
          {directory && open ? (
            dirs[entry.path] === undefined ? (
              <p className="py-1 text-[10.5px] text-faint" style={{ paddingLeft: 24 + depth * 12 }}>
                Loading…
              </p>
            ) : (
              renderDir(entry.path, depth + 1)
            )
          ) : null}
        </div>
      )
    })
  }

  const rootEntries = dirs[''] ? sortEntries(dirs['']) : null
  const previewLines = buffer !== null ? buffer.text.split('\n') : []
  const visibleLines = previewLines.slice(0, MAX_VIEW_LINES)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-[0_0_45%] flex-col border-b border-line">
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2">
          <span className="text-[11px] font-medium text-muted">Files</span>
          <span className="min-w-0 truncate font-mono text-[10px] text-faint">{worktree?.branch ?? ''}</span>
          <button
            type="button"
            onClick={() => setRefreshTick((value) => value + 1)}
            disabled={!hostId || !worktree}
            className="ml-auto grid h-6 w-6 place-items-center rounded text-[12px] text-muted transition-colors hover:bg-panel hover:text-ink disabled:pointer-events-none disabled:opacity-40"
            aria-label="Refresh files"
            title="Refresh files"
          >
            ↻
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-1">
          {!worktree ? (
            <p className="px-2 py-1 text-[11.5px] text-muted">No worktree selected.</p>
          ) : rootEntries === null ? (
            <p className="px-2 py-1 text-[11.5px] text-muted">{rootLoading ? 'Loading files…' : 'Files unavailable.'}</p>
          ) : rootEntries.length === 0 ? (
            <p className="px-2 py-1 text-[11.5px] text-muted">This folder is empty.</p>
          ) : (
            renderDir('', 0)
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-muted">
            {selected || 'Select a file'}
          </span>
          {dirty ? <span className="shrink-0 text-[10px] text-accent">Unsaved</span> : null}
          {buffer ? <span className="shrink-0 text-[10px] text-faint">{formatSize(buffer.size)}</span> : null}
          {canEdit ? (
            <button
              type="button"
              onClick={() => void save()}
              disabled={!dirty || saving}
              className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-accent transition-colors hover:bg-accent/10 disabled:pointer-events-none disabled:opacity-40"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          ) : null}
        </div>

        {notice !== null ? (
          <div className="border-b border-line bg-panel px-2 py-1 text-[10.5px] text-muted">{notice}</div>
        ) : null}

        {buffer?.conflict ? (
          <div className="border-b border-line p-2">
            <Alert
              type="warning"
              showIcon
              message={buffer.conflict.missing ? 'This file was deleted on disk.' : 'This file changed on disk.'}
              description={
                buffer.conflict.missing
                  ? 'Overwrite to recreate it with your version.'
                  : 'Overwrite the disk version, or reload it and lose your edits.'
              }
              action={
                <div className="flex items-center gap-1.5">
                  <Button size="small" onClick={() => void save(true)} loading={saving}>Overwrite</Button>
                  {buffer.conflict.missing ? null : (
                    <Button size="small" onClick={reloadFromDisk}>Reload</Button>
                  )}
                </div>
              }
            />
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-auto">
          {error !== null ? (
            <p className="p-2 text-[11px] text-[var(--ic-red)]">{error}</p>
          ) : selected.length === 0 ? (
            <p className="p-2 text-[11px] text-faint">Select a file to view it.</p>
          ) : fileLoading && buffer === null ? (
            <p className="p-2 text-[11px] text-faint">Loading file…</p>
          ) : buffer === null ? (
            <p className="p-2 text-[11px] text-faint">File unavailable.</p>
          ) : buffer.binary ? (
            <p className="p-2 text-[11px] text-muted">Binary file · {formatSize(buffer.size)}</p>
          ) : buffer.tooLarge ? (
            <p className="p-2 text-[11px] text-muted">File too large to display · {formatSize(buffer.size)}</p>
          ) : canEdit ? (
            <div className="flex h-full min-h-0">
              <div
                ref={gutterRef}
                className="w-9 shrink-0 overflow-hidden border-r border-line bg-panel py-1 text-right font-mono text-[10.5px] leading-5 text-faint"
                aria-hidden="true"
              >
                {lineNumbers.map((line) => (
                  <div key={line} className="pr-1.5">{line}</div>
                ))}
              </div>
              <textarea
                ref={textareaRef}
                value={buffer.text}
                onChange={(event) => updateText(event.target.value)}
                onScroll={(event) => {
                  if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop
                }}
                onKeyDown={handleEditorKeyDown}
                wrap="off"
                spellCheck={false}
                className="min-h-0 flex-1 resize-none overflow-auto whitespace-pre bg-transparent px-2 py-1 font-mono text-[10.5px] leading-5 text-ink outline-none"
                style={{ tabSize: 4 }}
                aria-label={`Edit ${selected}`}
              />
            </div>
          ) : (
            <div className="h-full overflow-auto">
              <p className="border-b border-line px-2 py-1 text-[10.5px] text-faint">
                Read-only · {formatSize(buffer.size)}; files over {formatSize(MAX_EDIT_BYTES)} open here for viewing only.
              </p>
              <div className="min-w-max py-1 font-mono text-[10.5px] leading-5" style={{ tabSize: 4 }}>
                {visibleLines.map((line, index) => (
                  <div key={index} className="flex whitespace-pre">
                    <span className="w-8 shrink-0 select-none pr-1.5 text-right text-faint">{index + 1}</span>
                    <span className="pr-3">{line.replaceAll('\t', '    ') || ' '}</span>
                  </div>
                ))}
                {previewLines.length > MAX_VIEW_LINES ? (
                  <p className="px-2 py-1 text-[10.5px] text-faint">
                    Showing the first {MAX_VIEW_LINES.toLocaleString()} of {previewLines.length.toLocaleString()} lines.
                  </p>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
