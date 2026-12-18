import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'

interface WebviewElement extends HTMLElement {
  send?: (channel: string, ...args: unknown[]) => unknown
}

export interface HtmlPreviewFrameHandle {
  postBridgeCommand: (command: Record<string, unknown> & { type: string }) => void
}

export interface HtmlPreviewFrameProps {
  kind: 'iframe' | 'webview'
  src: string
  title: string
  partition?: string
  onLoad: () => void
  onFail?: (detail?: string) => void
  onBridgeMessage: (message: unknown) => void
}

/**
 * The HTML preview surface: an isolated Electron webview on desktop, with a
 * sandboxed iframe fallback. Both normalize their load events and bridge
 * messages for the annotation layer above.
 */
export const HtmlPreviewFrame = forwardRef<HtmlPreviewFrameHandle, HtmlPreviewFrameProps>(
  function HtmlPreviewFrame({
    kind,
    src,
    title,
    partition,
    onLoad,
    onFail,
    onBridgeMessage,
  }, ref) {
    const iframeRef = useRef<HTMLIFrameElement | null>(null)
    const webviewRef = useRef<WebviewElement | null>(null)
    const containerRef = useRef<HTMLDivElement | null>(null)
    const srcRef = useRef(src)
    const titleRef = useRef(title)
    const onLoadRef = useRef(onLoad)
    const onFailRef = useRef(onFail)
    const onBridgeMessageRef = useRef(onBridgeMessage)
    srcRef.current = src
    titleRef.current = title
    onLoadRef.current = onLoad
    onFailRef.current = onFail
    onBridgeMessageRef.current = onBridgeMessage

    useImperativeHandle(ref, () => ({
      postBridgeCommand: (command) => {
        const message = { source: 'icode-preview-host', ...command }
        if (kind === 'webview') {
          const webview = webviewRef.current
          if (webview && typeof webview.send === 'function') {
            void Promise.resolve(webview.send('icode-preview-host-message', message)).catch(() => {})
          }
          return
        }
        iframeRef.current?.contentWindow?.postMessage(message, '*')
      },
    }), [kind])

    useEffect(() => {
      if (kind !== 'iframe') return
      function onMessage(event: MessageEvent): void {
        const iframe = iframeRef.current
        if (!iframe || event.source !== iframe.contentWindow) return
        onBridgeMessageRef.current(event.data)
      }
      window.addEventListener('message', onMessage)
      return () => window.removeEventListener('message', onMessage)
    }, [kind])

    useEffect(() => {
      if (kind !== 'webview') return
      const container = containerRef.current
      if (!container) return
      const webview = document.createElement('webview') as WebviewElement
      webview.setAttribute('partition', partition ?? '')
      webview.setAttribute('aria-label', titleRef.current)
      webview.setAttribute('title', titleRef.current)
      webview.style.display = 'flex'
      webview.style.width = '100%'
      webview.style.height = '100%'
      webview.style.border = '0'
      webview.style.background = '#fff'
      const onIpcMessage = (event: Event): void => {
        const message = event as unknown as { channel?: string; args?: unknown[] }
        if (message.channel !== 'icode-preview-guest-message') return
        onBridgeMessageRef.current(Array.isArray(message.args) ? message.args[0] : undefined)
      }
      const onDidStopLoading = (): void => {
        onLoadRef.current()
      }
      const onDidFailLoad = (event: Event): void => {
        const failure = event as unknown as {
          errorCode?: number
          isMainFrame?: boolean
          errorDescription?: string
        }
        if (failure.errorCode === -3 || failure.isMainFrame === false) return
        onFailRef.current?.(failure.errorDescription || undefined)
      }
      webview.addEventListener('ipc-message', onIpcMessage)
      webview.addEventListener('did-stop-loading', onDidStopLoading)
      webview.addEventListener('did-fail-load', onDidFailLoad)
      container.appendChild(webview)
      webviewRef.current = webview
      webview.setAttribute('src', srcRef.current)
      return () => {
        webview.removeEventListener('ipc-message', onIpcMessage)
        webview.removeEventListener('did-stop-loading', onDidStopLoading)
        webview.removeEventListener('did-fail-load', onDidFailLoad)
        webview.remove()
        if (webviewRef.current === webview) webviewRef.current = null
      }
    }, [kind, partition])

    useEffect(() => {
      if (kind !== 'webview') return
      const webview = webviewRef.current
      if (!webview) return
      if (webview.getAttribute('src') !== src) webview.setAttribute('src', src)
    }, [kind, src])

    if (kind === 'iframe') {
      return (
        <iframe
          ref={iframeRef}
          title={title}
          src={src}
          sandbox="allow-scripts allow-forms allow-modals"
          referrerPolicy="no-referrer"
          onLoad={() => onLoadRef.current()}
          className="h-full w-full border-0 bg-white"
        />
      )
    }
    return <div ref={containerRef} className="h-full w-full" />
  },
)
