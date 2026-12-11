import { fileDownloadPath } from './api/files'

export interface FileActionRequest {
  hostId: string
  worktreeId: string
  path: string
  fileName?: string
}

export interface FileActionResult {
  ok: boolean
  reason?: string
}

interface DesktopFilesBridge {
  openExternal?: (request: FileActionRequest) => Promise<FileActionResult>
  saveCopy?: (request: FileActionRequest) => Promise<FileActionResult>
}

function desktopFilesBridge(): DesktopFilesBridge | null {
  if (typeof window === 'undefined') return null
  const shell = (window as unknown as {
    icodeShell?: { files?: DesktopFilesBridge }
  }).icodeShell
  return shell?.files ?? null
}

/** True when the desktop shell can save/open through the main process. */
export function desktopFileActionsAvailable(): boolean {
  return desktopFilesBridge() !== null
}

/** Downloads that are safe to hand to the OS default app. */
const OPENABLE_EXTENSIONS = new Set([
  // Documents
  'pdf', 'doc', 'docx', 'docm', 'dotx', 'dotm', 'xls', 'xlsx', 'xlsm', 'xlsb',
  'ods', 'ppt', 'pptx', 'pptm', 'ppsx', 'ppsm', 'potx', 'potm', 'rtf', 'txt',
  'md', 'csv', 'tsv', 'odt', 'odp',
  // Images
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg', 'tif',
  'tiff',
  // Audio / video
  'mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus', 'mp4', 'm4v',
  'mov', 'webm',
  // Archives and fonts
  'zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'jar',
  'ttf', 'otf', 'woff', 'woff2', 'ttc',
])

function extensionOf(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 || dot === base.length - 1 ? '' : base.slice(dot + 1).toLowerCase()
}

/** Executables and scripts are never auto-opened; they can only be saved. */
export function canOpenExternally(path: string): boolean {
  return OPENABLE_EXTENSIONS.has(extensionOf(path))
}

export function fileNameOf(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  return base === '' ? 'download' : base
}

/** Trigger a browser download through the authenticated API. */
export function triggerFileDownload(request: FileActionRequest): void {
  if (typeof document === 'undefined') return
  const anchor = document.createElement('a')
  anchor.href = fileDownloadPath(request.hostId, request.worktreeId, request.path)
  anchor.download = request.fileName ?? fileNameOf(request.path)
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

export async function openFileExternally(request: FileActionRequest): Promise<FileActionResult> {
  const bridge = desktopFilesBridge()
  if (bridge?.openExternal !== undefined) {
    try {
      const result = await bridge.openExternal(request)
      if (result.ok || result.reason === 'cancelled') return result
    } catch {
      // Fall back to a browser download below.
    }
  }
  triggerFileDownload(request)
  return { ok: true }
}

export async function saveFileCopy(request: FileActionRequest): Promise<FileActionResult> {
  const bridge = desktopFilesBridge()
  if (bridge?.saveCopy !== undefined) {
    try {
      const result = await bridge.saveCopy(request)
      if (result.ok || result.reason === 'cancelled') return result
    } catch {
      // Fall back to a browser download below.
    }
  }
  triggerFileDownload(request)
  return { ok: true }
}
