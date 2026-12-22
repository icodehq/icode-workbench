import { useCallback, useEffect, useRef, useState, type Component } from 'react'
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { WebView as RawWebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview'
import { useTheme } from '../theme/ThemeProvider'
import { errorMessage } from '../transport/errors'
import type { RequestOptions } from '../transport/host-client'
import type { SocketControl } from '../transport/types'
import { classifyExternalUrl } from '@shared/terminal/links/url-routing'
import {
  injectShellConfig,
  isAllowedShellRequest,
  isAllowedShellSocket,
  isAllowedShellTicketBody,
  normalizeShellPath,
  type ShellViewProps,
} from './shell-bridge'

interface HostShellBundle {
  version: number
  hash: string
  html: string
}

interface CachedShell {
  at: number
  bundle: HostShellBundle
}

const SHELL_BUNDLE_TTL_MS = 5 * 60_000
const bundleCache = new Map<string, CachedShell>()

function cacheKey(client: ShellViewProps['client']): string {
  return `${client.host.instanceId}:${client.host.fingerprint}`
}

async function loadHostShell(client: ShellViewProps['client']): Promise<HostShellBundle> {
  const key = cacheKey(client)
  const cached = bundleCache.get(key)
  if (cached !== undefined && Date.now() - cached.at < SHELL_BUNDLE_TTL_MS) {
    return cached.bundle
  }
  const response = await client.request<HostShellBundle>('/m/v1/shell')
  if (typeof response?.html !== 'string' || response.html === '') {
    throw new Error('The desktop sent an empty shell bundle.')
  }
  bundleCache.set(key, { at: Date.now(), bundle: response })
  return response
}

function callScript(message: unknown): string {
  const safe = JSON.stringify(message)
    .replace(/</gu, '\\u003c')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029')
  return `window.__icodeShellReceive && window.__icodeShellReceive(${safe}); true;`
}

function isAllowedDocument(url: string): boolean {
  return url === 'about:blank'
    || url.startsWith('https://shell.local/')
    || url.startsWith('https://icode-shell.local/')
}

interface SocketEntry {
  close: () => void
  control: SocketControl | null
}

// react-native-webview ships a generic class with a `P = undefined` default,
// which collapses props to `never` under strict TypeScript. Keep the real
// runtime component and restore the prop/ref surface we use.
interface WebViewInstance extends Component<WebViewProps> {
  injectJavaScript: (script: string) => void
}
const WebView = RawWebView as unknown as new (props: WebViewProps) => WebViewInstance

export function ShellView({ client, config, keyEvent, onError }: ShellViewProps) {
  const theme = useTheme()
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const webRef = useRef<WebViewInstance>(null)
  const socketsRef = useRef(new Map<number, SocketEntry>())
  const clientRef = useRef(client)
  const configRef = useRef(config)
  clientRef.current = client
  configRef.current = config

  const callShell = useCallback((message: unknown) => {
    webRef.current?.injectJavaScript(callScript(message))
  }, [])

  useEffect(() => {
    let alive = true
    setError(null)
    setHtml(null)
    void loadHostShell(client)
      .then((bundle) => {
        if (!alive) return
        setHtml(injectShellConfig(bundle.html, configRef.current))
      })
      .catch((cause: unknown) => {
        if (!alive) return
        const message = errorMessage(cause, 'Could not load the host shell.')
        setError(message)
        onError?.(message)
      })
    return () => {
      alive = false
    }
    // Reload only when the host session or shell bundle attempt changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, config.hostId, config.worktreeId, attempt])

  useEffect(() => {
    if (html === null) return
    callShell({ type: 'shell:tab', tab: config.tab })
  }, [html, config.tab, callShell])

  const lastKeyId = useRef(0)
  useEffect(() => {
    if (keyEvent === undefined || keyEvent.id === lastKeyId.current) return
    lastKeyId.current = keyEvent.id
    callShell({ type: 'shell:key', data: keyEvent.data })
  }, [keyEvent, callShell])

  useEffect(() => {
    const sockets = socketsRef.current
    return () => {
      for (const entry of sockets.values()) entry.close()
      sockets.clear()
    }
  }, [])

  const respondError = useCallback((id: number, message: string) => {
    callShell({ type: 'bridge:response', id, error: message })
  }, [callShell])

  const handleRequest = useCallback(async (message: Record<string, unknown>) => {
    const id = typeof message.id === 'number' ? message.id : null
    if (id === null) return
    const method = typeof message.method === 'string' ? message.method.toUpperCase() : 'GET'
    const rawPath = typeof message.path === 'string' ? message.path : ''
    const path = normalizeShellPath(rawPath)
    const currentConfig = configRef.current
    if (path === null || !isAllowedShellRequest(method, path, currentConfig)) {
      respondError(id, 'This request is not allowed in the mobile shell.')
      return
    }
    const url = new URL(path, 'https://shell.local')
    const rawBody = typeof message.body === 'string' ? message.body : undefined
    if (url.pathname === '/m/v1/ws-tickets' && !isAllowedShellTicketBody(rawBody, currentConfig)) {
      respondError(id, 'This socket ticket request is not allowed.')
      return
    }
    let parsedBody: unknown
    if (rawBody !== undefined) {
      try {
        parsedBody = JSON.parse(rawBody)
      } catch {
        respondError(id, 'The request body is not valid JSON.')
        return
      }
    }
    const binary = message.binary === true
    const options: RequestOptions = {
      method: method as RequestOptions['method'],
      responseEncoding: binary ? 'base64' : 'text',
      timeoutMs: 30000,
    }
    if (parsedBody !== undefined) options.body = parsedBody
    try {
      const response = await clientRef.current.rawRequest(path, options)
      if (binary) {
        callShell({
          type: 'bridge:response',
          id,
          status: response.status,
          headers: response.headers,
          bodyBase64: response.bodyBase64 ?? '',
        })
      } else {
        callShell({
          type: 'bridge:response',
          id,
          status: response.status,
          headers: response.headers,
          body: response.body,
        })
      }
    } catch (cause) {
      respondError(id, errorMessage(cause, 'The desktop did not answer.'))
    }
  }, [callShell, respondError])

  const handleSocketOpen = useCallback(async (message: Record<string, unknown>) => {
    const id = typeof message.id === 'number' ? message.id : null
    if (id === null) return
    const path = typeof message.path === 'string' ? normalizeShellPath(message.path) : null
    if (path === null || !isAllowedShellSocket(path, configRef.current)) {
      callShell({ type: 'bridge:socket', id, event: 'error', message: 'This socket is not allowed in the mobile shell.' })
      callShell({ type: 'bridge:socket', id, event: 'close' })
      return
    }
    const entry: SocketEntry = { close: () => undefined, control: null }
    socketsRef.current.set(id, entry)
    try {
      const close = await clientRef.current.openPinnedPath(path, {
        onReady: (control) => {
          const current = socketsRef.current.get(id)
          if (current === undefined) {
            control.close()
            return
          }
          current.control = control
          callShell({ type: 'bridge:socket', id, event: 'open' })
        },
        onMessage: (data) => callShell({ type: 'bridge:socket', id, event: 'message', data }),
        onError: (text) => callShell({ type: 'bridge:socket', id, event: 'error', message: text }),
        onClose: () => {
          socketsRef.current.delete(id)
          callShell({ type: 'bridge:socket', id, event: 'close' })
        },
      })
      if (socketsRef.current.get(id) !== entry) {
        // The shell closed the socket while the pinned connection was starting.
        close()
        return
      }
      entry.close = close
    } catch (cause) {
      if (socketsRef.current.get(id) === entry) {
        socketsRef.current.delete(id)
        callShell({
          type: 'bridge:socket',
          id,
          event: 'error',
          message: errorMessage(cause, 'The desktop did not answer.'),
        })
        callShell({ type: 'bridge:socket', id, event: 'close' })
      }
    }
  }, [callShell])

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(event.nativeEvent.data)
    } catch {
      return
    }
    if (parsed === null || typeof parsed !== 'object') return
    const message = parsed as Record<string, unknown>
    switch (message.type) {
      case 'shell:request':
        void handleRequest(message)
        return
      case 'shell:open-url': {
        const decision = classifyExternalUrl(typeof message.url === 'string' ? message.url : '')
        if (decision.kind === 'http') {
          void Linking.openURL(decision.url).catch(() => undefined)
        }
        return
      }
      case 'shell:socket-open':
        void handleSocketOpen(message)
        return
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
  }, [handleRequest, handleSocketOpen])

  if (error !== null) {
    return (
      <View style={[styles.center, { backgroundColor: theme.canvas }]}>
        <Text style={[styles.errorTitle, { color: theme.text }]}>Workbench shell unavailable</Text>
        <Text style={[styles.errorText, { color: theme.muted }]}>{error}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => setAttempt((value) => value + 1)}
          style={[styles.retry, { borderColor: theme.borderStrong, backgroundColor: theme.panel }]}
        >
          <Text style={[styles.retryText, { color: theme.text }]}>Retry</Text>
        </Pressable>
      </View>
    )
  }

  if (html === null) {
    return (
      <View style={[styles.center, { backgroundColor: theme.canvas }]}>
        <ActivityIndicator color={theme.muted} />
      </View>
    )
  }

  return (
    <WebView
      ref={webRef}
      source={{ html }}
      originWhitelist={['about:blank', 'https://shell.local', 'https://icode-shell.local']}
      javaScriptEnabled
      domStorageEnabled={false}
      allowFileAccess={false}
      allowUniversalAccessFromFileURLs={false}
      javaScriptCanOpenWindowsAutomatically={false}
      setSupportMultipleWindows={false}
      mixedContentMode="never"
      thirdPartyCookiesEnabled={false}
      cacheEnabled={false}
      incognito
      bounces={false}
      overScrollMode="never"
      allowsLinkPreview={false}
      // iOS-only prop: Android Fabric's generated WebView props reject a
      // string here with a native RawValue cast assertion.
      {...(Platform.OS === 'ios' ? { dataDetectorTypes: 'none' as const } : {})}
      webviewDebuggingEnabled={__DEV__}
      onMessage={handleMessage}
      onLoadEnd={() => callShell({ type: 'shell:tab', tab: configRef.current.tab })}
      onShouldStartLoadWithRequest={(request) => isAllowedDocument(request.url)}
      onError={(event) => {
        const message = event.nativeEvent.description || 'The shell failed to load.'
        setError(message)
        onError?.(message)
      }}
      onContentProcessDidTerminate={() => setAttempt((value) => value + 1)}
      style={{ flex: 1, backgroundColor: theme.canvas }}
      containerStyle={{ flex: 1, backgroundColor: theme.canvas }}
    />
  )
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 8,
  },
  errorTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
  },
  retry: {
    marginTop: 6,
    minHeight: 38,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
})
