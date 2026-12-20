import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listFiles, readFile } from '@shared/client/api/files'
import type { FileEntry } from '@shared/client/types/files'

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

function isImage(path: string): boolean {
  return IMAGE_EXTENSIONS.includes(extensionOf(path))
}

function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function parentOf(path: string): string {
  const at = path.lastIndexOf('/')
  return at < 0 ? '' : path.slice(0, at)
}

export function FilesView({
  hostId,
  worktreeId,
  branch,
  openFileRequest = null,
}: {
  hostId: string
  worktreeId: string
  branch: string
  openFileRequest?: { path: string; nonce: number } | null
}) {
  const [path, setPath] = useState('')
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [previewPath, setPreviewPath] = useState<string | null>(null)
  const [previewText, setPreviewText] = useState<string | null>(null)
  const [previewImage, setPreviewImage] = useState<string | null>(null)
  const [previewMessage, setPreviewMessage] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewSize, setPreviewSize] = useState(0)
  const imageUrlRef = useRef<string | null>(null)

  const loadDirectory = useCallback((target: string) => {
    setLoading(true)
    setError(null)
    void listFiles(hostId, worktreeId, target, { hideIgnored: true, hideDotfiles: false })
      .then((result) => {
        const sorted = [...result.entries].sort((left, right) => {
          const leftDir = left.kind === 'directory' ? 0 : 1
          const rightDir = right.kind === 'directory' ? 0 : 1
          if (leftDir !== rightDir) return leftDir - rightDir
          return left.name.localeCompare(right.name)
        })
        setEntries(sorted)
      })
      .catch((cause: unknown) => {
        setEntries([])
        setError(cause instanceof Error ? cause.message : 'Could not read this folder.')
      })
      .finally(() => setLoading(false))
  }, [hostId, worktreeId])

  useEffect(() => {
    loadDirectory('')
  }, [loadDirectory])

  const releaseImage = useCallback(() => {
    if (imageUrlRef.current !== null) {
      URL.revokeObjectURL(imageUrlRef.current)
      imageUrlRef.current = null
    }
  }, [])

  useEffect(() => releaseImage, [releaseImage])

  const openFile = useCallback((target: string) => {
    setPreviewPath(target)
    setPreviewText(null)
    setPreviewImage(null)
    setPreviewMessage(null)
    setPreviewSize(0)
    setPreviewLoading(true)
    releaseImage()
    if (isImage(target)) {
      const query = new URLSearchParams({ path: target })
      void fetch(`/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file/preview?${query.toString()}`)
        .then(async (response) => {
          if (!response.ok) throw new Error(`Preview failed (${response.status}).`)
          const blob = await response.blob()
          const url = URL.createObjectURL(blob)
          imageUrlRef.current = url
          setPreviewImage(url)
        })
        .catch((cause: unknown) => {
          setPreviewMessage(cause instanceof Error ? cause.message : 'Could not load the image.')
        })
        .finally(() => setPreviewLoading(false))
      return
    }
    void readFile(hostId, worktreeId, target)
      .then((result) => {
        setPreviewSize(result.size)
        if (result.binary) {
          setPreviewMessage(`Binary file · ${formatSize(result.size)} — open it on the desktop to inspect.`)
        } else if (result.tooLarge) {
          setPreviewMessage(`File is too large to preview · ${formatSize(result.size)}.`)
        } else {
          setPreviewText(result.data ?? '')
        }
      })
      .catch((cause: unknown) => {
        setPreviewMessage(cause instanceof Error ? cause.message : 'Could not read this file.')
      })
      .finally(() => setPreviewLoading(false))
  }, [hostId, worktreeId, releaseImage])

  const closeFile = useCallback(() => {
    releaseImage()
    setPreviewPath(null)
    setPreviewText(null)
    setPreviewImage(null)
    setPreviewMessage(null)
    setPreviewLoading(false)
  }, [releaseImage])

  useEffect(() => {
    if (openFileRequest === null || openFileRequest.path === '') return
    openFile(openFileRequest.path)
  }, [openFile, openFileRequest])

  const segments = useMemo(() => (path === '' ? [] : path.split('/')), [path])

  function navigateTo(target: string): void {
    setPath(target)
    loadDirectory(target)
  }

  if (previewPath !== null) {
    const name = previewPath.slice(previewPath.lastIndexOf('/') + 1)
    return (
      <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-2 py-2">
          <button
            type="button"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[15px] text-muted active:bg-raised"
            aria-label="Back to files"
            onClick={closeFile}
          >
            ‹
          </button>
          <div className="min-w-0 flex-1">
            <div className="shell-mono truncate text-[12px] font-medium text-ink">{name}</div>
            <div className="shell-mono truncate text-[10.5px] text-muted">{parentOf(previewPath) || '.'}</div>
          </div>
          {previewSize > 0 ? <span className="shrink-0 text-[11px] text-muted">{formatSize(previewSize)}</span> : null}
        </div>
        <div className="shell-scroll min-h-0 flex-1">
          {previewLoading ? (
            <div className="px-4 py-6 text-center text-[12px] text-muted">Loading file…</div>
          ) : null}
          {previewMessage !== null ? (
            <div className="m-4 rounded-md border border-line bg-panel p-4 text-center text-[12.5px] text-muted">
              {previewMessage}
            </div>
          ) : null}
          {previewImage !== null ? (
            <div className="flex items-start justify-center p-4">
              <img src={previewImage} alt={name} className="max-h-full max-w-full rounded-md border border-line" />
            </div>
          ) : null}
          {previewText !== null ? (
            <div className="shell-mono overflow-x-auto pb-6 text-[11px] leading-[1.55]">
              {previewText.split('\n').map((line, index) => (
                <div key={index} className="flex min-w-max">
                  <span className="w-10 shrink-0 select-none pr-2 text-right text-[10px] text-muted">
                    {index + 1}
                  </span>
                  <span className="whitespace-pre pr-4 text-ink">{line === '' ? ' ' : line}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
      <div className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <button
          type="button"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[15px] text-muted active:bg-raised disabled:opacity-30"
          aria-label="Up one folder"
          disabled={path === ''}
          onClick={() => navigateTo(parentOf(path))}
        >
          ‹
        </button>
        <div className="shell-mono flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-[11.5px]">
          <button
            type="button"
            className="shrink-0 text-muted"
            onClick={() => navigateTo('')}
          >
            {branch || 'worktree'}
          </button>
          {segments.map((segment, index) => (
            <span key={`${segment}:${index}`} className="flex min-w-0 items-center gap-1">
              <span className="text-muted">/</span>
              <button
                type="button"
                className="max-w-[130px] truncate text-ink"
                onClick={() => navigateTo(segments.slice(0, index + 1).join('/'))}
              >
                {segment}
              </button>
            </span>
          ))}
        </div>
        <button
          type="button"
          className="shrink-0 rounded-md border border-line bg-panel px-2 py-1 text-[11px] font-medium text-ink active:scale-[0.97]"
          onClick={() => loadDirectory(path)}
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
        {loading && entries.length === 0 ? (
          <div className="px-4 py-6 text-center text-[12px] text-muted">Loading files…</div>
        ) : null}
        {!loading && error === null && entries.length === 0 ? (
          <div className="px-4 py-8 text-center text-[12px] text-muted">This folder is empty.</div>
        ) : null}
        {entries.length > 0 ? (
          <div className="px-1.5 py-1.5">
            {entries.map((entry) => {
              const directory = entry.kind === 'directory'
              return (
                <button
                  key={entry.path}
                  type="button"
                  className="shell-file-row flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left"
                  onClick={() => (directory ? navigateTo(entry.path) : openFile(entry.path))}
                >
                  {directory ? (
                    <span className="w-4 shrink-0 text-center text-[13px] text-[var(--ic-blue)]">▸</span>
                  ) : (
                    <span className="shell-mono w-6 shrink-0 text-right text-[9px] uppercase text-muted">
                      {extensionOf(entry.name).slice(0, 4) || '·'}
                    </span>
                  )}
                  <span className="shell-mono min-w-0 flex-1 truncate text-[12px] text-ink">{entry.name}</span>
                  {!directory && entry.size !== undefined ? (
                    <span className="shrink-0 text-[10.5px] text-muted">{formatSize(entry.size)}</span>
                  ) : null}
                  {directory ? (
                    <span className="shrink-0 text-[12px] text-muted">›</span>
                  ) : null}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
    </div>
  )
}
