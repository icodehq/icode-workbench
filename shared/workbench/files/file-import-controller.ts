import { ApiError } from '@shared/client/api/client'
import {
  abortFileUpload,
  beginFileUpload,
  completeFileUpload,
  createFile,
  listFiles,
  removeFiles,
  statFile,
  trashFiles,
  uploadFileChunk,
} from '@shared/client/api/files'
import { parentPathOf } from '@shared/workbench/files/file-paths'
import type {
  NativeClipboardImportEntry,
  NativeClipboardImportSnapshot,
} from '@shared/workbench/files/file-clipboard'
import {
  collectDropItems,
  ImportCancelledError,
  ImportLimitError,
  IMPORT_CONCURRENCY,
  UPLOAD_CHUNK_BYTES,
  type DropSnapshot,
  type ImportNode,
  type ImportPlan,
} from '@shared/workbench/files/file-import'

export type ImportPhase =
  | 'preparing'
  | 'uploading'
  | 'cancelling'
  | 'rolling-back'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'undone'

export interface ImportFileFailure {
  path: string
  error: string
}

export interface ImportJobView {
  id: string
  hostId: string
  repoId: string
  worktreeId: string
  destination: string
  phase: ImportPhase
  totalFiles: number
  completedFiles: number
  failedFiles: number
  failed: ImportFileFailure[]
  issues: string[]
  totalBytes: number
  uploadedBytes: number
  progress: number
  renamedCount: number
  importedTopLevel: string[]
  error: string | null
  errorCode: string | null
  canCancel: boolean
  canRetry: boolean
  canUndo: boolean
  createdAt: number
}

export interface StartDropInput {
  hostId: string
  repoId: string
  worktreeId: string
  destination: string
  snapshot: DropSnapshot
}

export interface StartClipboardInput {
  hostId: string
  repoId: string
  worktreeId: string
  destination: string
  snapshot: NativeClipboardImportSnapshot
  readChunk: (
    sessionId: string,
    entryId: string,
    offset: number,
    length: number,
  ) => Promise<Uint8Array>
  release: (sessionId: string) => Promise<void>
}

type ImportFileSource =
  | { kind: 'file'; file: File }
  | { kind: 'native-path'; entryId: string }

interface InternalTask {
  relativePath: string
  directory: string
  name: string
  source: ImportFileSource
  size: number
  uploaded: number
  status: 'pending' | 'uploading' | 'done' | 'failed'
  targetPath?: string
  renamed?: boolean
  error?: string
}

interface InternalJob {
  id: string
  hostId: string
  repoId: string
  worktreeId: string
  destination: string
  phase: ImportPhase
  createdAt: number
  abort: AbortController | null
  running: boolean
  planReady: boolean
  cancelRequested: boolean
  cancelHandled: boolean
  undoing: boolean
  tasks: InternalTask[]
  directories: string[]
  ensuredDirs: Set<string>
  blockedDirs: Map<string, string>
  createdDirs: string[]
  createdFiles: Array<{ path: string; size: number }>
  failed: ImportFileFailure[]
  issues: string[]
  planProblems: string[]
  error: string | null
  errorCode: string | null
  totalFiles: number
  totalBytes: number
  uploadedBytes: number
  completedFiles: number
  renamedCount: number
  activeUploads: Set<string>
  clipboardSessionId: string | null
  clipboardReadChunk: StartClipboardInput['readChunk'] | null
  clipboardRelease: StartClipboardInput['release'] | null
  view: ImportJobView
}

const ACTIVE_PHASES: ReadonlySet<ImportPhase> = new Set(['preparing', 'uploading'])
// Must match MAX_CLIPBOARD_CHUNK_BYTES in desktop/clipboard-files.cjs.
const NATIVE_CLIPBOARD_CHUNK_BYTES = 4 * 1024 * 1024

function joinPath(directory: string, relative: string): string {
  if (directory === '') return relative
  return relative === '' ? directory : `${directory}/${relative}`
}

function isAbortCause(cause: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return true
  if (cause instanceof ImportCancelledError) return true
  return typeof cause === 'object' && cause !== null &&
    (cause as { name?: string }).name === 'AbortError'
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) return cause.message || fallback
  if (cause instanceof Error && cause.message !== '') return cause.message
  return fallback
}

function isRetryable(cause: unknown): boolean {
  if (cause instanceof ImportCancelledError) return false
  if (cause instanceof ApiError) {
    if (cause.status >= 500) return true
    return cause.code === 'host_timeout' || cause.code === 'host_busy' ||
      cause.code === 'internal' || cause.code === 'request_failed'
  }
  if (typeof cause === 'object' && cause !== null &&
    (cause as { name?: string }).name === 'AbortError') {
    return false
  }
  return true
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.reject(new ImportCancelledError())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new ImportCancelledError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  let next = 0
  const run = async (): Promise<void> => {
    while (!signal.aborted) {
      const index = next
      next += 1
      if (index >= items.length) return
      await worker(items[index] as T)
    }
  }
  const workers: Promise<void>[] = []
  for (let index = 0; index < Math.min(limit, items.length); index += 1) {
    workers.push(run())
  }
  await Promise.all(workers)
}

/**
 * Owns chunked imports across FileTree remounts and worktree switches. Jobs are
 * keyed by host + worktree; FileTree subscribes and renders the relevant strip.
 */
export class FileImportController {
  private jobs = new Map<string, InternalJob>()
  private listeners = new Set<() => void>()
  private version = 0
  private sequence = 0

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getVersion = (): number => this.version

  jobsFor(hostId: string, worktreeId: string): ImportJobView[] {
    const views: ImportJobView[] = []
    for (const job of this.jobs.values()) {
      if (job.hostId === hostId && job.worktreeId === worktreeId) views.push(job.view)
    }
    return views
  }

  jobView(id: string): ImportJobView | null {
    return this.jobs.get(id)?.view ?? null
  }

  private createJob(input: {
    hostId: string
    repoId: string
    worktreeId: string
    destination: string
  }): InternalJob {
    this.sequence += 1
    const id = `import-${this.sequence}`
    const createdAt = Date.now()
    return {
      id,
      hostId: input.hostId,
      repoId: input.repoId,
      worktreeId: input.worktreeId,
      destination: input.destination,
      phase: 'preparing',
      createdAt,
      abort: new AbortController(),
      running: true,
      planReady: false,
      cancelRequested: false,
      cancelHandled: false,
      undoing: false,
      tasks: [],
      directories: [],
      ensuredDirs: new Set([input.destination]),
      blockedDirs: new Map(),
      createdDirs: [],
      createdFiles: [],
      failed: [],
      issues: [],
      planProblems: [],
      error: null,
      errorCode: null,
      totalFiles: 0,
      totalBytes: 0,
      uploadedBytes: 0,
      completedFiles: 0,
      renamedCount: 0,
      activeUploads: new Set(),
      clipboardSessionId: null,
      clipboardReadChunk: null,
      clipboardRelease: null,
      view: {
        id,
        hostId: input.hostId,
        repoId: input.repoId,
        worktreeId: input.worktreeId,
        destination: input.destination,
        phase: 'preparing',
        totalFiles: 0,
        completedFiles: 0,
        failedFiles: 0,
        failed: [],
        issues: [],
        totalBytes: 0,
        uploadedBytes: 0,
        progress: 0,
        renamedCount: 0,
        importedTopLevel: [],
        error: null,
        errorCode: null,
        canCancel: true,
        canRetry: false,
        canUndo: false,
        createdAt,
      },
    }
  }

  /** Start collecting and uploading a dropped selection. Returns the job id. */
  startDrop(input: StartDropInput): string {
    const job = this.createJob(input)
    this.jobs.set(job.id, job)
    this.refreshView(job)
    this.emit()
    void this.prepare(job, input.snapshot)
    return job.id
  }

  /** Start importing files read from the desktop system clipboard. */
  startClipboard(input: StartClipboardInput): string {
    const job = this.createJob(input)
    job.clipboardSessionId = input.snapshot.sessionId
    job.clipboardReadChunk = input.readChunk
    job.clipboardRelease = input.release
    this.jobs.set(job.id, job)
    this.applyClipboardSnapshot(job, input.snapshot)
    this.refreshView(job)
    this.emit()
    void this.run(job)
    return job.id
  }

  cancel(jobId: string): void {
    const job = this.jobs.get(jobId)
    if (job === undefined || job.cancelRequested || !ACTIVE_PHASES.has(job.phase)) return
    job.cancelRequested = true
    job.phase = 'cancelling'
    this.refreshView(job)
    this.emit()
    job.abort?.abort()
  }

  retry(jobId: string): void {
    const job = this.jobs.get(jobId)
    if (job === undefined || job.running || job.undoing) return
    if (job.phase !== 'failed' && job.phase !== 'cancelled') return
    if (!job.planReady || (job.tasks.length === 0 && job.directories.length === 0)) return
    for (const task of job.tasks) {
      if (task.status !== 'failed') continue
      job.uploadedBytes = Math.max(0, job.uploadedBytes - task.uploaded)
      task.uploaded = 0
      task.status = 'pending'
      task.error = undefined
      task.targetPath = undefined
      task.renamed = undefined
    }
    job.failed = []
    job.issues = []
    job.blockedDirs.clear()
    job.error = null
    job.errorCode = null
    job.cancelRequested = false
    job.cancelHandled = false
    job.running = true
    job.phase = 'uploading'
    job.abort = new AbortController()
    this.refreshView(job)
    this.emit()
    void this.run(job)
  }

  dismiss(jobId: string): void {
    const job = this.jobs.get(jobId)
    if (job === undefined) return
    if (job.running || job.undoing || ACTIVE_PHASES.has(job.phase) ||
      job.phase === 'cancelling' || job.phase === 'rolling-back') {
      return
    }
    this.jobs.delete(jobId)
    this.releaseClipboardSession(job)
    this.emit()
  }

  /** Move an import's files to the trash and remove its empty folders. */
  async undo(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId)
    if (job === undefined || job.running || job.undoing) return
    if (job.phase !== 'done' && job.phase !== 'failed') return
    if (job.createdFiles.length === 0) return
    job.undoing = true
    this.refreshView(job)
    this.emit()
    try {
      const paths = [...new Set(job.createdFiles.map((entry) => entry.path))]
      const result = await trashFiles(job.hostId, job.worktreeId, paths, true)
      const failed = result.results.filter((entry) => !entry.ok)
      if (failed.length > 0) {
        job.error = failed[0]?.detail ?? 'Could not undo this import.'
        return
      }
      await this.removeEmptyDirectories(job.hostId, job.worktreeId, job.createdDirs)
      job.createdFiles = []
      job.createdDirs = []
      job.completedFiles = 0
      job.uploadedBytes = 0
      job.failed = []
      job.issues = []
      job.error = null
      job.errorCode = null
      job.phase = 'undone'
    } catch (cause) {
      job.error = errorMessage(cause, 'Could not undo this import.')
    } finally {
      job.undoing = false
      this.refreshView(job)
      this.emit()
    }
  }

  /** Abort active uploads and forget all jobs (used when the shell unmounts). */
  dispose(): void {
    for (const job of this.jobs.values()) {
      job.cancelRequested = true
      job.abort?.abort()
      this.releaseClipboardSession(job)
    }
    this.jobs.clear()
    this.emit()
  }

  private releaseClipboardSession(job: InternalJob): void {
    const sessionId = job.clipboardSessionId
    const release = job.clipboardRelease
    job.clipboardSessionId = null
    job.clipboardReadChunk = null
    job.clipboardRelease = null
    if (sessionId !== null && release !== null) {
      void release(sessionId).catch(() => undefined)
    }
  }

  private async prepare(job: InternalJob, snapshot: DropSnapshot): Promise<void> {
    const signal = job.abort?.signal
    try {
      const plan = await collectDropItems(snapshot, { signal })
      if (signal?.aborted === true || job.cancelRequested) {
        await this.handleCancellation(job)
        return
      }
      if (plan.nodes.length === 0 && plan.problems.length === 0) {
        job.phase = 'failed'
        job.error = 'Nothing to import.'
        job.running = false
        job.abort = null
        this.refreshView(job)
        this.emit()
        return
      }
      this.applyPlan(job, plan)
      await this.run(job)
    } catch (cause) {
      if (isAbortCause(cause, signal) || job.cancelRequested) {
        await this.handleCancellation(job)
        return
      }
      job.phase = 'failed'
      job.running = false
      job.abort = null
      job.error = errorMessage(cause, 'Could not prepare the import.')
      job.errorCode = cause instanceof ImportLimitError ? cause.code : null
      this.refreshView(job)
      this.emit()
    }
  }

  private applyPlan(job: InternalJob, plan: ImportPlan): void {
    const tasks: InternalTask[] = []
    const directories: string[] = []
    const walk = (nodes: ImportNode[], prefix: string): void => {
      for (const node of nodes) {
        const relative = joinPath(prefix, node.name)
        const full = joinPath(job.destination, relative)
        if (node.kind === 'directory') {
          directories.push(full)
          walk(node.children, relative)
        } else {
          tasks.push({
            relativePath: relative,
            directory: parentPathOf(full),
            name: node.name,
            source: { kind: 'file', file: node.file },
            size: node.size,
            uploaded: 0,
            status: 'pending',
          })
        }
      }
    }
    walk(plan.nodes, '')
    job.tasks = tasks
    job.directories = directories
    job.planReady = true
    job.totalFiles = plan.fileCount
    job.totalBytes = plan.totalBytes
    job.planProblems = [...plan.problems]
    job.issues.push(...plan.problems)
  }

  private applyClipboardSnapshot(
    job: InternalJob,
    snapshot: NativeClipboardImportSnapshot,
  ): void {
    const children = new Map<string | null, NativeClipboardImportEntry[]>()
    for (const entry of snapshot.entries) {
      const parentId = entry.parentId ?? null
      const list = children.get(parentId)
      if (list === undefined) children.set(parentId, [entry])
      else list.push(entry)
    }
    const tasks: InternalTask[] = []
    const directories: string[] = []
    let fileCount = 0
    let totalBytes = 0
    const walk = (parentId: string | null, prefix: string, depth: number): void => {
      if (depth > 64) return
      for (const entry of children.get(parentId) ?? []) {
        const relative = joinPath(prefix, entry.name)
        const full = joinPath(job.destination, relative)
        if (entry.kind === 'directory') {
          directories.push(full)
          walk(entry.id, relative, depth + 1)
          continue
        }
        const size = Number.isFinite(entry.size) && entry.size >= 0 ? entry.size : 0
        fileCount += 1
        totalBytes += size
        tasks.push({
          relativePath: relative,
          directory: parentPathOf(full),
          name: entry.name,
          source: { kind: 'native-path', entryId: entry.id },
          size,
          uploaded: 0,
          status: 'pending',
        })
      }
    }
    walk(null, '', 0)
    job.tasks = tasks
    job.directories = directories
    job.planReady = true
    job.totalFiles = fileCount
    job.totalBytes = totalBytes
    job.planProblems = [...snapshot.problems]
    job.issues.push(...snapshot.problems)
  }

  private async run(job: InternalJob): Promise<void> {
    const controller = job.abort ?? new AbortController()
    job.abort = controller
    const signal = controller.signal
    job.running = true
    job.phase = 'uploading'
    this.refreshView(job)
    this.emit()
    try {
      await this.ensureDirectories(job, signal)
      if (signal.aborted) {
        await this.handleCancellation(job)
        return
      }
      const pending = job.tasks.filter((task) => task.status === 'pending')
      await runPool(pending, IMPORT_CONCURRENCY, async (task) => {
        await this.uploadTask(job, task, signal)
      }, signal)
      if (signal.aborted) {
        await this.handleCancellation(job)
        return
      }
      job.running = false
      job.abort = null
      const failed = job.failed.length > 0 || job.issues.length > 0
      job.phase = failed ? 'failed' : 'done'
      job.error = failed
        ? (job.failed[0]?.error ?? job.issues[0] ?? 'Some items could not be imported.')
        : null
      job.errorCode = null
      this.refreshView(job)
      this.emit()
    } catch (cause) {
      if (isAbortCause(cause, signal) || job.cancelRequested) {
        await this.handleCancellation(job)
        return
      }
      job.running = false
      job.abort = null
      job.phase = 'failed'
      job.error = errorMessage(cause, 'Import failed.')
      job.errorCode = null
      this.refreshView(job)
      this.emit()
    }
  }

  private async ensureDirectories(job: InternalJob, signal: AbortSignal): Promise<void> {
    for (const dir of job.directories) {
      if (signal.aborted) return
      if (job.ensuredDirs.has(dir)) continue
      const parent = parentPathOf(dir)
      const blockedParent = job.blockedDirs.get(parent)
      if (blockedParent !== undefined) {
        job.blockedDirs.set(dir, blockedParent)
        continue
      }
      try {
        await createFile(job.hostId, job.worktreeId, dir, 'directory', signal)
        job.ensuredDirs.add(dir)
        job.createdDirs.push(dir)
      } catch (cause) {
        if (signal.aborted || isAbortCause(cause, signal)) return
        if (cause instanceof ApiError && cause.code === 'already_exists') {
          try {
            const stat = await statFile(job.hostId, job.worktreeId, dir, signal)
            if (stat.kind === 'directory') {
              job.ensuredDirs.add(dir)
              continue
            }
            this.blockDirectory(job, dir, 'A file with this name already exists.')
          } catch (statCause) {
            if (signal.aborted || isAbortCause(statCause, signal)) return
            this.blockDirectory(job, dir, errorMessage(statCause, 'Could not check this folder.'))
          }
          continue
        }
        this.blockDirectory(job, dir, errorMessage(cause, 'Could not create this folder.'))
      }
    }
    this.refreshView(job)
    this.emit()
  }

  private blockDirectory(job: InternalJob, dir: string, message: string): void {
    job.blockedDirs.set(dir, message)
    job.issues.push(`${dir}: ${message}`)
  }

  private async uploadTask(
    job: InternalJob,
    task: InternalTask,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return
    const blocked = job.blockedDirs.get(task.directory)
    if (blocked !== undefined) {
      task.status = 'failed'
      task.error = blocked
      job.failed.push({ path: task.relativePath, error: blocked })
      this.refreshView(job)
      this.emit()
      return
    }
    task.status = 'uploading'
    this.refreshView(job)
    this.emit()
    let uploadId: string | undefined
    try {
      const begin = await beginFileUpload(
        job.hostId,
        job.worktreeId,
        { directory: task.directory, name: task.name, size: task.size },
        signal,
      )
      uploadId = begin.uploadId
      job.activeUploads.add(uploadId)
      const requestedChunkSize = begin.chunkSize > 0 ? begin.chunkSize : UPLOAD_CHUNK_BYTES
      const chunkSize = task.source.kind === 'native-path'
        ? Math.min(requestedChunkSize, NATIVE_CLIPBOARD_CHUNK_BYTES)
        : requestedChunkSize
      let offset = 0
      while (offset < task.size) {
        if (signal.aborted) throw new ImportCancelledError()
        const end = Math.min(offset + chunkSize, task.size)
        const chunk = await this.readTaskChunk(job, task, offset, end, signal)
        const response = await this.uploadChunkWithRetry(
          job,
          uploadId,
          offset,
          chunk,
          signal,
        )
        if (response.received > task.size || response.received < offset) {
          throw new Error('The host reported an unexpected upload offset.')
        }
        const received = Math.max(end, response.received)
        const delta = received - task.uploaded
        if (delta > 0) {
          task.uploaded = received
          job.uploadedBytes += delta
          this.refreshView(job)
          this.emit()
        }
        offset = received
      }
      const result = await this.completeWithRetry(job, uploadId, signal)
      job.activeUploads.delete(uploadId)
      uploadId = undefined
      task.targetPath = result.path
      task.renamed = result.renamed
      job.createdFiles.push({ path: result.path, size: result.size })
      job.completedFiles += 1
      if (result.renamed) job.renamedCount += 1
      if (signal.aborted) throw new ImportCancelledError()
      task.status = 'done'
      this.refreshView(job)
      this.emit()
    } catch (cause) {
      if (uploadId !== undefined) {
        job.activeUploads.delete(uploadId)
        await this.abortSession(job, uploadId)
      }
      if (isAbortCause(cause, signal) || job.cancelRequested) return
      task.status = 'failed'
      task.error = errorMessage(cause, 'Upload failed.')
      job.failed.push({ path: task.relativePath, error: task.error })
      this.refreshView(job)
      this.emit()
    }
  }

  private async readTaskChunk(
    job: InternalJob,
    task: InternalTask,
    start: number,
    end: number,
    signal: AbortSignal,
  ): Promise<Blob> {
    if (task.source.kind === 'file') return task.source.file.slice(start, end)
    if (job.clipboardSessionId === null || job.clipboardReadChunk === null) {
      throw new Error('The clipboard file is no longer available.')
    }
    const bytes = await job.clipboardReadChunk(
      job.clipboardSessionId,
      task.source.entryId,
      start,
      end - start,
    )
    if (signal.aborted) throw new ImportCancelledError()
    if (bytes.byteLength === 0 && start < task.size) {
      throw new Error('The clipboard file changed before it could be copied.')
    }
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return new Blob([copy.buffer])
  }

  private async uploadChunkWithRetry(
    job: InternalJob,
    uploadId: string,
    offset: number,
    chunk: Blob,
    signal: AbortSignal,
  ): Promise<{ received: number }> {
    let attempt = 0
    while (true) {
      try {
        return await uploadFileChunk(job.hostId, job.worktreeId, uploadId, offset, chunk, signal)
      } catch (cause) {
        if (isAbortCause(cause, signal)) throw new ImportCancelledError()
        if (!isRetryable(cause) || attempt >= 2) throw cause
        attempt += 1
        await delay(200 * attempt, signal)
      }
    }
  }

  private async completeWithRetry(
    job: InternalJob,
    uploadId: string,
    signal: AbortSignal,
  ): Promise<{ path: string; renamed: boolean; size: number }> {
    let attempt = 0
    while (true) {
      try {
        return await completeFileUpload(job.hostId, job.worktreeId, uploadId, signal)
      } catch (cause) {
        if (isAbortCause(cause, signal)) throw new ImportCancelledError()
        if (!isRetryable(cause) || attempt >= 1) throw cause
        attempt += 1
        await delay(200 * attempt, signal)
      }
    }
  }

  private async abortSession(job: InternalJob, uploadId: string): Promise<void> {
    try {
      await abortFileUpload(job.hostId, job.worktreeId, uploadId)
    } catch {
      // The host expires abandoned sessions on its own.
    }
  }

  private async handleCancellation(job: InternalJob): Promise<void> {
    if (job.cancelHandled) return
    job.cancelHandled = true
    job.phase = 'rolling-back'
    this.refreshView(job)
    this.emit()
    const uploads = [...job.activeUploads]
    job.activeUploads.clear()
    await Promise.all(uploads.map((uploadId) => this.abortSession(job, uploadId)))
    await this.rollback(job)
    job.createdFiles = []
    job.createdDirs = []
    job.uploadedBytes = 0
    job.completedFiles = 0
    job.renamedCount = 0
    job.failed = []
    job.issues = []
    job.blockedDirs.clear()
    job.ensuredDirs = new Set([job.destination])
    for (const task of job.tasks) {
      task.status = 'pending'
      task.uploaded = 0
      task.error = undefined
      task.targetPath = undefined
      task.renamed = undefined
    }
    job.phase = 'cancelled'
    job.error = null
    job.errorCode = null
    job.cancelRequested = false
    job.cancelHandled = false
    job.running = false
    job.abort = null
    this.refreshView(job)
    this.emit()
  }

  private async rollback(job: InternalJob): Promise<void> {
    const paths = [...new Set(job.createdFiles.map((entry) => entry.path))]
    for (let index = 0; index < paths.length; index += 2000) {
      try {
        await removeFiles(job.hostId, job.worktreeId, paths.slice(index, index + 2000), true)
      } catch {
        // Cancellation is best effort; host errors must not block the reset.
      }
    }
    await this.removeEmptyDirectories(job.hostId, job.worktreeId, job.createdDirs)
  }

  private async removeEmptyDirectories(
    hostId: string,
    worktreeId: string,
    directories: string[],
  ): Promise<void> {
    const depth = (path: string): number => path.split('/').length
    const ordered = [...new Set(directories)].sort(
      (left, right) => depth(right) - depth(left) || right.localeCompare(left),
    )
    for (const dir of ordered) {
      try {
        const listing = await listFiles(hostId, worktreeId, dir, {
          hideIgnored: false,
          hideDotfiles: false,
          limit: 1,
        })
        if (listing.entries.length > 0) continue
        await removeFiles(hostId, worktreeId, [dir], true)
      } catch {
        // A missing or non-empty folder is left alone.
      }
    }
  }

  private refreshView(job: InternalJob): void {
    const imported = new Set<string>()
    const addTopLevel = (path: string): void => {
      if (path === job.destination) return
      if (job.destination === '') {
        const slash = path.indexOf('/')
        imported.add(slash === -1 ? path : path.slice(0, slash))
        return
      }
      const prefix = `${job.destination}/`
      if (!path.startsWith(prefix)) return
      const rest = path.slice(prefix.length)
      const slash = rest.indexOf('/')
      imported.add(slash === -1 ? path : `${job.destination}/${rest.slice(0, slash)}`)
    }
    for (const file of job.createdFiles) addTopLevel(file.path)
    for (const dir of job.createdDirs) addTopLevel(dir)
    let progress: number
    if (job.phase === 'done') {
      progress = 1
    } else if (job.totalBytes > 0) {
      progress = job.uploadedBytes / job.totalBytes
    } else if (job.totalFiles > 0) {
      progress = job.completedFiles / job.totalFiles
    } else {
      progress = 0
    }
    const failedCount = job.failed.length + job.issues.length
    const hasRetryable = job.tasks.some((task) =>
      task.status === 'failed' || task.status === 'pending') || job.blockedDirs.size > 0
    job.view = {
      id: job.id,
      hostId: job.hostId,
      repoId: job.repoId,
      worktreeId: job.worktreeId,
      destination: job.destination,
      phase: job.phase,
      totalFiles: job.totalFiles,
      completedFiles: job.completedFiles,
      failedFiles: failedCount,
      failed: job.failed.map((entry) => ({ ...entry })),
      issues: [...job.issues],
      totalBytes: job.totalBytes,
      uploadedBytes: job.uploadedBytes,
      progress: Math.max(0, Math.min(1, progress)),
      renamedCount: job.renamedCount,
      importedTopLevel: [...imported],
      error: job.error,
      errorCode: job.errorCode,
      canCancel: ACTIVE_PHASES.has(job.phase) && !job.cancelRequested,
      canRetry: (job.phase === 'failed' || job.phase === 'cancelled') &&
        job.planReady && !job.running && !job.undoing &&
        (hasRetryable || job.phase === 'cancelled') &&
        (job.tasks.length > 0 || job.directories.length > 0),
      canUndo: job.createdFiles.length > 0 && !job.running && !job.undoing &&
        (job.phase === 'done' || job.phase === 'failed'),
      createdAt: job.createdAt,
    }
  }

  private emit(): void {
    this.version += 1
    for (const listener of this.listeners) listener()
  }
}
