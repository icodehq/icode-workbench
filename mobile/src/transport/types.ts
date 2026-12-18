export interface HttpRequest {
  url: string
  method: string
  headers?: Record<string, string>
  body?: string
  /** Raw request bytes as base64, used for attachment uploads. */
  bodyBase64?: string
  fingerprint: string
  timeoutMs?: number
  responseEncoding?: 'text' | 'base64'
}

export interface HttpResponse {
  status: number
  headers: Record<string, string>
  body: string
  bodyBase64?: string
}

export interface SocketOpenRequest {
  url: string
  fingerprint: string
  headers?: Record<string, string>
}

export interface SocketControl {
  send(data: string): void
  close(): void
}

export interface SocketHandlers {
  onOpen?: () => void
  /** Called with a send/close handle when the socket is writable. */
  onReady?: (socket: SocketControl) => void
  onMessage?: (data: string) => void
  onError?: (message: string) => void
  onClose?: () => void
}

export interface Transport {
  request(input: HttpRequest): Promise<HttpResponse>
  openSocket(input: SocketOpenRequest, handlers: SocketHandlers): () => void
}
