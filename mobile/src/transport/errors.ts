import type { HttpResponse } from './types'

export class ApiRequestError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId: string | undefined

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    this.code = code
    this.requestId = requestId
  }
}

export class DeviceRevokedError extends ApiRequestError {
  constructor(message = 'This device was revoked on the desktop. Pair again to reconnect.') {
    super(401, 'device_revoked', message)
    this.name = 'DeviceRevokedError'
  }
}

export class HostUnreachableError extends Error {
  constructor(message = 'Could not reach the desktop. Check that iCode is open and both devices are on the same network.') {
    super(message)
    this.name = 'HostUnreachableError'
  }
}

export function parseApiError(response: HttpResponse): ApiRequestError {
  try {
    const parsed = JSON.parse(response.body) as {
      error?: { code?: string; message?: string; requestId?: string }
    }
    const error = parsed.error
    if (error !== undefined) {
      return new ApiRequestError(
        response.status,
        error.code ?? 'request_failed',
        error.message ?? `Request failed (HTTP ${response.status}).`,
        error.requestId,
      )
    }
  } catch {
    // Fall through to a generic HTTP error.
  }
  return new ApiRequestError(response.status, 'request_failed', `Request failed (HTTP ${response.status}).`)
}

export function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message !== '') return cause.message
  return fallback
}
