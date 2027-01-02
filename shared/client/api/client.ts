import { apiPath } from './base'
import { csrfToken } from './csrf'

export const AUTH_EXPIRED_EVENT = 'icode:auth-expired'

export const RUNTIME_UNAVAILABLE_MESSAGE =
  'Local runtime is unavailable. Restart iCode to reconnect.'

const RETRYABLE_STATUSES = new Set([502, 503, 504])
const RETRY_DELAYS_MS = [300, 700]
const MAX_ATTEMPTS = 3

function fallbackError(status: number): { code: string; message: string } {
  if (status === 502 || status === 503) {
    return { code: 'runtime_unavailable', message: RUNTIME_UNAVAILABLE_MESSAGE }
  }
  if (status === 504) {
    return { code: 'gateway_timeout', message: RUNTIME_UNAVAILABLE_MESSAGE }
  }
  return { code: 'request_failed', message: `Request failed (HTTP ${status})` }
}

function abortReason(signal: AbortSignal): unknown {
  const reason = (signal as AbortSignal & { reason?: unknown }).reason
  return reason !== undefined
    ? reason
    : new DOMException('The operation was aborted.', 'AbortError')
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortReason(signal))
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      reject(abortReason(signal as AbortSignal))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string
  readonly details?: Record<string, unknown>
  readonly body?: unknown

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    details?: Record<string, unknown>,
    body?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.requestId = requestId
    this.details = details
    this.body = body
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
  const normalizedMethod = method.toUpperCase()
  const headers = new Headers(options.headers)
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }
  if (options.rawBody !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', options.rawBody.type || 'application/octet-stream')
  }
  if (!options.skipCSRF && !['GET', 'HEAD', 'OPTIONS'].includes(normalizedMethod)) {
    const csrf = csrfToken()
    if (csrf) {
      headers.set('X-CSRF-Token', csrf)
    }
  }
  const body = options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body))
  const idempotent = normalizedMethod === 'GET' || normalizedMethod === 'HEAD'

  for (let attempt = 1; ; attempt += 1) {
    const retryDelay = RETRY_DELAYS_MS[attempt - 1]
    let response: Response
    try {
      response = await fetch(apiPath(path), {
        method,
        headers,
        credentials: 'same-origin',
        signal: options.signal,
        body,
      })
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (idempotent && attempt < MAX_ATTEMPTS && retryDelay !== undefined) {
        await wait(retryDelay, options.signal)
        continue
      }
      throw error
    }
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
      const hasJsonErrorBody = errorPayload !== null && typeof errorPayload === 'object'
      const hasJsonBody = payload !== null
      if (
        idempotent &&
        RETRYABLE_STATUSES.has(response.status) &&
        !hasJsonBody &&
        attempt < MAX_ATTEMPTS &&
        retryDelay !== undefined
      ) {
        if (options.signal?.aborted) throw abortReason(options.signal)
        await wait(retryDelay, options.signal)
        continue
      }
      const fallback = fallbackError(response.status)
      const error = new ApiError(
        response.status,
        errorPayload?.code ?? (hasJsonErrorBody ? 'request_failed' : fallback.code),
        errorPayload?.message ?? (hasJsonErrorBody ? `Request failed (HTTP ${response.status})` : fallback.message),
        errorPayload?.requestId,
        errorPayload?.details,
        payload,
      )
      if (response.status === 401 && errorPayload?.code === 'unauthorized' && !options.skipAuthEvent) {
        window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT))
      }
      throw error
    }
    return payload as T
  }
}
