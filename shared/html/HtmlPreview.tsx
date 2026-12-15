import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import {
  authorizeHtmlPreviewDirectory,
  createHtmlPreviewGrant,
  htmlPreviewSrc,
  listHtmlPreviewDirectories,
  probeHtmlPreview,
  revokeHtmlPreviewGrant,
} from '@shared/client/api/files'
import type { HtmlPreviewGrant } from '@shared/client/types/files'
import { Alert, Button } from '@shared/ui'
import { useT } from '@shared/i18n'
import { HtmlPreviewFrame, type HtmlPreviewFrameHandle } from '@shared/html/HtmlPreviewFrame'
import { desktopPreviewBridge, previewOriginKey } from '@shared/html/preview-origin'
import { injectComposerText } from '@shared/session/chat/composer/composer-injection'
import { PreviewAnnotationCard } from '@shared/preview/annotations/PreviewAnnotationCard'
import { PreviewAnnotationTray } from '@shared/preview/annotations/PreviewAnnotationTray'
import type { PreviewChatTarget } from '@shared/preview/annotations/types'
import { usePreviewAnnotations } from '@shared/preview/annotations/use-preview-annotations'

export interface HtmlPreviewProps {
  hostId: string
  worktreeId: string
  path: string
  /** Only mint and mount the preview while the Preview tab is visible. */
  active: boolean
  /** Saved-file revision; a change reloads the frame without minting again. */
  version: string
  dirty: boolean
  saving?: boolean
  onSave?: () => void
  /** Bumped by the pane's reload action to mint a fresh grant and reload. */
  reloadToken?: number
  chatTargets?: PreviewChatTarget[]
  onActivateChatTab?: (tabKey: string) => void
}

type PreviewState = 'idle' | 'loading' | 'ready' | 'error'

function htmlPreviewErrorText(cause: unknown, t: (key: string) => string): string {
  if (!(cause instanceof ApiError)) return t('HTML preview is unavailable.')
  switch (cause.code) {
    case 'file_too_large':
      return t('File is too large to preview')
    case 'host_offline':
      return t('The host is offline.')
    case 'path_not_found':
      return t('This file was deleted on disk.')
    default:
      return cause.message
  }
}

/**
 * Sandboxed HTML document preview. On the web the frame has an opaque origin
 * (no allow-same-origin) and on desktop it runs in an isolated preview
 * session; in both cases page scripts cannot touch the workbench, its storage,
 * or its session. Relative assets resolve through the grant URL path.
 */
export function HtmlPreview({
  hostId,
  worktreeId,
  path,
  active,
  version,
  dirty,
  saving = false,
  onSave,
  reloadToken = 0,
  chatTargets = [],
  onActivateChatTab,
}: HtmlPreviewProps) {
  const t = useT()
  const [grant, setGrant] = useState<HtmlPreviewGrant | null>(null)
  const [state, setState] = useState<PreviewState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [frameReloadNonce, setFrameReloadNonce] = useState(0)
  const [pollNonce, setPollNonce] = useState(0)
  const [pendingDirectories, setPendingDirectories] = useState<string[]>([])
  const [dismissedDirectories, setDismissedDirectories] = useState<string[]>([])
  const [authorizing, setAuthorizing] = useState(false)
  const [directoryError, setDirectoryError] = useState<string | null>(null)
  const [chatNotice, setChatNotice] = useState<'ok' | 'error' | null>(null)
  const [surfaceSize, setSurfaceSize] = useState({ width: 0, height: 0 })
  const [webviewUrl, setWebviewUrl] = useState<string | null>(null)
  const [webviewFailed, setWebviewFailed] = useState(false)
  const versionRef = useRef(version)
  const frameRef = useRef<HtmlPreviewFrameHandle | null>(null)
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const desktopBridge = useMemo(() => desktopPreviewBridge(), [])
  const annotation = usePreviewAnnotations({
    frameRef,
    active,
    hostId,
    worktreeId,
    filePath: path,
  })

  useEffect(() => {
    if (!active) {
      setGrant(null)
      setState('idle')
      setError(null)
      setPendingDirectories([])
      setDismissedDirectories([])
      setDirectoryError(null)
      setAuthorizing(false)
      return
    }
    let disposed = false
    let granted: HtmlPreviewGrant | null = null
    const controller = new AbortController()
    setGrant(null)
    setState('loading')
    setError(null)
    setFrameReloadNonce(0)
    setPendingDirectories([])
    setDismissedDirectories([])
    setDirectoryError(null)
    setAuthorizing(false)
    void (async () => {
      try {
        const next = await createHtmlPreviewGrant(hostId, worktreeId, path, controller.signal)
        if (disposed) {
          void revokeHtmlPreviewGrant(hostId, worktreeId, next.grantId).catch(() => {})
          return
        }
        granted = next
        await probeHtmlPreview(next.url, controller.signal)
        if (disposed) {
          void revokeHtmlPreviewGrant(hostId, worktreeId, next.grantId).catch(() => {})
          return
        }
        setGrant(next)
      } catch (cause) {
        if (disposed) return
        if (granted !== null) {
          const stale = granted
          granted = null
          void revokeHtmlPreviewGrant(hostId, worktreeId, stale.grantId).catch(() => {})
        }
        if (controller.signal.aborted) return
        setError(htmlPreviewErrorText(cause, t))
        setState('error')
      }
    })()
    return () => {
      disposed = true
      controller.abort()
      if (granted !== null) {
        const stale = granted
        granted = null
        void revokeHtmlPreviewGrant(hostId, worktreeId, stale.grantId).catch(() => {})
      }
    }
  }, [active, attempt, hostId, path, reloadToken, t, worktreeId])

  useEffect(() => {
    if (!desktopBridge || grant === null) {
      setWebviewUrl(null)
      setWebviewFailed(false)
      return
    }
    const originKey = previewOriginKey(hostId, worktreeId, path)
    let disposed = false
    let activeBindingId: string | null = null
    setWebviewUrl(null)
    setWebviewFailed(false)
    void desktopBridge.bind(originKey, grant.url).then((result) => {
      const bindingId = typeof result?.bindingId === 'string' ? result.bindingId : null
      if (disposed) {
        if (bindingId !== null) desktopBridge.unbind(originKey, bindingId)
        return
      }
      if (result && typeof result.url === 'string' && bindingId !== null) {
        activeBindingId = bindingId
        setWebviewUrl(result.url)
      } else {
        setWebviewFailed(true)
      }
    }).catch(() => {
      if (!disposed) setWebviewFailed(true)
    })
    return () => {
      disposed = true
      if (activeBindingId !== null) desktopBridge.unbind(originKey, activeBindingId)
    }
  }, [desktopBridge, grant, hostId, path, worktreeId])

  useEffect(() => {
    if (versionRef.current === version) return
    versionRef.current = version
    if (grant !== null) {
      setState((current) => (current === 'error' ? current : 'loading'))
    }
  }, [grant, version])

  useEffect(() => {
    if (!active || grant === null) return
    let disposed = false
    let timer: number | undefined
    const poll = async (): Promise<void> => {
      try {
        const result = await listHtmlPreviewDirectories(hostId, worktreeId, grant.grantId)
        if (disposed) return
        setPendingDirectories((current) =>
          current.length === result.directories.length &&
          current.every((value, index) => value === result.directories[index])
            ? current
            : result.directories)
      } catch {
        if (disposed) return
      }
      if (!disposed) {
        timer = window.setTimeout(() => { void poll() }, 900)
      }
    }
    void poll()
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [active, grant, hostId, pollNonce, worktreeId])

  const surfaceVisible = grant !== null && state !== 'error'
  useLayoutEffect(() => {
    if (!surfaceVisible) return
    const element = surfaceRef.current
    if (!element) return
    const update = (): void => {
      setSurfaceSize({ width: element.clientWidth, height: element.clientHeight })
    }
    update()
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update)
      observer.observe(element)
    }
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [surfaceVisible])

  useEffect(() => {
    setChatNotice(null)
  }, [annotation.markdown, path])

  const detail =
    error !== null && error !== t('HTML preview is unavailable.') ? error : undefined
  const frameVersion = `${version}:${reloadToken}:${frameReloadNonce}`
  const webviewPending =
    desktopBridge !== null && grant !== null && !webviewFailed && webviewUrl === null
  const surfaceKind: 'iframe' | 'webview' =
    desktopBridge !== null && grant !== null && !webviewFailed && webviewUrl !== null
      ? 'webview'
      : 'iframe'
  const frameSrc = grant === null
    ? ''
    : surfaceKind === 'webview' && webviewUrl !== null
      ? htmlPreviewSrc(webviewUrl, frameVersion)
      : htmlPreviewSrc(grant.url, frameVersion)
  const visibleDirectories = pendingDirectories.filter(
    (directory) => !dismissedDirectories.includes(directory),
  )

  function dismissDirectories(): void {
    setDismissedDirectories((current) => [...current, ...visibleDirectories])
  }

  async function allowDirectories(): Promise<void> {
    if (grant === null || visibleDirectories.length === 0 || authorizing) return
    setAuthorizing(true)
    setDirectoryError(null)
    try {
      for (const directory of visibleDirectories) {
        await authorizeHtmlPreviewDirectory(hostId, worktreeId, grant.grantId, directory)
      }
      setPendingDirectories((current) =>
        current.filter((directory) => !visibleDirectories.includes(directory)))
      setState('loading')
      setFrameReloadNonce((current) => current + 1)
    } catch (cause) {
      setDirectoryError(
        cause instanceof ApiError ? cause.message : t('Could not allow access to this folder.'),
      )
    } finally {
      setAuthorizing(false)
    }
  }

  function sendToChat(target: PreviewChatTarget): void {
    if (annotation.markdown === '') return
    const delivered = injectComposerText(hostId, target.sessionId, annotation.markdown)
    if (delivered) {
      setChatNotice('ok')
      onActivateChatTab?.(target.tabKey)
    } else {
      setChatNotice('error')
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-html-preview="">
      {dirty ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-warning/40 bg-warning/10 px-3 py-1.5 text-[10px] text-warning">
          <span className="min-w-0 flex-1">
            {t('Preview shows the saved file. Save to update.')}
          </span>
          {onSave !== undefined ? (
            <button
              type="button"
              disabled={saving}
              onClick={onSave}
              className="rounded border border-warning/40 px-1.5 py-0.5 hover:bg-warning/10 disabled:opacity-40"
            >
              {t('Save')}
            </button>
          ) : null}
        </div>
      ) : null}
      {visibleDirectories.length > 0 ? (
        <div
          className="flex shrink-0 items-center gap-2 border-b border-line bg-panel-raised px-3 py-1.5 text-[10px] text-muted"
          role="status"
        >
          <span
            className="min-w-0 flex-1 truncate"
            title={visibleDirectories.map((directory) =>
              directory === '' ? t('the worktree root') : directory).join('\n')}
          >
            {t('This preview wants to read files in {path}.', {
              path: visibleDirectories.map((directory) =>
                directory === '' ? t('the worktree root') : directory).join(', '),
            })}
          </span>
          <button
            type="button"
            disabled={authorizing}
            onClick={dismissDirectories}
            className="shrink-0 rounded px-1.5 py-0.5 transition-colors hover:bg-panel hover:text-ink disabled:opacity-40"
          >
            {t('Dismiss')}
          </button>
          <button
            type="button"
            disabled={authorizing}
            onClick={() => void allowDirectories()}
            className="shrink-0 rounded border border-line-strong bg-panel px-1.5 py-0.5 text-ink transition-colors hover:bg-line disabled:opacity-40"
          >
            {visibleDirectories.length === 1
              ? t('Allow folder')
              : t('Allow {count} folders', { count: visibleDirectories.length })}
          </button>
        </div>
      ) : null}
      {directoryError !== null ? (
        <div
          className="shrink-0 border-b border-danger/40 bg-danger/10 px-3 py-1.5 text-[10px] text-danger"
          role="alert"
        >
          {directoryError}
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {state === 'error' ? (
          <div className="p-4">
            <Alert
              type="error"
              showIcon
              message={t('HTML preview is unavailable.')}
              description={detail}
              action={(
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setAttempt((current) => current + 1)}
                >
                  {t('Retry')}
                </Button>
              )}
            />
          </div>
        ) : grant === null || webviewPending ? (
          <div
            className="space-y-2 p-4"
            aria-label={t('Loading HTML preview…')}
            aria-busy="true"
          >
            {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
              <div
                key={row}
                className="h-3 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
                style={{ width: `${54 + (row % 4) * 10}%` }}
              />
            ))}
          </div>
        ) : (
          <>
            <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-line/70 px-2">
              <button
                type="button"
                aria-pressed={annotation.pickMode}
                disabled={!annotation.bridgeReady || !annotation.canAnnotate}
                title={!annotation.bridgeReady
                  ? t('Preparing preview…')
                  : !annotation.canAnnotate
                    ? t('Annotation limit reached')
                    : undefined}
                onClick={annotation.togglePickMode}
                className={`h-6 shrink-0 rounded-[3px] px-1.5 text-[10px] transition-colors disabled:opacity-40 ${
                  annotation.pickMode
                    ? 'bg-panel-raised text-ink'
                    : 'text-muted hover:bg-panel-raised hover:text-ink'
                }`}
              >
                {annotation.pickMode ? t('Picking element…') : t('Annotate')}
              </button>
              {annotation.annotations.length > 0 ? (
                <button
                  type="button"
                  aria-expanded={annotation.trayOpen}
                  onClick={() => annotation.setTrayOpen(!annotation.trayOpen)}
                  className={`h-6 shrink-0 rounded-[3px] px-1.5 text-[10px] transition-colors ${
                    annotation.trayOpen
                      ? 'bg-panel-raised text-ink'
                      : 'text-muted hover:bg-panel-raised hover:text-ink'
                  }`}
                >
                  {t('Annotations ({count})', { count: annotation.annotations.length })}
                </button>
              ) : null}
              {annotation.pickMode ? (
                <span className="min-w-0 flex-1 truncate text-[10px] text-muted">
                  {t('Click an element in the page. Press Esc to cancel.')}
                </span>
              ) : (
                <span className="min-w-0 flex-1" />
              )}
            </div>
            <div ref={surfaceRef} className="relative min-h-0 flex-1">
              <HtmlPreviewFrame
                ref={frameRef}
                key={`${grant.grantId}:${surfaceKind}`}
                kind={surfaceKind}
                src={frameSrc}
                title={t('HTML preview')}
                partition={desktopBridge?.partition}
                onLoad={() => {
                  setState('ready')
                  setPollNonce((current) => current + 1)
                  annotation.notifyFrameLoad()
                }}
                onFail={(detail) => {
                  setError(detail ?? t('HTML preview is unavailable.'))
                  setState('error')
                }}
                onBridgeMessage={annotation.handleBridgeMessage}
              />
              {state !== 'ready' ? (
                <div
                  className="pointer-events-none absolute inset-0 flex items-center justify-center bg-canvas/70 text-[11px] text-muted"
                  aria-live="polite"
                >
                  {t('Loading HTML preview…')}
                </div>
              ) : null}
              {annotation.pending !== null ? (
                <PreviewAnnotationCard
                  payload={annotation.pending.payload}
                  rect={annotation.pending.rect}
                  container={surfaceSize}
                  comment={annotation.pendingComment}
                  intent={annotation.pendingIntent}
                  disabled={!annotation.canAnnotate}
                  onComment={annotation.setPendingComment}
                  onIntent={annotation.setPendingIntent}
                  onAdd={() => annotation.addPendingAnnotation()}
                  onCancel={annotation.cancelPending}
                />
              ) : null}
              {annotation.trayOpen && annotation.annotations.length > 0 ? (
                <PreviewAnnotationTray
                  annotations={annotation.annotations}
                  includeDetails={annotation.includeDetails}
                  onIncludeDetails={annotation.setIncludeDetails}
                  copied={annotation.copied}
                  onCopy={() => void annotation.copyAnnotations()}
                  onClose={() => annotation.setTrayOpen(false)}
                  onHighlight={annotation.highlightAnnotation}
                  onRemove={annotation.removeAnnotation}
                  onClear={annotation.clearAnnotations}
                  onUpdate={annotation.updateAnnotation}
                  chatTargets={chatTargets}
                  onSendToChat={sendToChat}
                  chatNotice={chatNotice}
                />
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
