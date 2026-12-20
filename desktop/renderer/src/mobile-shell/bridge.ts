/**
 * Host-delivered mobile shell bridge.
 *
 * The shell runs inside a hardened WebView (native) or a sandboxed iframe
 * (web preview). It never talks to the network directly: fetch and WebSocket
 * are replaced with a small RPC bridge so the native side keeps the pinned
 * TLS transport, the device token and the read-only route allowlist.
 */

export type ShellTab = 'terminal' | 'changes'

export interface ShellConfig {
  hostId: string
  sessionId: string
  worktreeId: string
  worktreePath?: string
  sessionCwd?: string
  title: string
  harness: string
  repoName: string
  branch: string
  theme: 'light' | 'dark'
  tab?: ShellTab
  platform?: string
}

export interface BridgeHttpResponse {
  status: number
  statusText?: string
  headers?: Record<string, string>
  body?: string
  bodyBase64?: string
}

interface PendingRequest {
  resolve: (response: BridgeHttpResponse) => void
  reject: (cause: Error) => void
  onAbort?: () => void
}

interface SocketListenerEvent {
  type: string
  data?: unknown
  message?: string
}

type ShellSocket = {
  url: string
  readyState: number
  onopen: (() => void) | null
  onmessage: ((event: { data: string }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  send: (data: string) => void
  close: () => void
  dispatch: (event: SocketListenerEvent) => void
}

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage: (message: string) => void }
    __ICODE_SHELL_CONFIG__?: Partial<ShellConfig>
    __icodeShellReceive?: (message: unknown) => void
  }
}

const pending = new Map<number, PendingRequest>()
const sockets = new Map<number, ShellSocket>()
let nextId = 1
let keyHandler: ((data: string) => void) | null = null
let tabListener: ((tab: ShellTab) => void) | null = null
let installed = false

function post(message: Record<string, unknown>): void {
  if (typeof window.ReactNativeWebView?.postMessage === 'function') {
    window.ReactNativeWebView.postMessage(JSON.stringify(message))
    return
  }
  if (typeof window !== 'undefined' && window.parent !== window) {
    window.parent.postMessage({ __icodeShell: true, ...message }, '*')
    return
  }
  throw new Error('The iCode shell bridge is unavailable.')
}

/** Ask the native/web shell to open an http(s) link in the system browser. */
export function requestShellOpenUrl(url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
  try {
    post({ type: 'shell:open-url', url: parsed.toString() })
  } catch {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(parsed.toString(), '_blank', 'noopener,noreferrer')
    }
  }
}

function normalizePath(path: string): string {
  if (path.startsWith('/m/v1/')) return path
  if (path.startsWith('/v1/')) return `/m/v1/${path.slice(4)}`
  throw new Error(`Blocked shell path: ${path}`)
}

function parseConfig(): ShellConfig {
  const injected = typeof window !== 'undefined' ? window.__ICODE_SHELL_CONFIG__ : undefined
  const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams()
  const pick = (key: string): string => {
    const value = (injected as Record<string, unknown> | undefined)?.[key]
    if (typeof value === 'string') return value
    return params.get(key) ?? ''
  }
  const tab = pick('tab') === 'changes' ? 'changes' : 'terminal'
  return {
    hostId: pick('hostId'),
    sessionId: pick('sessionId'),
    worktreeId: pick('worktreeId'),
    worktreePath: pick('worktreePath') || undefined,
    sessionCwd: pick('sessionCwd') || undefined,
    title: pick('title'),
    harness: pick('harness'),
    repoName: pick('repoName'),
    branch: pick('branch'),
    theme: pick('theme') === 'light' ? 'light' : 'dark',
    tab,
    platform: pick('platform') || (injected?.platform ?? undefined),
  }
}

function handleInbound(raw: unknown): void {
  const message = (typeof raw === 'string' ? safeParse(raw) : raw) as Record<string, unknown> | null
  if (message === null || typeof message !== 'object') return
  switch (message.type) {
    case 'bridge:response': {
      const id = Number(message.id)
      const entry = pending.get(id)
      if (entry === undefined) return
      pending.delete(id)
      entry.onAbort?.()
      if (message.error !== undefined) {
        entry.reject(new Error(String(message.error)))
        return
      }
      entry.resolve({
        status: typeof message.status === 'number' ? message.status : 500,
        statusText: typeof message.statusText === 'string' ? message.statusText : '',
        headers: isHeaders(message.headers) ? message.headers : {},
        body: typeof message.body === 'string' ? message.body : undefined,
        bodyBase64: typeof message.bodyBase64 === 'string' ? message.bodyBase64 : undefined,
      })
      return
    }
    case 'bridge:socket': {
      const id = Number(message.id)
      const socket = sockets.get(id)
      if (socket === undefined) return
      const event = typeof message.event === 'string' ? message.event : ''
      if (event === 'open') {
        socket.dispatch({ type: 'open' })
      } else if (event === 'message') {
        socket.dispatch({ type: 'message', data: typeof message.data === 'string' ? message.data : '' })
      } else if (event === 'close') {
        sockets.delete(id)
        socket.dispatch({ type: 'close' })
      } else if (event === 'error') {
        socket.dispatch({ type: 'error', message: typeof message.message === 'string' ? message.message : undefined })
      }
      return
    }
    case 'shell:tab': {
      if (message.tab === 'terminal' || message.tab === 'changes') tabListener?.(message.tab)
      return
    }
    case 'shell:key': {
      if (typeof message.data === 'string') keyHandler?.(message.data)
      return
    }
    default:
      return
  }
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isHeaders(value: unknown): value is Record<string, string> {
  if (value === null || typeof value !== 'object') return false
  return Object.values(value).every((entry) => typeof entry === 'string')
}

function bytesFromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function requestThroughBridge(
  method: string,
  path: string,
  body: string | undefined,
  binary: boolean,
  signal?: AbortSignal | null,
): Promise<BridgeHttpResponse> {
  const id = nextId
  nextId += 1
  return new Promise<BridgeHttpResponse>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new DOMException('The request was aborted.', 'AbortError'))
      return
    }
    const onAbort = (): void => {
      pending.delete(id)
      reject(new DOMException('The request was aborted.', 'AbortError'))
    }
    if (signal !== undefined && signal !== null) signal.addEventListener('abort', onAbort, { once: true })
    pending.set(id, {
      resolve,
      reject,
      onAbort: () => signal?.removeEventListener('abort', onAbort),
    })
    try {
      post({
        type: 'shell:request',
        id,
        method,
        path,
        ...(body === undefined ? {} : { body }),
        binary,
      })
    } catch (cause) {
      pending.delete(id)
      reject(cause instanceof Error ? cause : new Error(String(cause)))
    }
  })
}

function isBinaryPath(pathname: string): boolean {
  return pathname.endsWith('/file/preview') || pathname.endsWith('/file/media')
}

function installFetchShim(): void {
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url
    const parsed = new URL(url, 'https://icode-shell.local/')
    const path = normalizePath(parsed.pathname) + parsed.search
    const method = (init?.method ?? 'GET').toUpperCase()
    let body: string | undefined
    if (typeof init?.body === 'string') {
      body = init.body
    } else if (init?.body instanceof Blob) {
      body = await init.body.text()
    } else if (init?.body !== undefined && init.body !== null) {
      throw new TypeError('The shell bridge only supports text request bodies.')
    }
    const binary = isBinaryPath(parsed.pathname)
    const result = await requestThroughBridge(method, path, body, binary, init?.signal)
    const headers = new Headers(result.headers ?? {})
    const status = result.status
    let responseBody: BodyInit | null = null
    if (status !== 204 && status !== 304) {
      if (result.bodyBase64 !== undefined) {
        responseBody = bytesFromBase64(result.bodyBase64)
      } else {
        responseBody = result.body ?? ''
      }
    }
    return new Response(responseBody, {
      status,
      statusText: result.statusText ?? '',
      headers,
    })
  }
}

function createShellSocket(url: string): ShellSocket {
  const id = nextId
  nextId += 1
  const parsed = new URL(url, 'https://icode-shell.local/')
  const path = normalizePath(parsed.pathname) + parsed.search
  const socket: ShellSocket = {
    url,
    readyState: 0,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data: string) {
      if (socket.readyState !== 1) return
      try {
        post({ type: 'shell:socket-send', id, data })
      } catch {
        // The page is going away.
      }
    },
    close() {
      if (socket.readyState >= 2) return
      socket.readyState = 2
      try {
        post({ type: 'shell:socket-close', id })
      } catch {
        // The page is going away.
      }
    },
    dispatch(event) {
      if (event.type === 'open') {
        if (socket.readyState !== 0) return
        socket.readyState = 1
        socket.onopen?.()
      } else if (event.type === 'message') {
        socket.onmessage?.({ data: String(event.data ?? '') })
      } else if (event.type === 'error') {
        socket.onerror?.()
      } else if (event.type === 'close') {
        if (socket.readyState === 3) return
        socket.readyState = 3
        socket.onclose?.()
      }
    },
  }
  sockets.set(id, socket)
  try {
    post({ type: 'shell:socket-open', id, path })
  } catch (cause) {
    sockets.delete(id)
    socket.readyState = 3
    setTimeout(() => {
      socket.onerror?.()
      socket.onclose?.()
    }, 0)
    void cause
  }
  return socket
}

function installSocketShim(): void {
  class ShellWebSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    private readonly socket: ShellSocket

    constructor(url: string | URL) {
      this.socket = createShellSocket(String(url))
    }

    get url(): string {
      return this.socket.url
    }

    get readyState(): number {
      return this.socket.readyState
    }

    get onopen(): (() => void) | null {
      return this.socket.onopen
    }

    set onopen(value: (() => void) | null) {
      this.socket.onopen = value
    }

    get onmessage(): ((event: { data: string }) => void) | null {
      return this.socket.onmessage
    }

    set onmessage(value: ((event: { data: string }) => void) | null) {
      this.socket.onmessage = value
    }

    get onerror(): (() => void) | null {
      return this.socket.onerror
    }

    set onerror(value: (() => void) | null) {
      this.socket.onerror = value
    }

    get onclose(): (() => void) | null {
      return this.socket.onclose
    }

    set onclose(value: (() => void) | null) {
      this.socket.onclose = value
    }

    send(data: string): void {
      this.socket.send(data)
    }

    close(): void {
      this.socket.close()
    }
  }
  window.WebSocket = ShellWebSocket as unknown as typeof WebSocket
}

export function installShellBridge(): ShellConfig {
  const config = parseConfig()
  if (!installed) {
    installed = true
    window.__icodeShellReceive = (message: unknown) => handleInbound(message)
    window.addEventListener('message', (event: MessageEvent<{ __icodeShell?: boolean }>) => {
      if (event.data !== null && typeof event.data === 'object' && event.data.__icodeShell === true) {
        handleInbound(event.data)
      }
    })
    installFetchShim()
    installSocketShim()
  }
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = config.theme
    document.documentElement.dataset.shellPlatform = config.platform ?? 'web'
  }
  if (typeof window !== 'undefined') {
    const shell = (window as unknown as {
      icodeShell?: { platform?: string; clipboard?: { readText: () => Promise<string>; writeText: (text: string) => Promise<boolean> } }
    }).icodeShell ?? {}
    ;(window as unknown as { icodeShell: unknown }).icodeShell = {
      ...shell,
      platform: config.platform ?? shell.platform ?? 'web',
    }
  }
  return config
}

export function setShellKeyHandler(handler: ((data: string) => void) | null): void {
  keyHandler = handler
}

export function setShellTabListener(listener: ((tab: ShellTab) => void) | null): void {
  tabListener = listener
}

/** Only used by the shell's own tests. */
export function shellConfigFromLocation(): ShellConfig {
  return parseConfig()
}
