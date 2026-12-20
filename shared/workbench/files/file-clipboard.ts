import { useCallback, useSyncExternalStore } from 'react'

/**
 * Files clipboard state shared by FileTree instances plus the optional desktop
 * bridge for system file-manager clipboard formats.
 */

export type FileClipboardMode = 'copy' | 'cut'
export type NativeClipboardOperation = 'copy' | 'cut'

export interface FileClipboardState {
  hostId: string
  repoId: string
  worktreeId: string
  paths: string[]
  mode: FileClipboardMode
  /** Signature of the OS file list when this internal copy was made; null means none. */
  nativeSignature: string | null
}

export interface NativeClipboardImportEntry {
  id: string
  parentId: string | null
  name: string
  kind: 'file' | 'directory'
  size: number
}

export interface NativeClipboardImportSnapshot {
  sessionId: string
  operation: NativeClipboardOperation
  signature: string
  entries: NativeClipboardImportEntry[]
  problems: string[]
}

export type NativeClipboardSnapshotResult =
  | { ok: true; snapshot: NativeClipboardImportSnapshot | null }
  | { ok: false; error: string }

export interface NativeClipboardWriteRequest {
  paths: string[]
}

export interface NativeClipboardWriteResult {
  ok: boolean
  reason?: string
  signature?: string
}

export interface NativeClipboardBridge {
  readFileListSignature: () => Promise<string | null>
  readFileImportSnapshot: () => Promise<NativeClipboardSnapshotResult>
  readFileImportChunk: (
    sessionId: string,
    entryId: string,
    offset: number,
    length: number,
  ) => Promise<Uint8Array>
  releaseFileImport: (sessionId: string) => Promise<void>
  writeFiles: (request: NativeClipboardWriteRequest) => Promise<NativeClipboardWriteResult>
}

class FileClipboardStore {
  private state: FileClipboardState | null = null
  private readonly listeners = new Set<() => void>()

  get(): FileClipboardState | null {
    return this.state
  }

  set(next: FileClipboardState): void {
    this.state = next
    this.emit()
  }

  clear(): void {
    if (this.state === null) return
    this.state = null
    this.emit()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

export const fileClipboardStore = new FileClipboardStore()

export function useFileClipboard(): FileClipboardState | null {
  const subscribe = useCallback((listener: () => void) => fileClipboardStore.subscribe(listener), [])
  const getSnapshot = useCallback(() => fileClipboardStore.get(), [])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function asBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'Buffer' &&
    Array.isArray((value as { data?: unknown }).data)
  ) {
    return Uint8Array.from((value as { data: number[] }).data)
  }
  return new Uint8Array(0)
}

type ShellClipboardApi = {
  readFileListSignature?: () => Promise<string | null>
  readFileImportSnapshot?: () => Promise<NativeClipboardSnapshotResult>
  readFileImportChunk?: (request: {
    sessionId: string
    entryId: string
    offset: number
    length: number
  }) => Promise<unknown>
  releaseFileImport?: (sessionId: string) => Promise<unknown>
  writeFiles?: (request: NativeClipboardWriteRequest) => Promise<NativeClipboardWriteResult>
}

/** Desktop-native files clipboard bridge; absent in browsers and older shells. */
export function nativeFileClipboard(): NativeClipboardBridge | null {
  if (typeof window === 'undefined') return null
  const clipboard = (window as unknown as {
    icodeShell?: { clipboard?: ShellClipboardApi }
  }).icodeShell?.clipboard
  if (clipboard === undefined) return null
  const {
    readFileListSignature,
    readFileImportSnapshot,
    readFileImportChunk,
    releaseFileImport,
    writeFiles,
  } = clipboard
  if (
    typeof readFileListSignature !== 'function' ||
    typeof readFileImportSnapshot !== 'function' ||
    typeof readFileImportChunk !== 'function' ||
    typeof releaseFileImport !== 'function' ||
    typeof writeFiles !== 'function'
  ) {
    return null
  }
  return {
    readFileListSignature: () => readFileListSignature.call(clipboard),
    readFileImportSnapshot: () => readFileImportSnapshot.call(clipboard),
    readFileImportChunk: async (sessionId, entryId, offset, length) => {
      const value = await readFileImportChunk.call(clipboard, {
        sessionId,
        entryId,
        offset,
        length,
      })
      return asBytes(value)
    },
    releaseFileImport: async (sessionId) => {
      await releaseFileImport.call(clipboard, sessionId)
    },
    writeFiles: (request) => writeFiles.call(clipboard, request),
  }
}
