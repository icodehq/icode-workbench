import type { HostClient } from '../transport/host-client'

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
  tab: ShellTab
  platform?: string
}

export interface ShellKeyEvent {
  id: number
  data: string
}

export interface ShellViewProps {
  client: HostClient
  config: ShellConfig
  keyEvent?: ShellKeyEvent
  onError?: (message: string) => void
}

const SHELL_ORIGIN = 'https://shell.local'

function parsePath(rawPath: string): URL | null {
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return null
  let url: URL
  try {
    url = new URL(rawPath, SHELL_ORIGIN)
  } catch {
    return null
  }
  if (url.origin !== SHELL_ORIGIN) return null
  if (url.pathname.startsWith('/v1/')) {
    url.pathname = `/m/v1/${url.pathname.slice(4)}`
  }
  if (!url.pathname.startsWith('/m/v1/')) return null
  return url
}

/** Normalize a shell path to `/m/v1/...` or return null when blocked. */
export function normalizeShellPath(rawPath: string): string | null {
  const url = parsePath(rawPath)
  return url === null ? null : `${url.pathname}${url.search}`
}

function worktreeBase(config: Pick<ShellConfig, 'hostId' | 'worktreeId'>): string {
  return `/m/v1/hosts/${encodeURIComponent(config.hostId)}/worktrees/${encodeURIComponent(config.worktreeId)}`
}

const READ_ONLY_GET = new Set(['files', 'file-index', 'file', 'file/preview', 'file/media'])
const READ_ONLY_POST = new Set([
  'files/search',
  'files/stat',
  'git/status',
  'git/diff',
  'git/log',
  'git/fileAtRevision',
  'git/blame',
])

/** Requests the shell may make. Everything else stays on the native side. */
export function isAllowedShellRequest(
  method: string,
  rawPath: string,
  config: Pick<ShellConfig, 'hostId' | 'worktreeId'>,
): boolean {
  const url = parsePath(rawPath)
  if (url === null) return false
  const upper = method.toUpperCase()
  if (upper === 'POST' && url.pathname === '/m/v1/ws-tickets') return true
  const base = `${worktreeBase(config)}/`
  if (!url.pathname.startsWith(base)) return false
  const suffix = url.pathname.slice(base.length)
  if (upper === 'GET') return READ_ONLY_GET.has(suffix)
  if (upper === 'POST') return READ_ONLY_POST.has(suffix)
  return false
}

/** Only the session's own terminal socket may be opened by the shell. */
export function isAllowedShellSocket(
  rawPath: string,
  config: Pick<ShellConfig, 'hostId' | 'sessionId'>,
): boolean {
  const url = parsePath(rawPath)
  if (url === null) return false
  const expected = `/m/v1/hosts/${encodeURIComponent(config.hostId)}/sessions/${encodeURIComponent(config.sessionId)}/terminal`
  if (url.pathname !== expected) return false
  return (url.searchParams.get('ticket') ?? '') !== ''
}

/** The shell's ws-ticket request is limited to the active session terminal. */
export function isAllowedShellTicketBody(
  body: string | undefined,
  config: Pick<ShellConfig, 'hostId' | 'sessionId'>,
): boolean {
  if (body === undefined) return false
  try {
    const parsed = JSON.parse(body) as {
      purpose?: unknown
      hostId?: unknown
      sessionId?: unknown
    }
    return parsed.purpose === 'terminal'
      && parsed.hostId === config.hostId
      && parsed.sessionId === config.sessionId
  } catch {
    return false
  }
}

function scriptSafeJSON(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029')
}

/** Embed the shell config into the single-file HTML before it renders. */
export function injectShellConfig(html: string, config: ShellConfig): string {
  const script = `<script>window.__ICODE_SHELL_CONFIG__=${scriptSafeJSON(config)};</script>`
  const head = html.indexOf('<head>')
  if (head >= 0) {
    return `${html.slice(0, head + 6)}${script}${html.slice(head + 6)}`
  }
  const htmlTag = html.indexOf('<html')
  if (htmlTag >= 0) {
    const end = html.indexOf('>', htmlTag)
    if (end >= 0) return `${html.slice(0, end + 1)}${script}${html.slice(end + 1)}`
  }
  return `${script}${html}`
}

/** Query string used by the web-preview iframe fallback. */
export function buildShellQuery(config: ShellConfig): string {
  const query = new URLSearchParams({
    hostId: config.hostId,
    sessionId: config.sessionId,
    worktreeId: config.worktreeId,
    title: config.title,
    harness: config.harness,
    repoName: config.repoName,
    branch: config.branch,
    theme: config.theme,
    tab: config.tab,
  })
  if (config.platform !== undefined) query.set('platform', config.platform)
  if (config.worktreePath !== undefined && config.worktreePath !== '') {
    query.set('worktreePath', config.worktreePath)
  }
  if (config.sessionCwd !== undefined && config.sessionCwd !== '') {
    query.set('sessionCwd', config.sessionCwd)
  }
  return query.toString()
}
