/**
 * OS drag-and-drop import planning. The pure traversal helpers accept a
 * snapshot captured synchronously in the drop event and return a bounded tree
 * of File objects before any upload request starts.
 */

export const UPLOAD_CHUNK_BYTES = 1 << 20
export const MAX_UPLOAD_FILE_BYTES = 4 * 1024 ** 3
export const MAX_IMPORT_FILES = 1000
export const MAX_IMPORT_BYTES = 8 * 1024 ** 3
export const IMPORT_CONCURRENCY = 2
const MAX_IMPORT_DEPTH = 64
const MAX_IMPORT_NODES = 5000

export class ImportCancelledError extends Error {
  constructor() {
    super('Import cancelled')
    this.name = 'ImportCancelledError'
  }
}

export type ImportLimitCode =
  | 'too_many_files'
  | 'too_many_items'
  | 'file_too_large'
  | 'too_large'

export class ImportLimitError extends Error {
  readonly code: ImportLimitCode

  constructor(code: ImportLimitCode, message: string) {
    super(message)
    this.name = 'ImportLimitError'
    this.code = code
  }
}

export interface ImportFileNode {
  kind: 'file'
  name: string
  file: File
  size: number
}

export interface ImportDirectoryNode {
  kind: 'directory'
  name: string
  children: ImportNode[]
}

export type ImportNode = ImportFileNode | ImportDirectoryNode

export interface ImportPlan {
  nodes: ImportNode[]
  fileCount: number
  totalBytes: number
  problems: string[]
}

export interface DropSnapshot {
  entries: unknown[]
  files: File[]
}

interface EntryLike {
  name: string
  isFile: boolean
  isDirectory: boolean
  file?: (success: (file: File) => void, error?: (error: unknown) => void) => void
  createReader?: () => DirectoryReaderLike
}

interface DirectoryReaderLike {
  readEntries: (success: (entries: EntryLike[]) => void, error?: (error: unknown) => void) => void
}

/** Capture entries synchronously while the DataTransfer is still active. */
export function snapshotDrop(dataTransfer: DataTransfer): DropSnapshot {
  const entries: unknown[] = []
  const items = dataTransfer.items
  if (items !== undefined && items !== null) {
    for (const item of Array.from(items)) {
      if (item.kind !== 'file') continue
      const getter = (item as DataTransferItem & { webkitGetAsEntry?: () => unknown })
        .webkitGetAsEntry
      if (typeof getter !== 'function') continue
      try {
        const entry = getter.call(item)
        if (entry !== null && entry !== undefined) entries.push(entry)
      } catch {
        // Fall back to dataTransfer.files when one item cannot be resolved.
      }
    }
  }
  const files = dataTransfer.files === undefined || dataTransfer.files === null
    ? []
    : Array.from(dataTransfer.files)
  return { entries, files }
}

export interface CollectOptions {
  signal?: AbortSignal
  maxFiles?: number
  maxBytes?: number
  maxFileBytes?: number
}

interface TraverseState {
  fileCount: number
  totalBytes: number
  nodeCount: number
  problems: string[]
  maxFiles: number
  maxBytes: number
  maxFileBytes: number
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw new ImportCancelledError()
}

function raceSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) {
    // Swallow a late rejection from the underlying callback promise.
    void promise.catch(() => undefined)
    return Promise.reject(new ImportCancelledError())
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new ImportCancelledError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (cause: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(cause)
      },
    )
  })
}

function asEntry(value: unknown): EntryLike | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.name !== 'string') return null
  if (candidate.isFile === true && typeof candidate.file === 'function') {
    return candidate as unknown as EntryLike
  }
  if (candidate.isDirectory === true && typeof candidate.createReader === 'function') {
    return candidate as unknown as EntryLike
  }
  return null
}

function addFileNode(state: TraverseState, name: string, file: File): ImportFileNode {
  const size = file.size
  if (size > state.maxFileBytes) {
    throw new ImportLimitError(
      'file_too_large',
      `${name} is larger than ${formatBytes(state.maxFileBytes)}.`,
    )
  }
  state.fileCount += 1
  if (state.fileCount > state.maxFiles) {
    throw new ImportLimitError(
      'too_many_files',
      `Too many files to import. The limit is ${state.maxFiles.toLocaleString()} files.`,
    )
  }
  state.totalBytes += size
  if (state.totalBytes > state.maxBytes) {
    throw new ImportLimitError(
      'too_large',
      `The selection is larger than ${formatBytes(state.maxBytes)}.`,
    )
  }
  return { kind: 'file', name, file, size }
}

function countNode(state: TraverseState): void {
  state.nodeCount += 1
  if (state.nodeCount > MAX_IMPORT_NODES) {
    throw new ImportLimitError(
      'too_many_items',
      'Too many items to import. Try dropping a smaller selection.',
    )
  }
}

async function readFileEntry(
  entry: EntryLike,
  signal?: AbortSignal,
): Promise<File> {
  checkAborted(signal)
  const reader = entry.file
  if (reader === undefined) throw new Error('File entry is unavailable')
  const file = await raceSignal(
    new Promise<File>((resolve, reject) => {
      reader(
        (value) => resolve(value),
        (cause) => reject(cause instanceof Error ? cause : new Error('Could not read file')),
      )
    }),
    signal,
  )
  checkAborted(signal)
  return file
}

async function readAllEntries(
  reader: DirectoryReaderLike,
  signal?: AbortSignal,
): Promise<EntryLike[]> {
  const all: EntryLike[] = []
  while (true) {
    checkAborted(signal)
    const batch = await raceSignal(
      new Promise<EntryLike[]>((resolve, reject) => {
        reader.readEntries(
          (entries) => resolve(Array.isArray(entries) ? entries : []),
          (cause) => reject(cause instanceof Error ? cause : new Error('Could not read folder')),
        )
      }),
      signal,
    )
    if (batch.length === 0) return all
    all.push(...batch)
    if (all.length > MAX_IMPORT_NODES) {
      throw new ImportLimitError(
        'too_many_items',
        'Too many items to import. Try dropping a smaller selection.',
      )
    }
  }
}

async function traverseEntry(
  value: unknown,
  state: TraverseState,
  depth: number,
  signal?: AbortSignal,
): Promise<ImportNode | null> {
  checkAborted(signal)
  const entry = asEntry(value)
  if (entry === null) {
    state.problems.push('Skipped an unsupported item.')
    return null
  }
  if (depth > MAX_IMPORT_DEPTH) {
    state.problems.push(`${entry.name}: folder nesting is too deep.`)
    return null
  }
  if (entry.isFile) {
    countNode(state)
    try {
      const file = await readFileEntry(entry, signal)
      const name = entry.name || file.name || 'file'
      return addFileNode(state, name, file)
    } catch (cause) {
      if (cause instanceof ImportCancelledError) throw cause
      if (cause instanceof ImportLimitError) throw cause
      state.problems.push(`${entry.name}: could not read file.`)
      return null
    }
  }
  if (entry.isDirectory) {
    countNode(state)
    const name = entry.name || 'folder'
    let childrenRaw: EntryLike[] = []
    try {
      const reader = entry.createReader
      if (reader === undefined) throw new Error('Folder entry is unavailable')
      childrenRaw = await readAllEntries(reader.call(entry), signal)
    } catch (cause) {
      if (cause instanceof ImportCancelledError) throw cause
      if (cause instanceof ImportLimitError) throw cause
      state.problems.push(`${name}: could not read folder.`)
      return { kind: 'directory', name, children: [] }
    }
    const children: ImportNode[] = []
    for (const child of childrenRaw) {
      checkAborted(signal)
      const node = await traverseEntry(child, state, depth + 1, signal)
      if (node !== null) children.push(node)
    }
    return { kind: 'directory', name, children }
  }
  state.problems.push(`${entry.name}: unsupported item.`)
  return null
}

/**
 * Resolve a drop snapshot into a bounded import tree. Limits are checked while
 * traversing so an oversized selection fails before anything is created.
 */
export async function collectDropItems(
  snapshot: DropSnapshot,
  options: CollectOptions = {},
): Promise<ImportPlan> {
  const signal = options.signal
  const state: TraverseState = {
    fileCount: 0,
    totalBytes: 0,
    nodeCount: 0,
    problems: [],
    maxFiles: options.maxFiles ?? MAX_IMPORT_FILES,
    maxBytes: options.maxBytes ?? MAX_IMPORT_BYTES,
    maxFileBytes: options.maxFileBytes ?? MAX_UPLOAD_FILE_BYTES,
  }
  const nodes: ImportNode[] = []
  if (snapshot.entries.length > 0) {
    for (const entry of snapshot.entries) {
      checkAborted(signal)
      const node = await traverseEntry(entry, state, 0, signal)
      if (node !== null) nodes.push(node)
    }
  } else {
    for (const file of snapshot.files) {
      checkAborted(signal)
      countNode(state)
      nodes.push(addFileNode(state, file.name || 'file', file))
    }
  }
  return {
    nodes,
    fileCount: state.fileCount,
    totalBytes: state.totalBytes,
    problems: state.problems,
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) {
    const value = bytes / 1024 ** 3
    return `${Number.isInteger(value) ? value : value.toFixed(1)} GB`
  }
  if (bytes >= 1024 ** 2) {
    const value = bytes / 1024 ** 2
    return `${Number.isInteger(value) ? value : value.toFixed(1)} MB`
  }
  return `${bytes.toLocaleString()} bytes`
}
