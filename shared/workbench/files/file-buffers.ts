import { useSyncExternalStore } from 'react'
import { ApiError } from '@shared/client/api/client'
import { readFile, statFile, writeFile } from '@shared/client/api/files'
import {
  MAX_IMAGE_PREVIEW_BYTES,
  imageKindForPath,
  isRasterImageKind,
} from '@shared/client/image-kinds'
import { isPdfPath } from '@shared/client/pdf-kinds'
import { OFFICE_PREVIEW_MAX_BYTES, officeKindForPath } from '@shared/client/office-kinds'
import { isMediaPath } from '@shared/client/media-kinds'
import { translate as tr } from '@shared/i18n'

export type FileDiskState = 'current' | 'changed' | 'deleted'
export type FileLoadState = 'loading' | 'ready' | 'failed'

export interface FileBuffer {
  hostId: string
  repoId: string
  worktreeId: string
  path: string
  text: string
  savedText: string
  original: string | null
  etag: string | null
  disk: FileDiskState
  load: FileLoadState
  failure: string | null
  saving: boolean
  size: number
  binary: boolean
  tooLarge: boolean
  conflict: { currentEtag?: string; missing: boolean } | null
}

export type SaveOutcome =
  | { kind: 'saved'; etag?: string }
  | { kind: 'conflict'; currentEtag?: string; missing: boolean }
  | { kind: 'error'; message: string }
  | { kind: 'clean' }

export function bufferKey(
  hostId: string,
  repoId: string,
  worktreeId: string,
  path: string,
): string {
  return `${hostId}\u0000${repoId}\u0000${worktreeId}\u0000${path}`
}

export function isBufferDirty(buffer: FileBuffer | undefined): boolean {
  return buffer !== undefined && buffer.load === 'ready' && buffer.text !== buffer.savedText
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message : fallback
}

function conflictFrom(cause: unknown): { currentEtag?: string; missing: boolean } | null {
  if (!(cause instanceof ApiError) || cause.code !== 'changed_on_disk') return null
  const current = cause.details?.currentEtag
  const missing = cause.details?.missing
  return {
    currentEtag: typeof current === 'string' && current.length > 0 ? current : undefined,
    missing: missing === true,
  }
}

/** Raster, PDF, Office, and media previews keep metadata only in the buffer. */
function isStatOnlyPreview(path: string): boolean {
  return (
    isPdfPath(path) ||
    officeKindForPath(path) !== null ||
    isMediaPath(path) ||
    isRasterImageKind(imageKindForPath(path))
  )
}

function previewTooLarge(path: string, size: number): boolean {
  if (officeKindForPath(path) !== null) return size > OFFICE_PREVIEW_MAX_BYTES
  if (isPdfPath(path) || isMediaPath(path)) return false
  return size > MAX_IMAGE_PREVIEW_BYTES
}

class FileBufferStore {
  private buffers = new Map<string, FileBuffer>()
  private listeners = new Set<() => void>()
  private version = 0
  private sequences = new Map<string, number>()
  private reconciling = false

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getVersion = (): number => this.version

  get(key: string): FileBuffer | undefined {
    return this.buffers.get(key)
  }

  keys(): string[] {
    return [...this.buffers.keys()]
  }

  snapshot(): Record<string, FileBuffer> {
    return Object.fromEntries(this.buffers)
  }

  restore(snapshot: Record<string, FileBuffer>): void {
    for (const [key, buffer] of Object.entries(snapshot)) {
      this.buffers.set(key, buffer)
    }
    this.emit()
  }

  hasDirty(): boolean {
    for (const buffer of this.buffers.values()) {
      if (isBufferDirty(buffer)) return true
    }
    return false
  }

  /** Test hook: drop every buffer and in-flight sequence. */
  resetForTests(): void {
    this.buffers.clear()
    this.sequences.clear()
    this.emit()
  }

  totalCharacters(): number {
    let total = 0
    for (const buffer of this.buffers.values()) total += buffer.text.length
    return total
  }

  has(key: string): boolean {
    return this.buffers.has(key)
  }

  ensure(
    hostId: string,
    repoId: string,
    worktreeId: string,
    path: string,
  ): FileBuffer {
    const key = bufferKey(hostId, repoId, worktreeId, path)
    const existing = this.buffers.get(key)
    if (existing !== undefined) return existing
    const buffer: FileBuffer = {
      hostId, repoId, worktreeId, path,
      text: '', savedText: '', original: null, etag: null,
      disk: 'current', load: 'loading', failure: null, saving: false,
      size: 0, binary: false, tooLarge: false, conflict: null,
    }
    this.buffers.set(key, buffer)
    this.emit()
    return buffer
  }

  update(key: string, patch: Partial<FileBuffer>): void {
    const existing = this.buffers.get(key)
    if (existing === undefined) return
    this.buffers.set(key, { ...existing, ...patch })
    this.emit()
  }

  updateText(key: string, text: string): void {
    const existing = this.buffers.get(key)
    if (existing === undefined || existing.load !== 'ready') return
    if (existing.text === text) return
    this.buffers.set(key, { ...existing, text })
    this.emit()
  }

  remove(key: string): void {
    if (!this.buffers.delete(key)) return
    this.sequenced(key)
    this.emit()
  }

  /** Moves an open buffer with a rename, keeping its text and ETag. */
  rename(hostId: string, repoId: string, worktreeId: string, from: string, to: string): void {
    const oldKey = bufferKey(hostId, repoId, worktreeId, from)
    const buffer = this.buffers.get(oldKey)
    if (buffer === undefined) return
    this.buffers.delete(oldKey)
    this.sequenced(oldKey)
    const newKey = bufferKey(hostId, repoId, worktreeId, to)
    this.buffers.set(newKey, { ...buffer, path: to })
    this.emit()
  }

  /** Drops buffers for paths that were deleted or moved outside the tree. */
  removeUnder(hostId: string, repoId: string, worktreeId: string, paths: string[]): void {
    if (paths.length === 0) return
    let changed = false
    for (const [key, buffer] of [...this.buffers]) {
      if (buffer.hostId !== hostId || buffer.repoId !== repoId || buffer.worktreeId !== worktreeId) {
        continue
      }
      if (!paths.some((path) => buffer.path === path || buffer.path.startsWith(`${path}/`))) {
        continue
      }
      this.buffers.delete(key)
      this.sequenced(key)
      changed = true
    }
    if (changed) this.emit()
  }

  async load(
    hostId: string,
    repoId: string,
    worktreeId: string,
    path: string,
    options: { force?: boolean } = {},
  ): Promise<FileBuffer> {
    const key = bufferKey(hostId, repoId, worktreeId, path)
    const existing = this.buffers.get(key)
    const statOnly = isStatOnlyPreview(path)
    if (existing !== undefined && !options.force &&
      (existing.load === 'loading' || (existing.load === 'ready' && !statOnly))) {
      return existing
    }
    if (existing === undefined) {
      this.ensure(hostId, repoId, worktreeId, path)
    }
    const request = this.nextSequence(key)
    if (existing !== undefined && existing.load === 'ready' && statOnly) {
      // Restored tabs hold metadata only; re-stat in place so a preview never
      // mounts with a stale size/ETag after the app was closed.
      try {
        const stat = await statFile(hostId, worktreeId, path)
        if (request !== this.sequences.get(key)) return this.buffers.get(key) ?? this.ensure(hostId, repoId, worktreeId, path)
        this.update(key, {
          etag: stat.etag ?? null,
          size: stat.size,
          disk: 'current',
          tooLarge: previewTooLarge(path, stat.size),
        })
      } catch (cause) {
        if (request === this.sequences.get(key) &&
          cause instanceof ApiError && cause.code === 'path_not_found') {
          this.update(key, { disk: 'deleted' })
        }
      }
      return this.buffers.get(key) ?? this.ensure(hostId, repoId, worktreeId, path)
    }
    this.update(key, {
      load: 'loading',
      failure: null,
      conflict: null,
      hostId,
      repoId,
      worktreeId,
      path,
    })
    try {
      if (statOnly) {
        const stat = await statFile(hostId, worktreeId, path)
        if (request !== this.sequences.get(key)) return this.buffers.get(key) ?? this.ensure(hostId, repoId, worktreeId, path)
        this.update(key, {
          text: '',
          savedText: '',
          etag: stat.etag ?? null,
          original: null,
          disk: 'current',
          load: 'ready',
          failure: null,
          saving: false,
          size: stat.size,
          binary: true,
          // PDFs stream ranges and Office has its own cap; raster is capped here.
          tooLarge: previewTooLarge(path, stat.size),
        })
      } else {
        const content = await readFile(hostId, worktreeId, path)
        if (request !== this.sequences.get(key)) return this.buffers.get(key) ?? this.ensure(hostId, repoId, worktreeId, path)
        this.update(key, {
          text: content.data ?? '',
          savedText: content.data ?? '',
          etag: content.etag ?? null,
          original: null,
          disk: 'current',
          load: 'ready',
          failure: null,
          saving: false,
          size: content.size,
          binary: content.binary,
          tooLarge: content.tooLarge,
        })
      }
    } catch (cause) {
      if (request !== this.sequences.get(key)) return this.buffers.get(key) ?? this.ensure(hostId, repoId, worktreeId, path)
      this.update(key, {
        load: 'failed',
        failure: errorText(cause, tr('Unable to read this file.')),
        saving: false,
      })
    }
    return this.buffers.get(key) ?? this.ensure(hostId, repoId, worktreeId, path)
  }

  async save(key: string, expectedEtag?: string | null): Promise<SaveOutcome> {
    const buffer = this.buffers.get(key)
    if (buffer === undefined || buffer.load !== 'ready' || buffer.binary || buffer.tooLarge) {
      return { kind: 'error', message: tr('This file is not editable.') }
    }
    const expected = expectedEtag === undefined ? buffer.etag : expectedEtag
    if (expected === undefined || expected === null) {
      // A loaded text buffer always has an ETag; a null ETag means the file
      // disappeared, so fall back to an explicit create/overwrite retry.
      return {
        kind: 'conflict',
        missing: true,
      }
    }
    if (buffer.text === buffer.savedText && expectedEtag === undefined) {
      return { kind: 'clean' }
    }
    this.update(key, { saving: true })
    try {
      const result = await writeFile(buffer.hostId, buffer.worktreeId, {
        path: buffer.path,
        data: buffer.text,
        expectedEtag: expected,
      })
      this.update(key, {
        savedText: buffer.text,
        etag: result.etag ?? null,
        disk: 'current',
        saving: false,
        conflict: null,
      })
      return { kind: 'saved', etag: result.etag }
    } catch (cause) {
      const conflict = conflictFrom(cause)
      if (conflict !== null) {
        this.update(key, { saving: false, conflict })
        return { kind: 'conflict', ...conflict }
      }
      this.update(key, { saving: false, conflict: null })
      return { kind: 'error', message: errorText(cause, tr('Unable to save this file.')) }
    }
  }

  async saveAll(): Promise<{ failedKey?: string; message?: string }> {
    for (const [key, buffer] of this.buffers) {
      if (!isBufferDirty(buffer)) continue
      const outcome = await this.save(key)
      if (outcome.kind === 'conflict') return { failedKey: key }
      if (outcome.kind === 'error') return { failedKey: key, message: outcome.message }
    }
    return {}
  }

  /**
   * Reconciles open buffers after a watch batch or poll tick. Clean buffers
   * reload silently; dirty buffers are marked changed instead of clobbered.
   * Supplying `paths` limits the work to buffers under those changed paths.
   */
  async reconcile(
    hostId: string,
    repoId: string,
    worktreeId: string,
    options: { paths?: readonly string[] } = {},
  ): Promise<void> {
    if (this.reconciling) return
    this.reconciling = true
    const changedPaths = options.paths
    try {
      const entries = [...this.buffers.entries()].filter(([, buffer]) => {
        if (
          buffer.hostId !== hostId || buffer.repoId !== repoId ||
          buffer.worktreeId !== worktreeId || buffer.load !== 'ready' ||
          !(isStatOnlyPreview(buffer.path) || (!buffer.binary && !buffer.tooLarge))
        ) {
          return false
        }
        if (changedPaths === undefined) return true
        return changedPaths.some((path) =>
          path === '' || buffer.path === path || buffer.path.startsWith(`${path}/`))
      })
      await Promise.all(entries.map(async ([key, buffer]) => {
        try {
          const stat = await statFile(hostId, worktreeId, buffer.path)
          if (isStatOnlyPreview(buffer.path)) {
            const tooLarge = previewTooLarge(buffer.path, stat.size)
            if (stat.etag !== buffer.etag || stat.size !== buffer.size || buffer.tooLarge !== tooLarge) {
              this.update(key, {
                etag: stat.etag ?? null,
                size: stat.size,
                tooLarge,
                disk: 'current',
                failure: null,
              })
            } else if (buffer.disk !== 'current') {
              this.update(key, { disk: 'current' })
            }
            return
          }
          if (stat.etag !== undefined && stat.etag === buffer.etag) {
            if (buffer.disk !== 'current') this.update(key, { disk: 'current' })
            return
          }
          if (buffer.text !== buffer.savedText) {
            this.update(key, { disk: 'changed' })
            return
          }
          const content = await readFile(hostId, worktreeId, buffer.path)
          const latest = this.buffers.get(key)
          if (latest === undefined) return
          if (latest.text !== latest.savedText) {
            this.update(key, { disk: 'changed' })
            return
          }
          this.update(key, {
            text: content.data ?? '',
            savedText: content.data ?? '',
            etag: content.etag ?? null,
            disk: 'current',
            failure: null,
            size: content.size,
            binary: content.binary,
            tooLarge: content.tooLarge,
          })
        } catch (cause) {
          if (cause instanceof ApiError && cause.code === 'path_not_found') {
            this.update(key, { disk: 'deleted' })
          }
        }
      }))
    } finally {
      this.reconciling = false
    }
  }

  /** Adopt the current disk ETag without replacing the dirty buffer. */
  async keepMine(key: string): Promise<SaveOutcome> {
    const buffer = this.buffers.get(key)
    if (buffer === undefined) return { kind: 'error', message: tr('This file is not open.') }
    try {
      const stat = await statFile(buffer.hostId, buffer.worktreeId, buffer.path)
      this.update(key, { etag: stat.etag ?? null, disk: 'current' })
      return { kind: 'saved', etag: stat.etag }
    } catch (cause) {
      const conflict = conflictFrom(cause)
      if (conflict !== null) return { kind: 'conflict', ...conflict }
      return { kind: 'error', message: errorText(cause, tr('Unable to stat this file.')) }
    }
  }

  /** Retries with an unconditional write (the conflict dialog's Overwrite). */
  async overwrite(key: string): Promise<SaveOutcome> {
    const buffer = this.buffers.get(key)
    if (buffer === undefined) return { kind: 'error', message: tr('This file is not open.') }
    this.update(key, { saving: true })
    try {
      const result = await writeFile(buffer.hostId, buffer.worktreeId, {
        path: buffer.path,
        data: buffer.text,
      })
      this.update(key, {
        savedText: buffer.text,
        etag: result.etag ?? null,
        disk: 'current',
        saving: false,
        conflict: null,
      })
      return { kind: 'saved', etag: result.etag }
    } catch (cause) {
      this.update(key, { saving: false })
      return { kind: 'error', message: errorText(cause, tr('Unable to save this file.')) }
    }
  }

  /** Recreates a file that disappeared on disk (expectedEtag null). */
  async recreate(key: string): Promise<SaveOutcome> {
    const buffer = this.buffers.get(key)
    if (buffer === undefined) return { kind: 'error', message: tr('This file is not open.') }
    this.update(key, { saving: true })
    try {
      const result = await writeFile(buffer.hostId, buffer.worktreeId, {
        path: buffer.path,
        data: buffer.text,
        expectedEtag: null,
      })
      this.update(key, {
        savedText: buffer.text,
        etag: result.etag ?? null,
        disk: 'current',
        saving: false,
        conflict: null,
      })
      return { kind: 'saved', etag: result.etag }
    } catch (cause) {
      this.update(key, { saving: false })
      return { kind: 'error', message: errorText(cause, tr('Unable to recreate this file.')) }
    }
  }

  /** Replaces the buffer with the current disk text (the conflict dialog's Reload). */
  async reload(key: string): Promise<SaveOutcome> {
    const buffer = this.buffers.get(key)
    if (buffer === undefined) return { kind: 'error', message: tr('This file is not open.') }
    const request = this.nextSequence(key)
    try {
      if (isStatOnlyPreview(buffer.path)) {
        const stat = await statFile(buffer.hostId, buffer.worktreeId, buffer.path)
        if (request !== this.sequences.get(key)) return { kind: 'clean' }
        this.update(key, {
          text: '',
          savedText: '',
          etag: stat.etag ?? null,
          disk: 'current',
          load: 'ready',
          failure: null,
          saving: false,
          size: stat.size,
          binary: true,
          tooLarge: previewTooLarge(buffer.path, stat.size),
          conflict: null,
        })
        return { kind: 'saved', etag: stat.etag }
      }
      const content = await readFile(buffer.hostId, buffer.worktreeId, buffer.path)
      if (request !== this.sequences.get(key)) return { kind: 'clean' }
      this.update(key, {
        text: content.data ?? '',
        savedText: content.data ?? '',
        etag: content.etag ?? null,
        disk: 'current',
        load: 'ready',
        failure: null,
        saving: false,
        size: content.size,
        binary: content.binary,
        tooLarge: content.tooLarge,
        conflict: null,
      })
      return { kind: 'saved', etag: content.etag }
    } catch (cause) {
      return { kind: 'error', message: errorText(cause, tr('Unable to reload this file.')) }
    }
  }

  private nextSequence(key: string): number {
    const next = (this.sequences.get(key) ?? 0) + 1
    this.sequences.set(key, next)
    return next
  }

  private sequenced(key: string): void {
    this.nextSequence(key)
  }

  private emit(): void {
    this.version += 1
    for (const listener of this.listeners) listener()
  }
}

export const fileBuffers = new FileBufferStore()

export function useFileBuffer(key: string): FileBuffer | undefined {
  useSyncExternalStore(fileBuffers.subscribe, fileBuffers.getVersion, fileBuffers.getVersion)
  return fileBuffers.get(key)
}

export function useFileBufferVersion(): number {
  return useSyncExternalStore(fileBuffers.subscribe, fileBuffers.getVersion, fileBuffers.getVersion)
}
