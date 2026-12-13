import type { RpcError } from './types'

export const ErrorCodes = {
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unsupportedProtocol: -32000,
  unsupportedHarness: -32001,
  unsupportedCapability: -32002,
  sessionNotFound: -32003,
  sessionExists: -32004,
  turnNotFound: -32005,
  providerExit: -32006,
  providerAuth: -32007,
  providerVersion: -32008,
  cancelled: -32009,
  bridgeShuttingDown: -32010,
} as const

export class BridgeError extends Error {
  readonly code: number
  readonly data?: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    this.data = data
  }

  toRpcError(): RpcError {
    return this.data === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, data: this.data }
  }
}

export function invalidParams(message: string, data?: unknown): BridgeError {
  return new BridgeError(ErrorCodes.invalidParams, message, data)
}

export function internalError(message: string, data?: unknown): BridgeError {
  return new BridgeError(ErrorCodes.internal, message, data)
}
