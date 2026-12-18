import type { PairedHost } from '../storage/catalog'
import {
  ApiRequestError,
  DeviceRevokedError,
  HostUnreachableError,
  parseApiError,
} from './errors'
import type { HttpResponse, SocketHandlers, Transport } from './types'

export interface MeResponse {
  instanceId: string
  name: string
  deviceId: string
  deviceName: string
  platform: string
  appVersion: string
  apiVersion: number
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  /** Raw request bytes as base64; takes precedence over `body`. */
  bodyBase64?: string
  contentType?: string
  responseEncoding?: 'text' | 'base64'
  timeoutMs?: number
}

type RawResponse = HttpResponse

function errorFor(response: RawResponse): ApiRequestError {
  const error = parseApiError(response)
  if (response.status === 401 && error.code === 'device_revoked') {
    return new DeviceRevokedError(error.message)
  }
  return error
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

export class HostClient {
  readonly host: PairedHost
  private readonly transport: Transport
  private readonly tokenProvider: () => Promise<string | null>
  private activeUrl: string | null
  private connecting: Promise<MeResponse> | null = null

  constructor(
    host: PairedHost,
    transport: Transport,
    tokenProvider: () => Promise<string | null>,
  ) {
    this.host = host
    this.transport = transport
    this.tokenProvider = tokenProvider
    this.activeUrl = host.endpoints[0]?.url ?? null
  }

  get endpoint(): string | null {
    return this.activeUrl
  }

  async connect(): Promise<MeResponse> {
    if (this.connecting !== null) return this.connecting
    this.connecting = this.connectOnce().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async connectOnce(): Promise<MeResponse> {
    const token = await this.requireToken()
    const urls = this.candidateUrls()
    const failures: string[] = []
    for (const url of urls) {
      let response: RawResponse
      try {
        response = await this.send(url, token, '/m/v1/me', { method: 'GET' })
      } catch (cause) {
        failures.push(cause instanceof Error ? cause.message : String(cause))
        continue
      }
      if (response.status === 200) {
        let me: MeResponse
        try {
          me = JSON.parse(response.body) as MeResponse
        } catch {
          failures.push('Desktop returned an invalid response.')
          continue
        }
        if (me.instanceId !== this.host.instanceId) {
          throw new HostUnreachableError('This endpoint belongs to a different desktop instance. Pair again.')
        }
        this.activeUrl = url
        return me
      }
      const error = errorFor(response)
      if (response.status === 401) throw error
      if (response.status >= 400 && response.status < 500) throw error
      failures.push(error.message)
    }
    this.activeUrl = null
    throw new HostUnreachableError(
      failures.length > 0
        ? `Could not reach the desktop. ${failures[failures.length - 1] ?? ''}`.trim()
        : undefined,
    )
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const token = await this.requireToken()
    if (this.activeUrl === null) {
      await this.connect()
    }
    let url = this.activeUrl
    if (url === null) throw new HostUnreachableError()
    try {
      return await this.requestAt<T>(url, token, path, options)
    } catch (cause) {
      if (cause instanceof ApiRequestError || !(cause instanceof Error)) throw cause
      // Network path changed: re-probe candidate endpoints and retry once.
      this.activeUrl = null
      await this.connect()
      url = this.activeUrl
      if (url === null) throw cause
      return this.requestAt<T>(url, token, path, options)
    }
  }

  private async requestAt<T>(
    baseUrl: string,
    token: string,
    path: string,
    options: RequestOptions,
  ): Promise<T> {
    const response = await this.send(baseUrl, token, path, options)
    if (response.status >= 200 && response.status < 300) {
      if (response.body.trim() === '') return undefined as T
      try {
        return JSON.parse(response.body) as T
      } catch {
        throw new ApiRequestError(response.status, 'invalid_response', 'Desktop returned an invalid response.')
      }
    }
    throw errorFor(response)
  }

  /** Fetch a raw response (status, headers, body) for the host-delivered shell. */
  async rawRequest(
    path: string,
    options: RequestOptions = {},
  ): Promise<HttpResponse> {
    const token = await this.requireToken()
    if (this.activeUrl === null) {
      await this.connect()
    }
    let url = this.activeUrl
    if (url === null) throw new HostUnreachableError()
    try {
      return await this.send(url, token, path, options)
    } catch (cause) {
      if (cause instanceof ApiRequestError || !(cause instanceof Error)) throw cause
      this.activeUrl = null
      await this.connect()
      url = this.activeUrl
      if (url === null) throw cause
      return this.send(url, token, path, options)
    }
  }

  /** Open a ticket-authenticated socket path on the paired pinned endpoint. */
  async openPinnedPath(path: string, handlers: SocketHandlers): Promise<() => void> {
    if (this.activeUrl === null) {
      await this.connect()
    }
    const baseUrl = this.activeUrl
    if (baseUrl === null) throw new HostUnreachableError()
    const socketBase = baseUrl.replace(/^https:/u, 'wss:').replace(/^http:/u, 'ws:')
    return this.transport.openSocket({
      url: `${socketBase}${path}`,
      fingerprint: this.host.fingerprint,
    }, handlers)
  }

  /** Fetch binary content (attachment previews) through the pinned transport. */
  async requestBase64(path: string): Promise<{ mime: string; base64: string }> {
    const token = await this.requireToken()
    if (this.activeUrl === null) {
      await this.connect()
    }
    let url = this.activeUrl
    if (url === null) throw new HostUnreachableError()
    try {
      return await this.requestBase64At(url, token, path)
    } catch (cause) {
      if (cause instanceof ApiRequestError || !(cause instanceof Error)) throw cause
      this.activeUrl = null
      await this.connect()
      url = this.activeUrl
      if (url === null) throw cause
      return this.requestBase64At(url, token, path)
    }
  }

  private async requestBase64At(
    baseUrl: string,
    token: string,
    path: string,
  ): Promise<{ mime: string; base64: string }> {
    const response = await this.send(baseUrl, token, path, {
      method: 'GET',
      responseEncoding: 'base64',
      timeoutMs: 30000,
    })
    if (response.status >= 200 && response.status < 300) {
      const contentType = headerValue(response.headers, 'content-type') ?? 'application/octet-stream'
      const mime = contentType.split(';')[0]?.trim() || 'application/octet-stream'
      return { mime, base64: response.bodyBase64 ?? '' }
    }
    throw errorFor(response)
  }

  /**
   * Subscribe to a host's live events. The ticket is issued per connection and
   * the socket itself is pinned to the paired certificate.
   */
  async openEventSocket(hostId: string, handlers: SocketHandlers): Promise<() => void> {
    if (this.activeUrl === null) {
      await this.connect()
    }
    const baseUrl = this.activeUrl
    if (baseUrl === null) throw new HostUnreachableError()
    const ticket = await this.request<{ ticket: string }>('/m/v1/ws-tickets', {
      method: 'POST',
      body: { purpose: 'events', hostId },
    })
    if (typeof ticket.ticket !== 'string' || ticket.ticket === '') {
      throw new ApiRequestError(500, 'invalid_response', 'Desktop did not issue a socket ticket.')
    }
    const socketBase = baseUrl.replace(/^https:/u, 'wss:').replace(/^http:/u, 'ws:')
    const url = `${socketBase}/m/v1/hosts/${encodeURIComponent(hostId)}/events?ticket=${encodeURIComponent(ticket.ticket)}`
    return this.transport.openSocket({ url, fingerprint: this.host.fingerprint }, handlers)
  }

  private async send(
    baseUrl: string,
    token: string,
    path: string,
    options: RequestOptions,
  ): Promise<RawResponse> {
    const method = options.method ?? 'GET'
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
    }
    let body: string | undefined
    let bodyBase64: string | undefined
    if (options.bodyBase64 !== undefined) {
      headers['content-type'] = options.contentType ?? 'application/octet-stream'
      bodyBase64 = options.bodyBase64
    } else if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
    const response = await this.transport.request({
      url: `${baseUrl}${path}`,
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      ...(bodyBase64 === undefined ? {} : { bodyBase64 }),
      ...(options.responseEncoding === undefined ? {} : { responseEncoding: options.responseEncoding }),
      fingerprint: this.host.fingerprint,
      timeoutMs: options.timeoutMs ?? 20000,
    })
    return response
  }

  private candidateUrls(): string[] {
    const urls = this.host.endpoints.map((endpoint) => endpoint.url)
    if (this.activeUrl === null) return Array.from(new Set(urls))
    return Array.from(new Set([this.activeUrl, ...urls]))
  }

  private async requireToken(): Promise<string> {
    const token = await this.tokenProvider()
    if (token === null || token === '') {
      throw new ApiRequestError(401, 'missing_token', 'This host needs to be paired again.')
    }
    return token
  }
}
