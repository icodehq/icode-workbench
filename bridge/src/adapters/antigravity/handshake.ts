import { BridgeError, ErrorCodes } from '../../protocol/errors'
import { AcpRpcError } from './acp-client'

export const ANTIGRAVITY_MIN_VERSION = '1.5.5'
export const ANTIGRAVITY_AGENT_NAME = 'Antigravity ACP Server'
export const ANTIGRAVITY_AUTH_MESSAGE =
  'Antigravity CLI is not signed in. Run `agy login` on the host, then try again.'

/** The ACP initialize request iCode sends; fs/terminal capabilities stay off. */
export const ANTIGRAVITY_INITIALIZE_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  },
} as const

const AUTH_REQUIRED = /(?:authentication required|please sign in|not signed in|sign in required|login required)/i

export interface AntigravityHandshake {
  agentName: string
  agentVersion: string
  loadSession: boolean
  resume: boolean
  close: boolean
  systemPromptAppend: boolean
  authMethods: string[]
}

/**
 * Validates the `initialize` result. Every requirement here is a real feature
 * dependency: resume needs `session/resume`, instructions need agy's system
 * prompt append hook, and the catalog/launch assumptions are only verified for
 * agy 1.5.5+.
 */
export function parseAntigravityInitialize(result: unknown): AntigravityHandshake {
  if (!isRecord(result)) {
    throw new BridgeError(
      ErrorCodes.providerVersion,
      'Antigravity ACP server returned an invalid initialize response',
    )
  }
  if (result['protocolVersion'] !== 1) {
    throw new BridgeError(
      ErrorCodes.unsupportedProtocol,
      `Unsupported Antigravity ACP protocol version ${String(result['protocolVersion'])}; expected 1`,
    )
  }
  const agentInfo = isRecord(result['agentInfo']) ? result['agentInfo'] : {}
  const agentName = typeof agentInfo['name'] === 'string' ? agentInfo['name'] : ''
  if (agentName !== ANTIGRAVITY_AGENT_NAME) {
    throw new BridgeError(
      ErrorCodes.providerVersion,
      `Unexpected ACP agent "${agentName || 'unknown'}"; expected ${ANTIGRAVITY_AGENT_NAME}`,
    )
  }
  const agentVersion = typeof agentInfo['version'] === 'string' ? agentInfo['version'].trim() : ''
  const parsedVersion = parseVersion(agentVersion)
  if (parsedVersion === null) {
    throw new BridgeError(
      ErrorCodes.providerVersion,
      `Antigravity CLI reported an invalid version "${agentVersion}"; run \`agy update\``,
    )
  }
  if (compareVersions(parsedVersion, parseVersion(ANTIGRAVITY_MIN_VERSION)!) < 0) {
    throw new BridgeError(
      ErrorCodes.providerVersion,
      `Antigravity CLI too old; run \`agy update\` (need ${ANTIGRAVITY_MIN_VERSION} or newer, found ${agentVersion})`,
    )
  }

  const capabilities = isRecord(result['agentCapabilities']) ? result['agentCapabilities'] : {}
  const loadSession = capabilities['loadSession'] === true
  if (!loadSession) {
    throw new BridgeError(
      ErrorCodes.providerVersion,
      `Antigravity CLI too old; run \`agy update\` (session loading is not supported, found ${agentVersion})`,
    )
  }
  const sessionCapabilities = isRecord(capabilities['sessionCapabilities'])
    ? capabilities['sessionCapabilities']
    : {}
  const resume = hasCapability(sessionCapabilities['resume'])
  if (!resume) {
    throw new BridgeError(
      ErrorCodes.providerVersion,
      `Antigravity CLI too old; run \`agy update\` (session resume is not supported, found ${agentVersion})`,
    )
  }
  const close = hasCapability(sessionCapabilities['close'])
  const meta = isRecord(capabilities['_meta']) ? capabilities['_meta'] : {}
  const antigravity = isRecord(meta['antigravity']) ? meta['antigravity'] : {}
  const systemPrompt = isRecord(antigravity['systemPrompt']) ? antigravity['systemPrompt'] : {}
  if (systemPrompt['append'] !== true) {
    throw new BridgeError(
      ErrorCodes.providerVersion,
      `Antigravity CLI too old; run \`agy update\` (system prompt instructions are not supported, found ${agentVersion})`,
    )
  }
  const authMethods = Array.isArray(result['authMethods'])
    ? result['authMethods'].flatMap((method) => {
        if (!isRecord(method) || typeof method['id'] !== 'string') return []
        return [method['id']]
      })
    : []
  return {
    agentName,
    agentVersion,
    loadSession,
    resume,
    close,
    systemPromptAppend: true,
    authMethods,
  }
}

export function isAntigravityAuthError(error: unknown): boolean {
  return error instanceof AcpRpcError && error.code === -32000 && AUTH_REQUIRED.test(error.message)
}

export function toAntigravityBridgeError(error: unknown): BridgeError {
  if (error instanceof BridgeError) return error
  if (isAntigravityAuthError(error)) {
    const rpc = error as AcpRpcError
    return new BridgeError(ErrorCodes.providerAuth, ANTIGRAVITY_AUTH_MESSAGE, {
      acpCode: rpc.code,
      acpMessage: rpc.message,
    })
  }
  if (error instanceof AcpRpcError) {
    return new BridgeError(ErrorCodes.providerExit, acpErrorText(error), {
      acpCode: error.code,
      ...(error.data === undefined ? {} : { acpData: error.data }),
    })
  }
  return new BridgeError(
    ErrorCodes.providerExit,
    error instanceof Error ? error.message : String(error),
  )
}

/** A readable single-line failure for an ACP JSON-RPC error. */
export function acpErrorText(error: AcpRpcError): string {
  const message = error.message.trim() || 'Antigravity ACP request failed'
  const detail = errorDetailWords(error.data)
  if (detail === undefined || detail === message) return message
  return `${message}: ${detail}`
}

function errorDetailWords(data: unknown): string | undefined {
  if (typeof data === 'string') {
    const value = data.trim()
    return value === '' ? undefined : value
  }
  if (isRecord(data)) {
    for (const key of ['message', 'details', 'detail', 'error']) {
      const value = data[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
  }
  return undefined
}

type Version = readonly [number, number, number]

function parseVersion(value: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/.exec(value.trim())
  if (match === null) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null
  }
  return [major, minor, patch]
}

function compareVersions(left: Version, right: Version): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

function hasCapability(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
