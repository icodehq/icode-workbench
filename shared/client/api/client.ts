import { apiPath } from './base'
import { csrfToken } from './csrf'

export const AUTH_EXPIRED_EVENT = 'icode:auth-expired'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string
  readonly details?: Record<string, unknown>

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.requestId = requestId
    this.details = details
  }
}

export interface RequestOptions {
  method?: string
  body?: unknown
  rawBody?: Blob
  headers?: Record<string, string>
  signal?: AbortSignal
  skipAuthEvent?: boolean
  skipCSRF?: boolean
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const headers = new Headers(options.headers)
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }
  if (options.rawBody !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', options.rawBody.type || 'application/octet-stream')
  }
  if (!options.skipCSRF && !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) {
    const csrf = csrfToken()
    if (csrf) {
      headers.set('X-CSRF-Token', csrf)
    }
  }
  const response = await fetch(apiPath(path), {
    method,
    headers,
    credentials: 'same-origin',
    signal: options.signal,
    body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  })
  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  if (!response.ok) {
    const errorPayload = (payload as {
      error?: {
        code?: string
        message?: string
        requestId?: string
        details?: Record<string, unknown>
      }
    } | null)?.error
    const error = new ApiError(
      response.status,
      errorPayload?.code ?? 'request_failed',
      errorPayload?.message ?? response.statusText,
      errorPayload?.requestId,
      errorPayload?.details,
    )
    if (response.status === 401 && errorPayload?.code === 'unauthorized' && !options.skipAuthEvent) {
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT))
    }
    throw error
  }
  return payload as T
}
