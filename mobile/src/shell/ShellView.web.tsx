import { classifyExternalUrl } from '@shared/terminal/links/url-routing'
import { useEffect, useMemo, useRef } from 'react'
import { View } from 'react-native'
import { handleDemoRequest, openDemoSocket } from '../preview/demo'
import type { HttpResponse, SocketControl } from '../transport/types'
import {
  buildShellQuery,
  isAllowedShellRequest,
  isAllowedShellSocket,
  isAllowedShellTicketBody,
  normalizeShellPath,
  type ShellViewProps,
} from './shell-bridge'

interface DemoBridgeSocket {
  close: () => void
  control: SocketControl | null
}

function targetOrigin(): string {
  return typeof window !== 'undefined' && window.location.origin !== 'null'
    ? window.location.origin
    : '*'
}

/**
 * Web preview fallback: the same single-file shell is loaded in an iframe and
 * talks to the preview's in-memory demo backend over postMessage. Native
 * builds use ShellView.tsx (hardened WebView + pinned transport).
 */
export function ShellView({ config, keyEvent }: ShellViewProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const socketsRef = useRef(new Map<number, DemoBridgeSocket>())
  const configRef = useRef(config)
  configRef.current = config

  const postToShell = (message: Record<string, unknown>): void => {
    iframeRef.current?.contentWindow?.postMessage({ __icodeShell: true, ...message }, targetOrigin())
  }

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      const iframeWindow = iframeRef.current?.contentWindow
      if (iframeWindow === null || iframeWindow === undefined || event.source !== iframeWindow) return
      const raw = event.data
      if (raw === null || typeof raw !== 'object') return
      const envelope = raw as { __icodeShell?: boolean; type?: unknown }
      if (envelope.__icodeShell !== true) return
      const message = raw as Record<string, unknown>
      const currentConfig = configRef.current
      switch (message.type) {
        case 'shell:open-url': {
          const decision = classifyExternalUrl(typeof message.url === 'string' ? message.url : '')
          if (decision.kind === 'http') {
            window.open(decision.url, '_blank', 'noopener,noreferrer')
          }
          return
        }
        case 'shell:request': {
          const id = typeof message.id === 'number' ? message.id : null
          if (id === null) return
          const method = typeof message.method === 'string' ? message.method.toUpperCase() : 'GET'
          const rawPath = typeof message.path === 'string' ? message.path : ''
          const path = normalizeShellPath(rawPath)
          if (path === null || !isAllowedShellRequest(method, path, currentConfig)) {
            postToShell({ type: 'bridge:response', id, error: 'This request is not allowed in the mobile shell.' })
            return
          }
          const url = new URL(path, 'https://shell.local')
          const rawBody = typeof message.body === 'string' ? message.body : undefined
          if (url.pathname === '/m/v1/ws-tickets' && !isAllowedShellTicketBody(rawBody, currentConfig)) {
            postToShell({ type: 'bridge:response', id, error: 'This socket ticket request is not allowed.' })
            return
          }
          const binary = message.binary === true
          let response: HttpResponse
          try {
            response = handleDemoRequest({
              url: `https://demo.icode.local:6768${path}`,
              method,
              headers: { 'content-type': 'application/json' },
              ...(rawBody === undefined ? {} : { body: rawBody }),
              fingerprint: '',
              ...(binary ? { responseEncoding: 'base64' as const } : {}),
            })
          } catch (cause) {
            postToShell({
              type: 'bridge:response',
              id,
              error: cause instanceof Error ? cause.message : 'The demo desktop did not answer.',
            })
            return
          }
          if (binary) {
            postToShell({
              type: 'bridge:response',
              id,
              status: response.status,
              headers: response.headers,
              bodyBase64: response.bodyBase64 ?? '',
            })
          } else {
            postToShell({
              type: 'bridge:response',
              id,
              status: response.status,
              headers: response.headers,
              body: response.body,
            })
          }
          return
        }
        case 'shell:socket-open': {
          const id = typeof message.id === 'number' ? message.id : null
          if (id === null) return
          const path = typeof message.path === 'string' ? normalizeShellPath(message.path) : null
          if (path === null || !isAllowedShellSocket(path, currentConfig)) {
            postToShell({ type: 'bridge:socket', id, event: 'error', message: 'This socket is not allowed in the mobile shell.' })
            postToShell({ type: 'bridge:socket', id, event: 'close' })
            return
          }
          const entry: DemoBridgeSocket = { close: () => undefined, control: null }
          const close = openDemoSocket(`wss://demo.icode.local:6768${path}`, {
            onReady: (control) => {
              entry.control = control
              postToShell({ type: 'bridge:socket', id, event: 'open' })
            },
            onMessage: (data) => postToShell({ type: 'bridge:socket', id, event: 'message', data }),
            onError: (text) => postToShell({ type: 'bridge:socket', id, event: 'error', message: text }),
            onClose: () => {
              socketsRef.current.delete(id)
              postToShell({ type: 'bridge:socket', id, event: 'close' })
            },
          })
          entry.close = close
          socketsRef.current.set(id, entry)
          return
        }
        case 'shell:socket-send': {
          const id = typeof message.id === 'number' ? message.id : null
          const data = typeof message.data === 'string' ? message.data : ''
          if (id !== null) socketsRef.current.get(id)?.control?.send(data)
          return
        }
        case 'shell:socket-close': {
          const id = typeof message.id === 'number' ? message.id : null
          if (id === null) return
          const entry = socketsRef.current.get(id)
          socketsRef.current.delete(id)
          entry?.control?.close()
          entry?.close()
          return
        }
        default:
          return
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
    // postToShell only touches refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const sockets = socketsRef.current
    return () => {
      for (const entry of sockets.values()) {
        entry.control?.close()
        entry.close()
      }
      sockets.clear()
    }
  }, [])

  const src = useMemo(() => {
    const query = buildShellQuery({
      ...config,
      tab: config.tab,
    })
    return `/shell-demo.html?${query}`
    // The iframe URL is built once; later tab/key changes are messages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.hostId, config.sessionId, config.worktreeId])

  useEffect(() => {
    postToShell({ type: 'shell:tab', tab: config.tab })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.tab])

  useEffect(() => {
    if (keyEvent === undefined) return
    postToShell({ type: 'shell:key', data: keyEvent.data })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyEvent?.id])

  return (
    <View style={{ flex: 1 }}>
      <iframe
        ref={iframeRef}
        src={src}
        title="iCode workbench shell"
        onLoad={() => postToShell({ type: 'shell:tab', tab: configRef.current.tab })}
        style={{ border: 0, width: '100%', height: '100%', display: 'block', background: 'transparent' }}
      />
    </View>
  )
}
