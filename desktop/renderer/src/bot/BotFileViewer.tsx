import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
} from 'react'

import { botFileMediaPath, botImagePreviewPath, readBotFile } from '@shared/client/api/bot-files'
import {
  MAX_IMAGE_PREVIEW_BYTES,
  imageKindForPath,
  isRasterImageKind,
  svgDataURL,
} from '@shared/client/image-kinds'
import { mediaKindForPath } from '@shared/client/media-kinds'
import type { FileContent, WorkspaceFileSource } from '@shared/client/types/files'
import { MediaPreview } from '@shared/media/MediaPreview'
import type { MediaLabels } from '@shared/media/types'
import { loadMarkdownPreview } from '@shared/markdown/lazy'
import { isMarkdownPath } from '@shared/markdown/markdown-kinds'
import type { MarkdownLabels, MarkdownPreviewProps } from '@shared/markdown/types'
import { Button, ImagePreview } from '@shared/ui'
import { CodeViewer } from '@shared/workbench/files/CodeViewer'
import { absolutePathOf } from '@shared/workbench/files/file-paths'
import { RefreshIcon } from '@shared/workbench/icons'
import { Copy, ExternalLink } from '@shared/ui/icons'
import { useT } from '../i18n'
import { describeBotError } from './form'

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; content: FileContent }

export interface BotFileViewerProps {
  hostId: string
  botId: string
  /** Workspace-relative path of the open file. */
  path: string
  /** Absolute Bot workspace root on its host, for copy/reveal actions. */
  workspacePath: string
  localHostId?: string | null
  /** Open another file in the Bot workspace (relative Markdown links). */
  onOpenFile: (path: string) => void
  onRevealPath?: (absolutePath: string) => void
  /** Override the file API (group room or remote member workspace). */
  source?: WorkspaceFileSource
  /** Leading crumb label, e.g. the group room folder name. */
  rootLabel?: string
}

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return ''
  if (size < 1024) return `${size} B`
  const kb = size / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
  return `${(mb / 1024).toFixed(1)} GB`
}

function PathCrumbs({ path, rootLabel }: { path: string; rootLabel?: string }) {
  const segments = path.split('/').filter((segment) => segment !== '')
  return (
    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" title={rootLabel === undefined ? path : `${rootLabel} / ${path}`}>
      {rootLabel !== undefined && rootLabel !== '' ? (
        <>
          <span>{rootLabel}</span>
          {segments.length > 0 ? <span className="text-faint"> / </span> : null}
        </>
      ) : null}
      {segments.map((segment, index) => (
        <Fragment key={`${index}:${segment}`}>
          {index > 0 ? <span className="text-faint"> / </span> : null}
          {index === segments.length - 1
            ? <strong className="font-medium text-ink">{segment}</strong>
            : <span>{segment}</span>}
        </Fragment>
      ))}
    </span>
  )
}

/**
 * Read-only viewer for a file in a Bot's workspace: rendered Markdown (with
 * source toggle), code/text through CodeViewer, and raster/SVG images through
 * ImagePreview. Reads stay confined to the Bot workspace on the host.
 */
export function BotFileViewer({
  hostId,
  botId,
  path,
  workspacePath,
  localHostId = null,
  onOpenFile,
  onRevealPath,
  source,
  rootLabel,
}: BotFileViewerProps) {
  const t = useT()
  const fileSource = useMemo<WorkspaceFileSource>(() => source ?? {
    key: `${hostId}:${botId}`,
    list: () => Promise.reject(new Error('file listing is handled by the files panel')),
    read: (path, signal) => readBotFile(hostId, botId, path, signal),
    previewPath: (path, version) => botImagePreviewPath(hostId, botId, path, version),
    mediaPath: (path, version) => botFileMediaPath(hostId, botId, path, version),
  }, [source, hostId, botId])
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [reloadNonce, setReloadNonce] = useState(0)
  const [copied, setCopied] = useState(false)
  const [markdownPreview, setMarkdownPreview] = useState<ComponentType<MarkdownPreviewProps> | null>(null)
  const [markdownLoadFailed, setMarkdownLoadFailed] = useState(false)
  const [markdownView, setMarkdownView] = useState<'preview' | 'source'>('preview')

  const isMarkdown = isMarkdownPath(path)
  const imageKind = imageKindForPath(path)
  const raster = isRasterImageKind(imageKind)
  const isSvg = imageKind === 'svg'
  const mediaKind = mediaKindForPath(path)

  useEffect(() => {
    setMarkdownView('preview')
  }, [path])

  useEffect(() => {
    if (mediaKind !== null) return
    const controller = new AbortController()
    setState({ kind: 'loading' })
    fileSource.read(path, controller.signal).then(
      (content) => {
        if (controller.signal.aborted) return
        setState({ kind: 'ready', content })
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return
        setState({
          kind: 'error',
          message: describeBotError(cause, t('This file could not be opened.'), t),
        })
      },
    )
    return () => controller.abort()
  }, [fileSource, mediaKind, path, reloadNonce, t])

  useEffect(() => {
    if (!isMarkdown) return
    let cancelled = false
    setMarkdownPreview(null)
    setMarkdownLoadFailed(false)
    void loadMarkdownPreview().then(
      (module) => {
        if (!cancelled) setMarkdownPreview(() => module.MarkdownPreview)
      },
      () => {
        if (!cancelled) setMarkdownLoadFailed(true)
      },
    )
    return () => { cancelled = true }
  }, [isMarkdown])

  const content = state.kind === 'ready' ? state.content : null
  const etag = content?.etag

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
  }), [t])

  const resolveImage = useCallback(async (target: string): Promise<string | null> => {
    const kind = imageKindForPath(target)
    if (isRasterImageKind(kind)) {
      return fileSource.previewPath(target, etag)
    }
    if (kind === 'svg') {
      try {
        const file = await fileSource.read(target)
        if (file.binary || file.tooLarge || file.data === undefined) return null
        return svgDataURL(file.data)
      } catch {
        return null
      }
    }
    return null
  }, [etag, fileSource])

  const mediaLabels = useMemo<MediaLabels>(() => ({
    unsupported: t('This media format is not supported in the preview.'),
    loadFailed: t('Could not load this media file.'),
    retry: t('Retry'),
  }), [t])

  const imageLabels = useMemo(() => ({
    fit: t('Fit'),
    actual: t('1:1'),
    zoomIn: t('Zoom in'),
    zoomOut: t('Zoom out'),
    retry: t('Retry'),
    loading: t('Loading image…'),
  }), [t])

  async function copyPath(): Promise<void> {
    try {
      if (navigator.clipboard === undefined) return
      await navigator.clipboard.writeText(path)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard permission can be denied; leave the button as-is.
    }
  }

  const canReveal = onRevealPath !== undefined && localHostId !== null && localHostId === hostId
  const MarkdownPreviewComponent = markdownPreview

  function renderBody(ready: FileContent) {
    if (ready.tooLarge) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 p-8 text-center">
          <strong className="text-[12px] font-medium text-ink">{t('This file is too large to preview.')}</strong>
          <p className="text-[11px] text-muted">{formatBytes(ready.size)}</p>
        </div>
      )
    }
    if (raster) {
      return (
        <div className="relative min-h-0 flex-1">
          <ImagePreview
            src={fileSource.previewPath(path, `${etag ?? ready.size}:${reloadNonce}`)}
            name={path}
            size={ready.size}
            maxBytes={MAX_IMAGE_PREVIEW_BYTES}
            onRetry={() => setReloadNonce((value) => value + 1)}
            errorTitle={t('Could not load this image')}
            errorDetail={path}
            labels={imageLabels}
          />
        </div>
      )
    }
    if (isSvg) {
      if (ready.binary || ready.data === undefined) {
        return (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 p-8 text-center">
            <strong className="text-[12px] font-medium text-ink">{t('This file can’t be previewed.')}</strong>
            <p className="text-[11px] text-muted">{formatBytes(ready.size)}</p>
          </div>
        )
      }
      return (
        <div className="relative min-h-0 flex-1">
          <ImagePreview
            src={svgDataURL(ready.data)}
            name={path}
            size={ready.size}
            maxBytes={MAX_IMAGE_PREVIEW_BYTES}
            onRetry={() => setReloadNonce((value) => value + 1)}
            errorTitle={t('Could not load this image')}
            errorDetail={path}
            labels={imageLabels}
          />
        </div>
      )
    }
    if (ready.binary || ready.data === undefined) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 p-8 text-center">
          <strong className="text-[12px] font-medium text-ink">{t('This file can’t be previewed.')}</strong>
          <p className="text-[11px] text-muted">{formatBytes(ready.size)}</p>
        </div>
      )
    }
    if (isMarkdown && markdownView === 'preview' && MarkdownPreviewComponent !== null) {
      return (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <MarkdownPreviewComponent
            source={ready.data}
            path={path}
            labels={markdownLabels}
            resolveImage={resolveImage}
            onOpenFile={(target) => onOpenFile(target)}
            imageVersion={etag ?? String(ready.size)}
          />
        </div>
      )
    }
    if (isMarkdown && markdownView === 'preview' && !markdownLoadFailed) {
      return (
        <div className="space-y-2 p-5" aria-busy="true">
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <div
              key={row}
              className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
              style={{ width: `${54 + (row % 4) * 10}%` }}
            />
          ))}
        </div>
      )
    }
    return (
      <div className="relative min-h-0 flex-1">
        <CodeViewer path={path} value={ready.data} editable={false} visible />
      </div>
    )
  }

  const showMarkdownToggle = isMarkdown && content !== null && !content.tooLarge && !content.binary
  const mediaSrc = mediaKind !== null ? fileSource.mediaPath?.(path, String(reloadNonce)) : undefined

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
        <PathCrumbs path={path} rootLabel={rootLabel} />
        {showMarkdownToggle ? (
          <button
            type="button"
            className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            aria-pressed={markdownView === 'source'}
            onClick={() => setMarkdownView((mode) => (mode === 'preview' ? 'source' : 'preview'))}
          >
            {markdownView === 'preview' ? t('Source') : t('Preview')}
          </button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('Reload file')}
          title={t('Reload from disk')}
          disabled={mediaKind === null && state.kind === 'loading'}
          onClick={() => setReloadNonce((value) => value + 1)}
        >
          <RefreshIcon className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('Copy path')}
          title={copied ? t('Copied') : t('Copy path')}
          onClick={() => void copyPath()}
        >
          {copied ? <span className="text-[10px]">{t('Copied')}</span> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
        </Button>
        {canReveal ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('Open in file manager')}
            title={t('Open in file manager')}
            onClick={() => onRevealPath?.(absolutePathOf(workspacePath, path))}
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {mediaKind !== null ? (
          mediaSrc !== undefined ? (
            <MediaPreview
              key={`${path}:${reloadNonce}`}
              kind={mediaKind}
              src={mediaSrc}
              fileName={path}
              stateKey={`${fileSource.key}\u0000${path}`}
              labels={mediaLabels}
              onRetry={() => setReloadNonce((value) => value + 1)}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 p-8 text-center">
              <strong className="text-[12px] font-medium text-ink">{t('This file can’t be previewed.')}</strong>
              <p className="text-[11px] text-muted">{path}</p>
            </div>
          )
        ) : state.kind === 'loading' ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-[12px] text-muted" aria-busy="true">
            {t('Loading file…')}
          </div>
        ) : state.kind === 'error' ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <strong className="text-[13px] font-semibold text-ink">{t('This file could not be opened.')}</strong>
            <p className="max-w-[28rem] text-[11.5px] leading-relaxed text-muted">{state.message}</p>
            <Button size="sm" onClick={() => setReloadNonce((value) => value + 1)}>{t('Retry')}</Button>
          </div>
        ) : renderBody(state.content)}
      </div>
    </div>
  )
}
