import { requireNativeModule } from 'expo-modules-core'

export interface PinnedRequest {
  url: string
  method: string
  headers?: Record<string, string>
  body?: string
  /** Raw request bytes as base64; used for attachment uploads. */
  bodyBase64?: string
  fingerprint: string
  timeoutMs?: number
  /** Ask the native side to include the response bytes as base64. */
  responseEncoding?: 'text' | 'base64'
}

export interface PinnedResponse {
  status: number
  headers: Record<string, string>
  body: string
  bodyBase64?: string
}

export interface PinnedSocketEvent {
  id: string
  type: 'open' | 'message' | 'error' | 'close'
  data?: string
  message?: string
}

export interface PinnedSocketRequest {
  url: string
  fingerprint: string
  headers?: Record<string, string>
}

export interface PinnedSocketControl {
  send(data: string): void
  close(): void
}

export interface PinnedSocketHandlers {
  onOpen?: () => void
  onReady?: (socket: PinnedSocketControl) => void
  onMessage?: (data: string) => void
  onError?: (message: string) => void
  onClose?: () => void
}

interface IcodeTransportNativeModule {
  request(input: PinnedRequest): Promise<PinnedResponse>
  openSocket(input: { id: string; url: string; fingerprint: string; headers?: Record<string, string> }): Promise<string>
  sendSocket(input: { id: string; text: string }): Promise<void>
  closeSocket(input: { id: string }): Promise<void>
  addListener(eventName: 'onSocketEvent', listener: (event: PinnedSocketEvent) => void): { remove(): void }
}

interface ActiveSocket {
  handlers: PinnedSocketHandlers
  control: PinnedSocketControl
}

let nativeModule: IcodeTransportNativeModule | null = null
let listenerAttached = false
let socketSequence = 0
const sockets = new Map<string, ActiveSocket>()

function module(): IcodeTransportNativeModule {
  if (nativeModule === null) {
    nativeModule = requireNativeModule<IcodeTransportNativeModule>('IcodeTransport')
  }
  if (!listenerAttached) {
    listenerAttached = true
    nativeModule.addListener('onSocketEvent', (event) => {
      const active = sockets.get(event.id)
      if (active === undefined) return
      const { handlers, control } = active
      switch (event.type) {
        case 'open':
          handlers.onOpen?.()
          handlers.onReady?.(control)
          return
        case 'message':
          if (event.data !== undefined) handlers.onMessage?.(event.data)
          return
        case 'error':
          sockets.delete(event.id)
          handlers.onError?.(event.message ?? 'Socket connection failed.')
          return
        case 'close':
          sockets.delete(event.id)
          handlers.onClose?.()
          return
        default:
          return
      }
    })
  }
  return nativeModule
}

/**
 * Performs one HTTPS request while pinning the leaf certificate to the
 * `sha256:<hex>` fingerprint learned from pairing. Always use this instead of
 * global fetch for mobile gateway traffic.
 */
export function pinnedRequest(input: PinnedRequest): Promise<PinnedResponse> {
  return module().request(input)
}

/**
 * Opens a pinned WebSocket. React Native's built-in WebSocket cannot pin
 * certificates, so the native module owns the socket and forwards text
 * frames back through an event stream.
 */
export function pinnedSocket(input: PinnedSocketRequest, handlers: PinnedSocketHandlers): () => void {
  const base = module()
  const id = `sock_${(++socketSequence).toString(36)}_${Date.now().toString(36)}`
  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    sockets.delete(id)
    void base.closeSocket({ id }).catch(() => undefined)
  }
  const control: PinnedSocketControl = {
    send: (data: string) => {
      if (closed) return
      void base.sendSocket({ id, text: data }).catch((cause: unknown) => {
        if (closed) return
        handlers.onError?.(cause instanceof Error ? cause.message : 'Socket send failed.')
        close()
      })
    },
    close,
  }
  sockets.set(id, { handlers, control })
  base.openSocket({
    id,
    url: input.url,
    fingerprint: input.fingerprint,
    ...(input.headers === undefined ? {} : { headers: input.headers }),
  }).catch((cause: unknown) => {
    if (closed) return
    sockets.delete(id)
    handlers.onError?.(cause instanceof Error ? cause.message : 'Socket connection failed.')
    handlers.onClose?.()
  })
  return close
}
