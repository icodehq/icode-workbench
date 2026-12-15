/** Stable synthetic origin key for one desktop HTML preview document. */
export function previewOriginKey(hostId: string, worktreeId: string, path: string): string {
  const input = `${hostId}\u0000${worktreeId}\u0000${path}`
  let hash = 0xcbf29ce484222325n
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index))
    hash = BigInt.asUintN(64, hash * 0x100000001b3n)
  }
  return `p${hash.toString(16).padStart(16, '0')}`
}

export interface DesktopPreviewBinding {
  url?: string
  bindingId?: string
  error?: string
}

export interface DesktopPreviewBridge {
  enabled: true
  partition: string
  bind: (originKey: string, grantUrl: string) => Promise<DesktopPreviewBinding | null>
  unbind: (originKey: string, bindingId: string) => void
}

interface ShellPreviewBridge {
  enabled?: boolean
  partition?: unknown
  bind?: unknown
  unbind?: unknown
}

/** Native desktop preview capabilities when the embedded runtime is available. */
export function desktopPreviewBridge(): DesktopPreviewBridge | null {
  if (typeof window === 'undefined') return null
  const shell = (window as unknown as {
    icodeShell?: { preview?: ShellPreviewBridge }
  }).icodeShell
  const preview = shell?.preview
  if (
    !preview ||
    preview.enabled !== true ||
    typeof preview.partition !== 'string' ||
    preview.partition === '' ||
    typeof preview.bind !== 'function' ||
    typeof preview.unbind !== 'function'
  ) {
    return null
  }
  return {
    enabled: true,
    partition: preview.partition,
    bind: preview.bind as DesktopPreviewBridge['bind'],
    unbind: preview.unbind as DesktopPreviewBridge['unbind'],
  }
}
