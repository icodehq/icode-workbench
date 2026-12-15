import { useCallback, useDeferredValue, useEffect, useMemo, useState, type ComponentType } from 'react'
import { ApiError } from '@shared/client/api/client'
import { imagePreviewPath, mediaPreviewPath, readFile, readFileRange, readWholeFile } from '@shared/client/api/files'
import { gitApplyPatch, gitBlame, gitDiff, gitFileAtRevision } from '@shared/client/api/git'
import type { GitBlameLine, GitBlameResult } from '@shared/client/types/git'
import { Alert, Button, Dialog, ImagePreview, Menu, type MenuAnchor } from '@shared/ui'
import { CloseIcon, FileIcon, RefreshIcon } from '@shared/workbench/icons'
import {
  MAX_IMAGE_PREVIEW_BYTES,
  imageKindForPath,
  isRasterImageKind,
  svgDataURL,
} from '@shared/client/image-kinds'
import { CsvPreview } from '@shared/csv/CsvPreview'
import { isCsvPath } from '@shared/csv/csv-kinds'
import { HtmlPreview } from '@shared/html/HtmlPreview'
import type { PreviewChatTarget } from '@shared/preview/annotations/types'
import { isHtmlPath } from '@shared/html/html-kinds'
import { isMarkdownPath } from '@shared/markdown/markdown-kinds'
import { loadMarkdownPreview } from '@shared/markdown/lazy'
import type {
  MarkdownLabels,
  MarkdownOutlineHeading,
  MarkdownPreviewProps,
  MarkdownScrollTarget,
} from '@shared/markdown/types'
import { isPdfPath } from '@shared/client/pdf-kinds'
import { OFFICE_PREVIEW_MAX_BYTES, isMacroOfficePath, officeKindForPath } from '@shared/client/office-kinds'
import { mediaKindForPath } from '@shared/client/media-kinds'
import { saveFileCopy } from '@shared/client/file-actions'
import { loadPdfPreview } from '@shared/pdf/lazy'
import { createPdfRangeReader } from '@shared/pdf/pdf-range'
import type { PdfLabels, PdfPreviewProps } from '@shared/pdf/types'
import { loadOfficePreview } from '@shared/office/lazy'
import type { OfficeLabels, OfficePreviewProps } from '@shared/office/types'
import { MediaPreview } from '@shared/media/MediaPreview'
import type { MediaLabels } from '@shared/media/types'
import { FileActions } from '@shared/files/FileActions'
import type { FileActionLabels } from '@shared/files/types'
import { CodeViewer } from './CodeViewer'
import {
  ConflictMergeBar,
  parseConflictBlocks,
  resolveConflictBlock,
} from './ConflictMergeBar'
import { bufferKey, fileBuffers, isBufferDirty, useFileBuffer } from '@shared/workbench/files/file-buffers'
import { lineDiff, quickDiffCounts, type LineChange } from '@shared/workbench/files/line-diff'
import { quickChangeForLine, quickDiffPatch } from '@shared/workbench/files/quick-diff-actions'
import { useLocale, useT } from '@shared/i18n'
import { useWorkbenchPreferences } from '../preferences'

interface FileEditorPaneProps {
  hostId: string
  repoId: string
  worktreeId: string
  path: string
  onClose?: () => void
  gotoLine?: number | null
  onGitChanged?: () => void
  onShowHistory?: (path: string) => void
  onOpenFile?: (path: string, options?: { anchor?: string | null }) => void
  chatTargets?: PreviewChatTarget[]
  onActivateChatTab?: (tabKey: string) => void
}

function formatSize(size?: number): string {
  if (size === undefined) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) {
    const kilobytes = size / 1024
    return `${kilobytes < 10 ? kilobytes.toFixed(1) : Math.round(kilobytes)} KB`
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function formatRelativeTime(seconds: number, t: (key: string, params?: Record<string, string | number>) => string): string {
  const elapsed = Math.max(0, Date.now() / 1000 - seconds)
  if (elapsed < 60) return t('just now')
  if (elapsed < 3600) return t('{n}m ago', { n: Math.floor(elapsed / 60) })
  if (elapsed < 86400) return t('{n}h ago', { n: Math.floor(elapsed / 3600) })
  if (elapsed < 86400 * 30) return t('{n}d ago', { n: Math.floor(elapsed / 86400) })
  if (elapsed < 86400 * 365) return t('{n}mo ago', { n: Math.floor(elapsed / (86400 * 30)) })
  return t('{n}y ago', { n: Math.floor(elapsed / (86400 * 365)) })
}

type QuickStatus =
  | { kind: 'loading' }
  | { kind: 'ready'; patch: string }
  | { kind: 'message'; message: string }

const BLAME_SETTING_KEY = 'icode.web.inlineBlame'

function readBlameSetting(): boolean {
  try {
    return window.localStorage.getItem(BLAME_SETTING_KEY) !== 'off'
  } catch {
    return true
  }
}

function previewLines(source: string, start: number, count: number): string[] {
  if (count <= 0 || start <= 0) return []
  return source.split('\n').slice(start - 1, start - 1 + count)
}

/**
 * One editable file tab. The file tree lives in the right inspector; this pane
 * owns the buffer view, save actions and the conflict dialog.
 */
export function FileEditorPane({
  hostId,
  repoId,
  worktreeId,
  path,
  onClose,
  gotoLine = null,
  onGitChanged,
  onShowHistory,
  onOpenFile,
  chatTargets = [],
  onActivateChatTab,
}: FileEditorPaneProps) {
  const t = useT()
  const locale = useLocale()
  const preferences = useWorkbenchPreferences()
  const key = bufferKey(hostId, repoId, worktreeId, path)
  const buffer = useFileBuffer(key)
  const [caret, setCaret] = useState<{ line: number; column: number } | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [changes, setChanges] = useState<LineChange[]>([])
  const [quickIndex, setQuickIndex] = useState<number | null>(null)
  const [quickStatus, setQuickStatus] = useState<QuickStatus>({ kind: 'loading' })
  const [quickNote, setQuickNote] = useState<string | null>(null)
  const [quickBusy, setQuickBusy] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [blame, setBlame] = useState<GitBlameResult | null>(null)
  const [blameEnabled, setBlameEnabled] = useState(readBlameSetting)
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview')
  const [sourceMounted, setSourceMounted] = useState(false)
  const [previewNonce, setPreviewNonce] = useState(0)
  const [MarkdownPreviewComponent, setMarkdownPreviewComponent] =
    useState<ComponentType<MarkdownPreviewProps> | null>(null)
  const [markdownLoadFailed, setMarkdownLoadFailed] = useState(false)
  const [markdownLoadNonce, setMarkdownLoadNonce] = useState(0)
  const [markdownPreviewText, setMarkdownPreviewText] = useState('')
  const [csvPreviewText, setCsvPreviewText] = useState('')
  const [outline, setOutline] = useState<MarkdownOutlineHeading[]>([])
  const [outlineAnchor, setOutlineAnchor] = useState<MenuAnchor | null>(null)
  const [scrollHeading, setScrollHeading] = useState<MarkdownScrollTarget | null>(null)
  const [PdfPreviewComponent, setPdfPreviewComponent] =
    useState<ComponentType<PdfPreviewProps> | null>(null)
  const [pdfLoadFailed, setPdfLoadFailed] = useState(false)
  const [pdfLoadNonce, setPdfLoadNonce] = useState(0)
  const [pdfReloadNonce, setPdfReloadNonce] = useState(0)
  const [OfficePreviewComponent, setOfficePreviewComponent] =
    useState<ComponentType<OfficePreviewProps> | null>(null)
  const [officeLoadFailed, setOfficeLoadFailed] = useState(false)
  const [officeLoadNonce, setOfficeLoadNonce] = useState(0)
  const [officeReloadNonce, setOfficeReloadNonce] = useState(0)
  const [officeDownloadPending, setOfficeDownloadPending] = useState(false)
  const [mediaNonce, setMediaNonce] = useState(0)
  const [htmlReloadToken, setHtmlReloadToken] = useState(0)

  const ready = buffer !== undefined && buffer.load === 'ready'
  const editable = buffer !== undefined && buffer.load === 'ready' && !buffer.binary && !buffer.tooLarge
  const dirty = isBufferDirty(buffer)
  const original = buffer?.original ?? null
  const text = buffer?.text ?? ''
  const disk = buffer?.disk ?? 'current'
  const conflicts = useMemo(() => parseConflictBlocks(text), [text])
  const imageKind = imageKindForPath(path)
  const raster = isRasterImageKind(imageKind)
  const isSvg = imageKind === 'svg'
  const svgReadable = isSvg && ready && buffer !== undefined && !buffer.binary && !buffer.tooLarge
  const deferredSvg = useDeferredValue(text)
  const svgPreview = useMemo(
    () => svgReadable ? svgDataURL(deferredSvg) : null,
    [deferredSvg, svgReadable],
  )
  const isMarkdown = isMarkdownPath(path)
  const isCsv = isCsvPath(path)
  const isHtml = isHtmlPath(path)
  const htmlPreviewable = isHtml && ready && buffer !== undefined && !buffer.binary && !buffer.tooLarge
  const isPdf = isPdfPath(path)
  const officeKind = officeKindForPath(path)
  const mediaKind = mediaKindForPath(path)
  const readOnlyPreview = isPdf || officeKind !== null || mediaKind !== null
  const macroOffice = isMacroOfficePath(path)
  const textPreview =
    ((isMarkdown || isCsv) && viewMode === 'preview') ||
    (htmlPreviewable && viewMode === 'preview')
  const csvSource = viewMode === 'preview' ? text : csvPreviewText
  const markdownSource = useDeferredValue(markdownPreviewText)
  const markdownImageVersion = buffer?.etag ?? String(buffer?.size ?? '')

  const markdownLabels = useMemo<MarkdownLabels>(() => ({
    copyCode: t('Copy code'),
    copied: t('Copied'),
    contents: t('Contents'),
    imageUnavailable: t('Image unavailable'),
    httpsRequired: t('Images must use HTTPS'),
    diagramError: t('Diagram error'),
    footnotes: t('Footnotes'),
    note: t('Note'),
    tip: t('Tip'),
    important: t('Important'),
    warning: t('Warning'),
    caution: t('Caution'),
  }), [locale, t])

  const pdfLabels = useMemo<PdfLabels>(() => ({
    loading: t('Loading PDF…'),
    loadFailed: t('Could not load this PDF'),
    passwordProtected: t('This PDF is password-protected'),
    invalidPdf: t('This PDF is invalid or damaged'),
    rangeFailed: t('Could not read this PDF from the host'),
    changedOnDisk: t('This PDF changed on disk. Reload it.'),
    retry: t('Retry'),
    zoomIn: t('Zoom in'),
    zoomOut: t('Zoom out'),
    fitWidth: t('Fit width'),
    find: t('Find in PDF'),
    findPlaceholder: t('Find in PDF'),
    previousMatch: t('Previous match'),
    nextMatch: t('Next match'),
    noMatches: t('No matches'),
    matchCount: (current, total) => t('{current} of {total}', { current, total }),
    previousPage: t('Previous page'),
    nextPage: t('Next page'),
    pageOf: (page, total) => t('Page {page} of {total}', { page, total }),
    closeFind: t('Close find'),
  }), [locale, t])

  const fileActionLabels = useMemo<FileActionLabels>(() => ({
    download: t('Download'),
    openExternally: t('Open externally'),
    saveCopy: t('Save a copy'),
    macroWarningTitle: t('This document may contain macros'),
    macroWarningBody: t('Opening it in an external app can run macros. Continue only if you trust the file.'),
    cancel: t('Cancel'),
    continueAction: t('Continue'),
  }), [locale, t])

  const officeLabels = useMemo<OfficeLabels>(() => ({
    ...fileActionLabels,
    loading: t('Loading document…'),
    loadFailed: t('Could not load this document'),
    invalidFile: t('This file is invalid or damaged'),
    passwordProtected: t('This document is password-protected'),
    rangeFailed: t('Could not read this file from the host'),
    changedOnDisk: t('This file changed on disk. Reload it.'),
    tooComplex: t('This document is too complex to preview'),
    retry: t('Retry'),
    zoomIn: t('Zoom in'),
    zoomOut: t('Zoom out'),
    fitWidth: t('Fit width'),
    fitPage: t('Fit page'),
    find: t('Find'),
    findPlaceholder: t('Find in document'),
    closeFind: t('Close find'),
    previousMatch: t('Previous match'),
    nextMatch: t('Next match'),
    noMatches: t('No matches'),
    matchCount: (current, total) => t('{current} of {total}', { current, total }),
    previousSlide: t('Previous slide'),
    nextSlide: t('Next slide'),
    slideOf: (current, total) => t('Slide {current} of {total}', { current, total }),
    sheetOf: (current, total) => t('Sheet {current} of {total}', { current, total }),
    truncated: t('Preview truncated to the first rows and columns'),
    emptySheet: t('This sheet is empty'),
    mergedNote: t('Merged cells are shown unmerged in this preview'),
  }), [fileActionLabels, locale, t])

  const mediaLabels = useMemo<MediaLabels>(() => ({
    unsupported: t('This media format is not supported in the preview.'),
    loadFailed: t('Could not load this media file.'),
    retry: t('Retry'),
  }), [locale, t])

  const resolveMarkdownImage = useCallback(async (target: string): Promise<string | null> => {
    const kind = imageKindForPath(target)
    if (isRasterImageKind(kind)) {
      return imagePreviewPath(hostId, worktreeId, target, buffer?.etag ?? undefined)
    }
    if (kind === 'svg') {
      try {
        const file = await readFile(hostId, worktreeId, target)
        if (file.binary || file.tooLarge || file.data === undefined) return null
        return svgDataURL(file.data)
      } catch {
        return null
      }
    }
    return null
  }, [buffer?.etag, hostId, worktreeId])

  const openMarkdownFile = useCallback(
    (target: string, options?: { anchor?: string | null }) => {
      onOpenFile?.(target, options)
    },
    [onOpenFile],
  )

  const reloadPdf = useCallback(() => {
    setPdfReloadNonce((current) => current + 1)
    void fileBuffers.load(hostId, repoId, worktreeId, path, { force: true })
  }, [hostId, path, repoId, worktreeId])

  const fetchPdfRange = useCallback(
    (offset: number, length: number, signal: AbortSignal) =>
      readFileRange(hostId, worktreeId, path, offset, length, signal),
    [hostId, path, worktreeId],
  )

  const pdfReadRange = useMemo(() => createPdfRangeReader({
    size: buffer?.size ?? 0,
    etag: buffer?.etag ?? '',
    fetchRange: fetchPdfRange,
    onSourceChanged: reloadPdf,
  }), [buffer?.etag, buffer?.size, fetchPdfRange, reloadPdf])

  const reloadOffice = useCallback(() => {
    setOfficeReloadNonce((current) => current + 1)
    void fileBuffers.load(hostId, repoId, worktreeId, path, { force: true })
  }, [hostId, path, repoId, worktreeId])

  const officeReadBytes = useCallback(
    (signal: AbortSignal, onProgress: (read: number, total: number) => void) =>
      readWholeFile(hostId, worktreeId, path, {
        size: buffer?.size ?? 0,
        etag: buffer?.etag ?? '',
        signal,
        onProgress,
      }),
    [buffer?.etag, buffer?.size, hostId, path, worktreeId],
  )

  const downloadOfficeFile = useCallback(() => {
    if (macroOffice) {
      setOfficeDownloadPending(true)
      return
    }
    void saveFileCopy({ hostId, worktreeId, path })
  }, [hostId, macroOffice, path, worktreeId])

  useEffect(() => {
    if (officeKind === null) return
    let cancelled = false
    setOfficeLoadFailed(false)
    void loadOfficePreview()
      .then((module) => {
        if (!cancelled) setOfficePreviewComponent(() => module.OfficePreview)
      })
      .catch(() => {
        if (!cancelled) setOfficeLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [officeKind, officeLoadNonce])

  useEffect(() => {
    if (!isPdf) return
    let cancelled = false
    setPdfLoadFailed(false)
    void loadPdfPreview()
      .then((module) => {
        if (!cancelled) setPdfPreviewComponent(() => module.PdfPreview)
      })
      .catch(() => {
        if (!cancelled) setPdfLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [isPdf, pdfLoadNonce])

  // Keep the preview in sync while it is visible, but freeze it while the
  // source editor is active so typing does not reparse Markdown on each key.
  useEffect(() => {
    if (!isMarkdown) return
    if (viewMode === 'preview') setMarkdownPreviewText(text)
  }, [isMarkdown, text, viewMode])

  useEffect(() => {
    if (!isCsv) return
    if (viewMode === 'preview') setCsvPreviewText(text)
  }, [isCsv, text, viewMode])

  useEffect(() => {
    if (!isMarkdown) return
    let cancelled = false
    setMarkdownLoadFailed(false)
    void loadMarkdownPreview()
      .then((module) => {
        if (!cancelled) setMarkdownPreviewComponent(() => module.MarkdownPreview)
      })
      .catch(() => {
        if (!cancelled) setMarkdownLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [isMarkdown, markdownLoadNonce])

  useEffect(() => {
    const syncBlameSetting = (): void => setBlameEnabled(readBlameSetting())
    window.addEventListener('icode:files-settings-change', syncBlameSetting)
    return () => window.removeEventListener('icode:files-settings-change', syncBlameSetting)
  }, [])

  useEffect(() => {
    setCaret(null)
    setSaveError(null)
    setChanges([])
    setQuickIndex(null)
    setQuickNote(null)
    setConfirmDiscard(false)
    setBlame(null)
    setViewMode('preview')
    setSourceMounted(false)
    setPreviewNonce(0)
    setMarkdownPreviewText('')
    setCsvPreviewText('')
    setOutline([])
    setOutlineAnchor(null)
    setScrollHeading(null)
    setMarkdownLoadFailed(false)
    setPdfLoadFailed(false)
    setPdfReloadNonce(0)
    setOfficeLoadFailed(false)
    setOfficeReloadNonce(0)
    setMediaNonce(0)
    setHtmlReloadToken(0)
    void fileBuffers.load(hostId, repoId, worktreeId, path)
  }, [hostId, path, repoId, worktreeId])

  useEffect(() => {
    if ((!isMarkdown && !isCsv && !isHtml) || gotoLine === null) return
    setViewMode('source')
    setSourceMounted(true)
  }, [gotoLine, isCsv, isHtml, isMarkdown])

  useEffect(() => {
    if ((!isMarkdown && !isCsv && !isHtml) || conflicts.length === 0) return
    setViewMode('source')
    setSourceMounted(true)
  }, [conflicts.length, isCsv, isHtml, isMarkdown])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  // HEAD baseline for the local quick diff. Untracked files have none.
  useEffect(() => {
    if (!ready || !editable) return
    let cancelled = false
    void gitFileAtRevision(hostId, worktreeId, path)
      .then((result) => {
        if (cancelled) return
        const baseline =
          !result.binary && !result.tooLarge ? result.text ?? '' : null
        fileBuffers.update(key, { original: baseline })
      })
      .catch(() => {
        if (!cancelled) fileBuffers.update(key, { original: null })
      })
    return () => {
      cancelled = true
    }
  }, [editable, hostId, key, path, ready, worktreeId])

  // The local line diff is debounced so typing stays smooth; very large files
  // skip decorations rather than allocating an oversized LCS table.
  useEffect(() => {
    if (!editable || original === null || original.length + text.length > 8_000_000) {
      setChanges([])
      return
    }
    const timer = window.setTimeout(() => setChanges(lineDiff(original, text)), 180)
    return () => window.clearTimeout(timer)
  }, [editable, original, text])

  useEffect(() => {
    if (quickIndex === null) return
    if (changes.length === 0 || quickIndex >= changes.length) setQuickIndex(null)
  }, [changes.length, quickIndex])

  // Blame describes the saved working-tree text; edits hide it until saved.
  useEffect(() => {
    if (!blameEnabled || !ready || !editable || dirty || disk !== 'current') return
    let cancelled = false
    void gitBlame(hostId, worktreeId, path)
      .then((result) => {
        if (!cancelled) setBlame(result)
      })
      .catch(() => {
        if (!cancelled) setBlame(null)
      })
    return () => {
      cancelled = true
    }
  }, [blameEnabled, buffer?.etag, dirty, disk, editable, hostId, path, ready, worktreeId])

  const blameByLine = useMemo(() => {
    const map = new Map<number, GitBlameLine>()
    for (const line of blame?.lines ?? []) map.set(line.line, line)
    return map
  }, [blame])

  if (buffer === undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-canvas" aria-busy="true">
        <div className="h-10 shrink-0 border-b border-line" />
      </div>
    )
  }

  const quickChange = quickIndex === null ? undefined : changes[quickIndex]
  const counts = quickDiffCounts(changes)
  const blameEntry =
    blameEnabled && !dirty && disk === 'current' && caret !== null
      ? blameByLine.get(caret.line) ?? null
      : null
  const blameText =
    blameEntry === null
      ? null
      : blameEntry.committed
        ? `${blameEntry.author} · ${formatRelativeTime(blameEntry.authorTime, t)}${blameEntry.summary.length > 0 ? ` · ${blameEntry.summary}` : ''}`
        : t('Uncommitted change')
  const blameHover =
    blameEntry === null
      ? null
      : [
          blameEntry.committed ? `${blameEntry.oid.slice(0, 10)} · ${blameEntry.author}` : t('Not committed yet'),
          blameEntry.summary,
          blameEntry.committed ? new Date(blameEntry.authorTime * 1000).toLocaleString() : null,
        ]
          .filter((value): value is string => value !== null && value.length > 0)
          .join('\n\n')

  function persistBlame(enabled: boolean): void {
    try {
      window.localStorage.setItem(BLAME_SETTING_KEY, enabled ? 'on' : 'off')
    } catch {
      // Per-browser preference only; the toggle still works for this session.
    }
  }

  function toggleBlame(): void {
    setBlameEnabled((enabled) => {
      persistBlame(!enabled)
      return !enabled
    })
  }

  function selectQuickChange(index: number): void {
    if (changes.length === 0) return
    setQuickIndex(Math.max(0, Math.min(index, changes.length - 1)))
    setConfirmDiscard(false)
  }

  function closeQuickDiff(): void {
    setQuickIndex(null)
    setQuickNote(null)
    setConfirmDiscard(false)
  }

  async function openQuickDiff(index: number): Promise<void> {
    selectQuickChange(index)
    setQuickStatus({ kind: 'loading' })
    setQuickNote(null)
    try {
      const [staged, unstaged] = await Promise.all([
        gitDiff(hostId, worktreeId, path, 'staged'),
        gitDiff(hostId, worktreeId, path, 'unstaged'),
      ])
      if (staged.patch.trim() !== '') {
        setQuickStatus({
          kind: 'message',
          message: t('This file has staged changes. Finish those in Git first.'),
        })
      } else if (!unstaged.patch.includes('@@ ')) {
        setQuickStatus({
          kind: 'message',
          message: t('No unstaged changes were found for this file.'),
        })
      } else {
        setQuickStatus({ kind: 'ready', patch: unstaged.patch })
      }
    } catch (cause) {
      setQuickStatus({
        kind: 'message',
        message: cause instanceof ApiError ? cause.message : t('Could not read the Git diff.'),
      })
    }
  }

  async function applyQuick(mode: 'stage' | 'discard'): Promise<void> {
    if (quickChange === undefined || quickStatus.kind !== 'ready') return
    if (dirty) {
      setQuickNote(t('Save the file before staging or discarding.'))
      return
    }
    if (mode === 'discard' && !confirmDiscard) {
      setConfirmDiscard(true)
      return
    }
    const built = quickDiffPatch(
      quickStatus.patch,
      quickChange,
      mode === 'stage' ? 'forward' : 'reverse',
    )
    if (built.status === 'error') {
      setQuickNote(built.error)
      return
    }
    setQuickBusy(true)
    setQuickNote(null)
    try {
      await gitApplyPatch(hostId, worktreeId, path, built.patch, mode)
      onGitChanged?.()
      if (mode === 'stage') {
        setQuickStatus({ kind: 'message', message: t('Staged. Review it in Git.') })
        setConfirmDiscard(false)
      } else {
        const outcome = await fileBuffers.reload(key)
        closeQuickDiff()
        if (outcome.kind === 'error') setSaveError(outcome.message)
      }
    } catch (cause) {
      setQuickNote(
        cause instanceof ApiError
          ? cause.message
          : t('The Git operation failed.'),
      )
    } finally {
      setQuickBusy(false)
    }
  }

  async function save(): Promise<void> {
    const outcome = await fileBuffers.save(key)
    if (outcome.kind === 'error') setSaveError(outcome.message)
    else setSaveError(null)
  }

  async function resolveConflict(action: 'reload' | 'overwrite'): Promise<void> {
    setSaveError(null)
    if (action === 'reload') {
      const outcome = await fileBuffers.reload(key)
      if (outcome.kind === 'error') setSaveError(outcome.message)
      return
    }
    const missing = buffer?.conflict?.missing === true
    const outcome = missing
      ? await fileBuffers.recreate(key)
      : await fileBuffers.overwrite(key)
    if (outcome.kind === 'error') setSaveError(outcome.message)
  }

  function cancelConflict(): void {
    setSaveError(null)
    fileBuffers.update(key, { conflict: null })
  }

  async function copyPath(): Promise<void> {
    try {
      await navigator.clipboard.writeText(path)
      setCopied(true)
    } catch {
      setSaveError(t('Could not copy the path.'))
    }
  }

  function reloadImage(): void {
    setPreviewNonce((current) => current + 1)
    void fileBuffers.load(hostId, repoId, worktreeId, path, { force: true })
  }

  function reloadMedia(): void {
    setMediaNonce((current) => current + 1)
    void fileBuffers.load(hostId, repoId, worktreeId, path, { force: true })
  }

  function reloadHtml(): void {
    setHtmlReloadToken((current) => current + 1)
    void fileBuffers.load(hostId, repoId, worktreeId, path, { force: true })
  }

  const imageLabels = {
    fit: t('Fit'),
    actual: t('1:1'),
    zoomIn: t('Zoom in'),
    zoomOut: t('Zoom out'),
    retry: t('Retry'),
    loading: t('Loading image…'),
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line/70 px-3">
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" title={path}>
          {path}
        </span>
        {dirty ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded border border-warning/50 px-1 py-0.5 text-[9px] text-warning">
            <span aria-hidden="true" className="h-1 w-1 rounded-full bg-warning" />
            Unsaved
          </span>
        ) : null}
        {caret !== null && editable && (
          (!imageKind && !(isCsv && viewMode === 'preview') && !(isHtml && viewMode === 'preview')) ||
          ((isSvg || isMarkdown) && viewMode === 'source')
        ) ? (
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">
            {caret.line}:{caret.column}
          </span>
        ) : null}
        <span className="shrink-0 text-[10px] tabular-nums text-muted">
          {formatSize(buffer.size)}
        </span>
        {(isSvg && svgReadable) || ((isMarkdown || isCsv) && ready) || htmlPreviewable ? (
          <div className="flex shrink-0 items-center rounded border border-line p-0.5">
            <button
              type="button"
              aria-pressed={viewMode === 'preview'}
              disabled={(isMarkdown || isCsv || isHtml) && conflicts.length > 0}
              title={(isMarkdown || isCsv || isHtml) && conflicts.length > 0
                ? t('Resolve conflict markers before previewing')
                : undefined}
              onClick={() => setViewMode('preview')}
              className={`h-6 rounded-[3px] px-1.5 text-[10px] transition-colors disabled:opacity-40 ${viewMode === 'preview' ? 'bg-panel-raised text-ink' : 'text-muted hover:text-ink'}`}
            >
              {t('Preview')}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'source'}
              onClick={() => {
                setViewMode('source')
                setSourceMounted(true)
              }}
              className={`h-6 rounded-[3px] px-1.5 text-[10px] transition-colors ${viewMode === 'source' ? 'bg-panel-raised text-ink' : 'text-muted hover:text-ink'}`}
            >
              {t('Source')}
            </button>
          </div>
        ) : null}
        {isMarkdown && viewMode === 'preview' && outline.length > 0 ? (
          <button
            type="button"
            title={t('Contents')}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              setOutlineAnchor({
                x: rect.left,
                y: rect.bottom + 4,
                element: event.currentTarget,
              })
            }}
            className="shrink-0 rounded px-1 py-0.5 text-[10px] text-muted transition-colors hover:bg-panel-raised hover:text-ink"
          >
            {t('Contents')}
          </button>
        ) : null}
        {!imageKind && !textPreview && editable && original !== null && disk === 'current' ? (
          <button
            type="button"
            disabled={changes.length === 0}
            title={t('Review changes against HEAD')}
            onClick={() => {
              const index = caret === null ? 0 : quickChangeForLine(changes, caret.line) ?? 0
              void openQuickDiff(index)
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 font-mono text-[10px] tabular-nums transition-colors hover:bg-panel-raised disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <span className="text-success">+{counts.additions}</span>
            <span className="text-danger">−{counts.deletions}</span>
          </button>
        ) : null}
        {!imageKind && !readOnlyPreview && !textPreview ? (
        <button
          type="button"
          aria-pressed={blameEnabled}
          disabled={!editable || dirty || disk !== 'current'}
          title={
            dirty
              ? t('Save your changes to show blame')
              : disk !== 'current'
                ? t('Blame is unavailable while the file differs on disk')
                : t('Toggle inline blame on the caret line')
          }
          onClick={toggleBlame}
          className={`shrink-0 rounded px-1 py-0.5 text-[10px] transition-colors ${
            blameEnabled ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
          } disabled:opacity-40 disabled:hover:bg-transparent`}
        >
          {t('Blame')}
        </button>
        ) : null}
        {onShowHistory !== undefined && !imageKind && !readOnlyPreview ? (
          <button
            type="button"
            title={t('Show history')}
            onClick={() => onShowHistory(path)}
            className="shrink-0 rounded px-1 py-0.5 text-[10px] text-muted transition-colors hover:bg-panel-raised hover:text-ink"
          >
            {t('History')}
          </button>
        ) : null}
        {!raster && !readOnlyPreview ? (
        <Button
          size="sm"
          aria-label={t('Save file')}
          loading={buffer.saving}
          disabled={!dirty || !editable || buffer.disk === 'deleted'}
          onClick={() => void save()}
        >
          {t('Save')}
        </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          icon={<RefreshIcon />}
          aria-label={t('Reload file')}
          disabled={dirty || buffer.saving || (!editable && !raster && !readOnlyPreview)}
          title={dirty ? t('Save or discard your changes first') : t('Reload from disk')}
          onClick={() => isPdf ? reloadPdf() : officeKind !== null ? reloadOffice() : mediaKind !== null ? reloadMedia() : isHtml ? reloadHtml() : raster ? reloadImage() : void fileBuffers.load(hostId, repoId, worktreeId, path, { force: true })}
        />
        <Button variant="ghost" size="sm" onClick={() => void copyPath()}>
          <span aria-live="polite">{copied ? t('Copied') : t('Copy path')}</span>
        </Button>
      </div>

      {buffer.disk === 'changed' && !raster && !readOnlyPreview ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-3 py-1.5 text-[10px] text-warning">
          <span className="min-w-0 flex-1">{t('This file changed on disk.')}</span>
          <button
            type="button"
            className="rounded border border-warning/40 px-1.5 py-0.5 hover:bg-warning/10"
            onClick={() => void fileBuffers.reload(key)}
          >
            {t('Reload')}
          </button>
          <button
            type="button"
            className="rounded border border-line px-1.5 py-0.5 text-muted hover:bg-panel-raised hover:text-ink"
            onClick={() => void fileBuffers.keepMine(key)}
          >
            {t('Keep mine')}
          </button>
        </div>
      ) : null}
      {buffer.disk === 'deleted' ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-danger/40 bg-danger/10 px-3 py-1.5 text-[10px] text-danger">
          <span className="min-w-0 flex-1">{t('This file was deleted on disk.')}</span>
          {!raster && !readOnlyPreview ? (
            <button
              type="button"
              className="rounded border border-danger/40 px-1.5 py-0.5 hover:bg-danger/10"
              onClick={() => void fileBuffers.recreate(key)}
            >
              {t('Recreate')}
            </button>
          ) : null}
          {onClose !== undefined ? (
            <button
              type="button"
              className="rounded border border-line px-1.5 py-0.5 text-muted hover:bg-panel-raised hover:text-ink"
              onClick={onClose}
            >
              {t('Close')}
            </button>
          ) : null}
        </div>
      ) : null}

      {saveError !== null ? (
        <div className="shrink-0 px-3 py-2">
          <Alert type="error" showIcon message={saveError} closable onClose={() => setSaveError(null)} />
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {buffer.load === 'loading' ? (
          <div className="space-y-2 p-4" aria-label={t('Loading…')} aria-busy="true">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
              <div
                key={row}
                className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
                style={{ width: `${54 + (row % 4) * 10}%` }}
              />
            ))}
          </div>
        ) : buffer.load === 'failed' ? (
          <div className="p-4">
            <Alert
              type="error"
              showIcon
              message={buffer.failure ?? t('Unable to read this file.')}
              action={(
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void fileBuffers.load(hostId, repoId, worktreeId, path, { force: true })}
                >
                  {t('Retry')}
                </Button>
              )}
            />
          </div>
        ) : imageKind !== null ? (
          <div className="file-content-enter absolute inset-0 flex min-h-0 flex-col">
            {isSvg ? (
              <>
                <div className={viewMode === 'preview' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                  <ImagePreview
                    src={svgReadable ? svgPreview : null}
                    name={path}
                    size={buffer.size}
                    maxBytes={MAX_IMAGE_PREVIEW_BYTES}
                    fallbackTitle={svgReadable ? undefined : buffer.tooLarge ? t('File is too large to preview') : t('Preview unavailable')}
                    fallbackDetail={svgReadable ? undefined : buffer.tooLarge ? `${formatSize(buffer.size)} · ${t('SVG source is too large to preview')}` : formatSize(buffer.size)}
                    labels={imageLabels}
                  />
                </div>
                {sourceMounted ? (
                  <div className={viewMode === 'source' ? 'min-h-0 flex-1' : 'hidden'}>
                    <CodeViewer
                      path={path}
                      value={buffer.text}
                      editable={editable}
                      onChange={(next) => fileBuffers.updateText(key, next)}
                      onSave={() => void save()}
                      onCaret={(line, column) => setCaret({ line, column })}
                      gotoLine={gotoLine}
                      quickChanges={preferences.quickDiffDecorations ? changes : []}
                      onQuickChange={(index) => void openQuickDiff(index)}
                      blameLine={blameEntry?.line ?? null}
                      blameText={blameText}
                      blameHover={blameHover}
                      visible={viewMode === 'source'}
                    />
                  </div>
                ) : null}
              </>
            ) : (
              <ImagePreview
                src={buffer.disk === 'deleted' ? null : imagePreviewPath(
                  hostId,
                  worktreeId,
                  path,
                  `${buffer.etag ?? buffer.size}:${previewNonce}`,
                )}
                name={path}
                size={buffer.size}
                maxBytes={MAX_IMAGE_PREVIEW_BYTES}
                onRetry={buffer.disk === 'deleted' ? undefined : reloadImage}
                fallbackTitle={buffer.disk === 'deleted'
                  ? t('This file was deleted on disk.')
                  : buffer.tooLarge ? t('Image is too large to preview') : undefined}
                fallbackDetail={buffer.disk === 'deleted'
                  ? path
                  : buffer.tooLarge
                    ? `${formatSize(buffer.size)} · ${t('Preview limit: {size}', { size: formatSize(MAX_IMAGE_PREVIEW_BYTES) })}`
                    : undefined}
                errorTitle={t('Could not load this image')}
                errorDetail={path}
                labels={imageLabels}
              />
            )}
          </div>
        ) : isPdf ? (
          <div className="file-content-enter absolute inset-0 flex min-h-0 flex-col">
            {buffer.disk === 'deleted' ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
                  <FileIcon className="h-5 w-5" />
                </span>
                <p className="text-[12px] font-medium text-ink">{t('This file was deleted on disk.')}</p>
                <p className="max-w-full break-all text-[11px] text-muted">{path}</p>
              </div>
            ) : pdfLoadFailed ? (
              <div className="p-4">
                <Alert
                  type="error"
                  showIcon
                  message={t('PDF preview is unavailable.')}
                  action={(
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setPdfLoadNonce((current) => current + 1)}
                    >
                      {t('Retry')}
                    </Button>
                  )}
                />
              </div>
            ) : PdfPreviewComponent !== null ? (
              <PdfPreviewComponent
                key={`${buffer.etag ?? ''}:${buffer.size}:${pdfReloadNonce}`}
                size={buffer.size}
                etag={buffer.etag ?? ''}
                readRange={pdfReadRange}
                labels={pdfLabels}
                fileName={path}
                scaleKey={`icode.pdf.scale\u0000${hostId}\u0000${worktreeId}\u0000${path}`}
                scrollKey={`${hostId}\u0000${worktreeId}\u0000${path}`}
              />
            ) : (
              <div className="space-y-2 p-4" aria-busy="true">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
                  <div
                    key={row}
                    className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
                    style={{ width: `${54 + (row % 4) * 10}%` }}
                  />
                ))}
              </div>
            )}
          </div>
        ) : officeKind !== null ? (
          <div className="file-content-enter absolute inset-0 flex min-h-0 flex-col">
            {buffer.disk === 'deleted' ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
                  <FileIcon className="h-5 w-5" />
                </span>
                <p className="text-[12px] font-medium text-ink">{t('This file was deleted on disk.')}</p>
                <p className="max-w-full break-all text-[11px] text-muted">{path}</p>
              </div>
            ) : buffer.tooLarge ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
                  <FileIcon className="h-5 w-5" />
                </span>
                <p className="text-[12px] font-medium text-ink">{t('File is too large to preview')}</p>
                <p className="text-[11px] text-muted">
                  {formatSize(buffer.size)} · {t('Preview limit: {size}', { size: formatSize(OFFICE_PREVIEW_MAX_BYTES) })}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <FileActions
                    hostId={hostId}
                    worktreeId={worktreeId}
                    path={path}
                    labels={fileActionLabels}
                  />
                </div>
              </div>
            ) : officeLoadFailed ? (
              <div className="p-4">
                <Alert
                  type="error"
                  showIcon
                  message={t('Document preview is unavailable.')}
                  action={(
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setOfficeLoadNonce((current) => current + 1)}
                    >
                      {t('Retry')}
                    </Button>
                  )}
                />
              </div>
            ) : OfficePreviewComponent !== null ? (
              <OfficePreviewComponent
                key={`${buffer.etag ?? ''}:${buffer.size}:${officeReloadNonce}`}
                kind={officeKind}
                size={buffer.size}
                etag={buffer.etag ?? ''}
                fileName={path}
                labels={officeLabels}
                readBytes={officeReadBytes}
                onSourceChanged={reloadOffice}
                onDownload={downloadOfficeFile}
              />
            ) : (
              <div className="space-y-2 p-4" aria-busy="true">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
                  <div
                    key={row}
                    className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
                    style={{ width: `${54 + (row % 4) * 10}%` }}
                  />
                ))}
              </div>
            )}
          </div>
        ) : mediaKind !== null ? (
          <div className="file-content-enter absolute inset-0 flex min-h-0 flex-col">
            {buffer.disk === 'deleted' ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
                  <FileIcon className="h-5 w-5" />
                </span>
                <p className="text-[12px] font-medium text-ink">{t('This file was deleted on disk.')}</p>
                <p className="max-w-full break-all text-[11px] text-muted">{path}</p>
              </div>
            ) : (
              <MediaPreview
                key={`${buffer.etag ?? ''}:${buffer.size}:${mediaNonce}`}
                kind={mediaKind}
                src={mediaPreviewPath(
                  hostId,
                  worktreeId,
                  path,
                  `${buffer.etag ?? buffer.size}:${mediaNonce}`,
                )}
                fileName={path}
                stateKey={`${hostId}\u0000${worktreeId}\u0000${path}`}
                labels={mediaLabels}
                actions={(
                  <FileActions
                    hostId={hostId}
                    worktreeId={worktreeId}
                    path={path}
                    labels={fileActionLabels}
                  />
                )}
                onRetry={reloadMedia}
              />
            )}
          </div>
        ) : buffer.binary ? (
          <div className="file-content-enter flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
              <FileIcon className="h-5 w-5" />
            </span>
            <p className="text-[12px] font-medium text-ink">{t('Binary file')}</p>
            <p className="text-[11px] text-muted">{formatSize(buffer.size)} · {t('preview unavailable')}</p>
            <div className="mt-2 flex items-center gap-2">
              <FileActions
                hostId={hostId}
                worktreeId={worktreeId}
                path={path}
                labels={fileActionLabels}
              />
            </div>
          </div>
        ) : buffer.tooLarge ? (
          <div className="file-content-enter flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
              <FileIcon className="h-5 w-5" />
            </span>
            <p className="text-[12px] font-medium text-ink">{t('File is too large to preview')}</p>
            <p className="text-[11px] text-muted">{formatSize(buffer.size)} · {t('open it in a terminal instead')}</p>
            <div className="mt-2 flex items-center gap-2">
              <FileActions
                hostId={hostId}
                worktreeId={worktreeId}
                path={path}
                labels={fileActionLabels}
              />
            </div>
          </div>
        ) : isHtml ? (
          <div className="file-content-enter absolute inset-0 flex min-h-0 flex-col">
            <div className={viewMode === 'preview' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
              {buffer.disk === 'deleted' ? (
                <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
                  <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
                    <FileIcon className="h-5 w-5" />
                  </span>
                  <p className="text-[12px] font-medium text-ink">{t('This file was deleted on disk.')}</p>
                  <p className="max-w-full break-all text-[11px] text-muted">{path}</p>
                </div>
              ) : (
                <HtmlPreview
                  hostId={hostId}
                  worktreeId={worktreeId}
                  path={path}
                  active={viewMode === 'preview'}
                  version={`${buffer.etag ?? ''}:${buffer.size}:${buffer.savedText.length}`}
                  dirty={dirty}
                  saving={buffer.saving}
                  onSave={() => void save()}
                  reloadToken={htmlReloadToken}
                  chatTargets={chatTargets}
                  onActivateChatTab={onActivateChatTab}
                />
              )}
            </div>
            {sourceMounted ? (
              <div className={viewMode === 'source' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                {editable ? (
                  <ConflictMergeBar
                    blocks={conflicts}
                    onResolve={(block, choice) => {
                      fileBuffers.updateText(key, resolveConflictBlock(buffer.text, block, choice))
                    }}
                  />
                ) : null}
                <div className="min-h-0 flex-1">
                  <CodeViewer
                    path={path}
                    value={buffer.text}
                    editable={editable}
                    onChange={(next) => fileBuffers.updateText(key, next)}
                    onSave={() => void save()}
                    onCaret={(line, column) => setCaret({ line, column })}
                    gotoLine={gotoLine}
                    quickChanges={preferences.quickDiffDecorations ? changes : []}
                    onQuickChange={(index) => void openQuickDiff(index)}
                    blameLine={blameEntry?.line ?? null}
                    blameText={blameText}
                    blameHover={blameHover}
                    visible={viewMode === 'source'}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : isCsv ? (
          <div className="file-content-enter absolute inset-0 flex min-h-0 flex-col">
            <div className={viewMode === 'preview' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
              <CsvPreview
                source={csvSource}
                path={path}
                editable={editable}
                onChange={(next) => fileBuffers.updateText(key, next)}
              />
            </div>
            {sourceMounted ? (
              <div className={viewMode === 'source' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                {editable ? (
                  <ConflictMergeBar
                    blocks={conflicts}
                    onResolve={(block, choice) => {
                      fileBuffers.updateText(key, resolveConflictBlock(buffer.text, block, choice))
                    }}
                  />
                ) : null}
                <div className="min-h-0 flex-1">
                  <CodeViewer
                    path={path}
                    value={buffer.text}
                    editable={editable}
                    onChange={(next) => fileBuffers.updateText(key, next)}
                    onSave={() => void save()}
                    onCaret={(line, column) => setCaret({ line, column })}
                    gotoLine={gotoLine}
                    quickChanges={preferences.quickDiffDecorations ? changes : []}
                    onQuickChange={(index) => void openQuickDiff(index)}
                    blameLine={blameEntry?.line ?? null}
                    blameText={blameText}
                    blameHover={blameHover}
                    visible={viewMode === 'source'}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : isMarkdown ? (
          <div className="file-content-enter absolute inset-0 flex min-h-0 flex-col">
            <div className={viewMode === 'preview' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
              {markdownLoadFailed ? (
                <div className="p-4">
                  <Alert
                    type="error"
                    showIcon
                    message={t('Markdown preview is unavailable.')}
                    action={(
                      <span className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setMarkdownLoadNonce((current) => current + 1)}
                        >
                          {t('Retry')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setViewMode('source')
                            setSourceMounted(true)
                          }}
                        >
                          {t('Source')}
                        </Button>
                      </span>
                    )}
                  />
                </div>
              ) : MarkdownPreviewComponent !== null ? (
                <MarkdownPreviewComponent
                  source={markdownSource}
                  path={path}
                  labels={markdownLabels}
                  resolveImage={resolveMarkdownImage}
                  onOpenFile={openMarkdownFile}
                  onOutlineChange={setOutline}
                  scrollToHeading={scrollHeading}
                  imageVersion={markdownImageVersion}
                />
              ) : (
                <div className="space-y-2 p-4" aria-busy="true">
                  {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
                    <div
                      key={row}
                      className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
                      style={{ width: `${54 + (row % 4) * 10}%` }}
                    />
                  ))}
                </div>
              )}
            </div>
            {sourceMounted ? (
              <div className={viewMode === 'source' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                {editable ? (
                  <ConflictMergeBar
                    blocks={conflicts}
                    onResolve={(block, choice) => {
                      fileBuffers.updateText(key, resolveConflictBlock(buffer.text, block, choice))
                    }}
                  />
                ) : null}
                <div className="min-h-0 flex-1">
                  <CodeViewer
                    path={path}
                    value={buffer.text}
                    editable={editable}
                    onChange={(next) => fileBuffers.updateText(key, next)}
                    onSave={() => void save()}
                    onCaret={(line, column) => setCaret({ line, column })}
                    gotoLine={gotoLine}
                    quickChanges={preferences.quickDiffDecorations ? changes : []}
                    onQuickChange={(index) => void openQuickDiff(index)}
                    blameLine={blameEntry?.line ?? null}
                    blameText={blameText}
                    blameHover={blameHover}
                    visible={viewMode === 'source'}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <>
            {editable ? (
              <ConflictMergeBar
                blocks={conflicts}
                onResolve={(block, choice) => {
                  fileBuffers.updateText(key, resolveConflictBlock(buffer.text, block, choice))
                }}
              />
            ) : null}
            <CodeViewer
              path={path}
              value={buffer.text}
              editable={editable}
              onChange={(text) => fileBuffers.updateText(key, text)}
              onSave={() => void save()}
              onCaret={(line, column) => setCaret({ line, column })}
              gotoLine={gotoLine}
              quickChanges={preferences.quickDiffDecorations ? changes : []}
              onQuickChange={(index) => void openQuickDiff(index)}
              blameLine={blameEntry?.line ?? null}
              blameText={blameText}
              blameHover={blameHover}
            />
          </>
        )}

        {quickIndex !== null && quickChange !== undefined ? (
          <div
            role="dialog"
            aria-label={t('Quick diff')}
            className="absolute bottom-3 right-3 z-20 flex w-[min(26rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-lg border border-line bg-panel/95 shadow-card backdrop-blur-md"
          >
            <div className="flex items-center gap-2 border-b border-line px-3 py-2">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted">
                {t('Change {current} of {total}', { current: quickIndex + 1, total: changes.length })}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums">
                {quickChange.oldCount > 0 ? (
                  <span className="text-danger">−{quickChange.oldCount}</span>
                ) : null}
                {quickChange.newCount > 0 ? (
                  <span className="text-success">+{quickChange.newCount}</span>
                ) : null}
              </span>
              <button
                type="button"
                aria-label={t('Close quick diff')}
                className="rounded p-0.5 text-muted transition-colors hover:bg-panel-raised hover:text-ink"
                onClick={closeQuickDiff}
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            </div>
            <div className="max-h-44 overflow-auto px-3 py-2 font-mono text-[11px] leading-[17px]">
              {quickStatus.kind === 'loading' ? (
                <p className="font-sans text-[11px] text-muted">{t('Reading the Git diff…')}</p>
              ) : quickStatus.kind === 'message' ? (
                <p className="font-sans text-[11px] leading-relaxed text-muted">
                  {quickStatus.message}
                </p>
              ) : (
                <>
                  {previewLines(original ?? '', quickChange.oldStart, quickChange.oldCount).map(
                    (line, index) => (
                      <div
                        key={`old-${String(index)}`}
                        className="whitespace-pre rounded-sm bg-danger/10 px-1 text-danger"
                      >
                        − {line}
                      </div>
                    ),
                  )}
                  {previewLines(text, quickChange.newStart, quickChange.newCount).map(
                    (line, index) => (
                      <div
                        key={`new-${String(index)}`}
                        className="whitespace-pre rounded-sm bg-success/10 px-1 text-success"
                      >
                        + {line}
                      </div>
                    ),
                  )}
                </>
              )}
              {quickNote !== null ? (
                <p className="mt-2 font-sans text-[10px] leading-relaxed text-warning">{quickNote}</p>
              ) : null}
              {dirty && quickStatus.kind === 'ready' ? (
                <p className="mt-2 font-sans text-[10px] leading-relaxed text-muted">
                  {t('Save the file before staging or discarding.')}
                </p>
              ) : null}
            </div>
            {quickStatus.kind === 'ready' ? (
              <div className="flex items-center gap-1 border-t border-line px-2 py-1.5">
                <button
                  type="button"
                  disabled={quickIndex === 0}
                  className="rounded px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:bg-panel-raised hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
                  onClick={() => selectQuickChange(quickIndex - 1)}
                >
                  {t('Previous')}
                </button>
                <button
                  type="button"
                  disabled={quickIndex >= changes.length - 1}
                  className="rounded px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:bg-panel-raised hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
                  onClick={() => selectQuickChange(quickIndex + 1)}
                >
                  {t('Next')}
                </button>
                <span className="min-w-0 flex-1" />
                <button
                  type="button"
                  disabled={quickBusy || dirty}
                  className={`rounded px-1.5 py-0.5 text-[10px] transition-colors disabled:opacity-40 ${
                    confirmDiscard
                      ? 'bg-danger/15 text-danger'
                      : 'text-muted hover:bg-panel-raised hover:text-ink'
                  }`}
                  onClick={() => void applyQuick('discard')}
                >
                  {confirmDiscard ? t('Confirm discard') : t('Discard')}
                </button>
                <Button
                  size="sm"
                  loading={quickBusy}
                  disabled={dirty}
                  onClick={() => void applyQuick('stage')}
                >
                  {t('Stage')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <Dialog
        open={buffer.conflict !== null}
        title={t('File changed on disk')}
        description={buffer.conflict?.missing === true
          ? t('This file no longer exists on disk. Recreate it with your changes, or discard them.')
          : t('Another process changed this file after you opened it. Overwrite it with your version, or reload the disk version.')}
        onClose={cancelConflict}
        footer={(
          <>
            <Button variant="ghost" onClick={cancelConflict}>{t('Cancel')}</Button>
            <Button onClick={() => void resolveConflict('reload')} loading={buffer.saving}>
              {t('Reload')}
            </Button>
            <Button
              variant="primary"
              tone={buffer.conflict?.missing !== true ? 'danger' : 'neutral'}
              onClick={() => void resolveConflict('overwrite')}
              loading={buffer.saving}
            >
              {buffer.conflict?.missing === true ? t('Recreate') : t('Overwrite')}
            </Button>
          </>
        )}
      >
        {saveError !== null ? (
          <Alert type="error" showIcon message={saveError} />
        ) : (
          <p className="text-[11.5px] leading-relaxed text-muted">{path}</p>
        )}
      </Dialog>

      <Dialog
        open={officeDownloadPending}
        title={officeLabels.macroWarningTitle}
        description={path}
        onClose={() => setOfficeDownloadPending(false)}
        closeLabel={officeLabels.cancel}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setOfficeDownloadPending(false)}>
              {officeLabels.cancel}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setOfficeDownloadPending(false)
                void saveFileCopy({ hostId, worktreeId, path })
              }}
            >
              {officeLabels.continueAction}
            </Button>
          </>
        )}
      >
        <p className="text-[11.5px] leading-relaxed text-muted">{officeLabels.macroWarningBody}</p>
      </Dialog>

      <Menu
        open={outlineAnchor !== null}
        anchor={outlineAnchor}
        items={outline.map((heading) => ({
          key: heading.id,
          label: heading.text,
          onSelect: () => {
            setScrollHeading((current) => ({
              id: heading.id,
              nonce: (current?.nonce ?? 0) + 1,
            }))
          },
        }))}
        onClose={() => setOutlineAnchor(null)}
        ariaLabel={t('Contents')}
      />
    </div>
  )
}
