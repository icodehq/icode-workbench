import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import { MAX_UPLOAD_FILE_BYTES, type DropSnapshot } from './file-import'

const filesApi = vi.hoisted(() => ({
  abortFileUpload: vi.fn(),
  beginFileUpload: vi.fn(),
  completeFileUpload: vi.fn(),
  createFile: vi.fn(),
  listFiles: vi.fn(),
  removeFiles: vi.fn(),
  statFile: vi.fn(),
  trashFiles: vi.fn(),
  uploadFileChunk: vi.fn(),
}))

vi.mock('@shared/client/api/files', () => filesApi)

import { FileImportController } from './file-import-controller'

function fakeFile(name: string, size: number): File {
  return {
    name,
    size,
    slice: (start: number, end: number) => ({
      size: Math.max(0, Math.min(size, end) - start),
    }) as unknown as Blob,
  } as unknown as File
}

interface Entry {
  name: string
  isFile: boolean
  isDirectory: boolean
  file?: (success: (file: File) => void) => void
  createReader?: () => {
    readEntries: (success: (entries: Entry[]) => void) => void
  }
}

function fileEntry(name: string, size: number): Entry {
  const file = fakeFile(name, size)
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (success) => success(file),
  }
}

function directoryEntry(name: string, children: Entry[]): Entry {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let sent = false
      return {
        readEntries: (success) => {
          if (sent) {
            success([])
            return
          }
          sent = true
          success(children)
        },
      }
    },
  }
}

function filesSnapshot(...files: File[]): DropSnapshot {
  return { entries: [], files }
}

function entriesSnapshot(...entries: Entry[]): DropSnapshot {
  return { entries, files: [] }
}

async function waitFor(check: () => boolean, timeout = 1500): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for import state')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function startInput(controller: FileImportController, snapshot: DropSnapshot) {
  return controller.startDrop({
    hostId: 'hst_1',
    repoId: 'repo_1',
    worktreeId: 'wt_1',
    destination: 'dest',
    snapshot,
  })
}

function installHappyApi(): Map<string, { name: string; directory: string; size: number; received: number }> {
  const uploads = new Map<string, { name: string; directory: string; size: number; received: number }>()
  let sequence = 0
  filesApi.beginFileUpload.mockImplementation(async (
    _hostId: string,
    _worktreeId: string,
    input: { directory: string; name: string; size: number },
  ) => {
    sequence += 1
    const uploadId = `u${String(sequence)}`
    uploads.set(uploadId, { ...input, received: 0 })
    return { uploadId, chunkSize: 4 }
  })
  filesApi.uploadFileChunk.mockImplementation(async (
    _hostId: string,
    _worktreeId: string,
    uploadId: string,
    offset: number,
    chunk: Blob,
  ) => {
    const upload = uploads.get(uploadId)
    if (upload === undefined) throw new Error('unknown upload')
    upload.received = offset + chunk.size
    return { received: upload.received }
  })
  filesApi.completeFileUpload.mockImplementation(async (
    _hostId: string,
    _worktreeId: string,
    uploadId: string,
  ) => {
    const upload = uploads.get(uploadId)
    if (upload === undefined) throw new Error('unknown upload')
    return {
      path: upload.directory === '' ? upload.name : `${upload.directory}/${upload.name}`,
      renamed: false,
      size: upload.size,
    }
  })
  return uploads
}

beforeEach(() => {
  vi.clearAllMocks()
  installHappyApi()
  filesApi.abortFileUpload.mockResolvedValue({ ok: true })
  filesApi.createFile.mockImplementation(async (
    _hostId: string,
    _worktreeId: string,
    path: string,
    kind: string,
  ) => ({ path, kind }))
  filesApi.statFile.mockRejectedValue(new ApiError(404, 'path_not_found', 'missing'))
  filesApi.listFiles.mockResolvedValue({ path: '', entries: [], truncated: false, total: 0 })
  filesApi.removeFiles.mockResolvedValue({ results: [] })
  filesApi.trashFiles.mockResolvedValue({ entries: [], results: [{ path: 'dest/a.txt', ok: true }] })
})

describe('FileImportController', () => {
  it('uploads nested files in chunks, creates folders, and reports completion', async () => {
    const controller = new FileImportController()
    const uploads = installHappyApi()
    filesApi.createFile.mockImplementation(async (
      _h: string, _w: string, path: string, kind: string,
    ) => ({ path, kind }))
    const id = startInput(controller, entriesSnapshot(
      directoryEntry('docs', [fileEntry('a.txt', 10)]),
      fileEntry('b.txt', 3),
      fileEntry('empty.txt', 0),
    ))
    await waitFor(() => controller.jobView(id)?.phase === 'done')
    const view = controller.jobView(id)
    expect(view?.completedFiles).toBe(3)
    expect(view?.failedFiles).toBe(0)
    expect(view?.totalBytes).toBe(13)
    expect(view?.uploadedBytes).toBe(13)
    expect(view?.progress).toBe(1)
    expect(view?.importedTopLevel.sort()).toEqual(['dest/b.txt', 'dest/docs', 'dest/empty.txt'])
    expect(view?.canCancel).toBe(false)
    expect(view?.canUndo).toBe(true)
    expect(filesApi.createFile).toHaveBeenCalledWith('hst_1', 'wt_1', 'dest/docs', 'directory', expect.anything())

    const aUpload = [...uploads.entries()].find(([, info]) => info.name === 'a.txt')?.[0]
    const aChunks = filesApi.uploadFileChunk.mock.calls
      .filter((call: unknown[]) => call[2] === aUpload)
      .map((call: unknown[]) => [call[3], (call[4] as { size: number }).size])
    expect(aChunks).toEqual([[0, 4], [4, 4], [8, 2]])
    const emptyUpload = [...uploads.entries()].find(([, info]) => info.name === 'empty.txt')?.[0]
    expect(filesApi.uploadFileChunk.mock.calls.some((call: unknown[]) => call[2] === emptyUpload)).toBe(false)
    expect(filesApi.completeFileUpload).toHaveBeenCalledTimes(3)
  })

  it('counts renamed conflicts and keeps a renamed path', async () => {
    const controller = new FileImportController()
    filesApi.completeFileUpload.mockResolvedValueOnce({
      path: 'dest/a 2.txt',
      renamed: true,
      size: 1,
    })
    const id = startInput(controller, filesSnapshot(fakeFile('a.txt', 1)))
    await waitFor(() => controller.jobView(id)?.phase === 'done')
    const view = controller.jobView(id)
    expect(view?.renamedCount).toBe(1)
    expect(view?.importedTopLevel).toEqual(['dest/a 2.txt'])
  })

  it('isolates failures and retries only failed files', async () => {
    const controller = new FileImportController()
    let failB = true
    const uploads = installHappyApi()
    const complete = filesApi.completeFileUpload.getMockImplementation()
    filesApi.completeFileUpload.mockImplementation(async (hostId: string, worktreeId: string, uploadId: string) => {
      const upload = uploads.get(uploadId)
      if (upload?.name === 'b.txt' && failB) {
        throw new ApiError(500, 'internal', 'disk full')
      }
      return complete?.(hostId, worktreeId, uploadId)
    })
    const id = startInput(controller, filesSnapshot(fakeFile('a.txt', 1), fakeFile('b.txt', 1)))
    await waitFor(() => controller.jobView(id)?.phase === 'failed')
    let view = controller.jobView(id)
    expect(view?.completedFiles).toBe(1)
    expect(view?.failedFiles).toBe(1)
    expect(view?.failed[0]?.path).toBe('b.txt')
    expect(view?.error).toBe('disk full')
    expect(view?.canRetry).toBe(true)
    expect(view?.canUndo).toBe(true)
    const beginCountAfterFailure = filesApi.beginFileUpload.mock.calls.length
    expect(beginCountAfterFailure).toBe(2)
    expect(filesApi.completeFileUpload.mock.calls.length).toBe(3) // b retried once

    failB = false
    controller.retry(id)
    await waitFor(() => controller.jobView(id)?.phase === 'done')
    view = controller.jobView(id)
    expect(view?.completedFiles).toBe(2)
    expect(view?.failedFiles).toBe(0)
    expect(view?.error).toBeNull()
    expect(filesApi.beginFileUpload.mock.calls.length).toBe(beginCountAfterFailure + 1)
    expect(filesApi.uploadFileChunk.mock.calls.filter((call: unknown[]) => {
      const upload = uploads.get(call[2] as string)
      return upload?.name === 'a.txt'
    }).length).toBe(1)
  })

  it('cancels active uploads, rolls back created files and folders, and can retry', async () => {
    const controller = new FileImportController()
    let sequence = 0
    let hangingChunkSignal: AbortSignal | undefined
    const firstRun = new Map<string, { name: string; directory: string; size: number }>()
    filesApi.beginFileUpload.mockImplementation(async (
      _h: string, _w: string, input: { directory: string; name: string; size: number },
    ) => {
      sequence += 1
      const uploadId = `u${String(sequence)}`
      firstRun.set(uploadId, input)
      return { uploadId, chunkSize: 4 }
    })
    filesApi.uploadFileChunk.mockImplementation((
      _h: string, _w: string, uploadId: string, offset: number, chunk: Blob, signal?: AbortSignal,
    ) => {
      const info = firstRun.get(uploadId)
      if (info?.name === 'two.txt') {
        hangingChunkSignal = signal
        return new Promise((_resolve, reject) => {
          const abort = () => reject(abortError())
          if (signal?.aborted) abort()
          else signal?.addEventListener('abort', abort, { once: true })
        })
      }
      return Promise.resolve({ received: offset + chunk.size })
    })
    filesApi.completeFileUpload.mockImplementation(async (
      _h: string, _w: string, uploadId: string,
    ) => {
      const info = firstRun.get(uploadId)
      if (info === undefined) throw new Error('unknown upload')
      return {
        path: `${info.directory}/${info.name}`,
        renamed: false,
        size: info.size,
      }
    })
    filesApi.listFiles.mockResolvedValue({ path: 'dest/folder', entries: [], truncated: false, total: 0 })
    const id = startInput(controller, entriesSnapshot(
      directoryEntry('folder', [fileEntry('one.txt', 4), fileEntry('two.txt', 4)]),
    ))
    await waitFor(() =>
      controller.jobView(id)?.completedFiles === 1 &&
      hangingChunkSignal !== undefined &&
      hangingChunkSignal.aborted === false)
    controller.cancel(id)
    await waitFor(() => controller.jobView(id)?.phase === 'cancelled')
    const view = controller.jobView(id)
    expect(view?.completedFiles).toBe(0)
    expect(view?.uploadedBytes).toBe(0)
    expect(view?.canRetry).toBe(true)
    expect(filesApi.abortFileUpload).toHaveBeenCalled()
    expect(filesApi.removeFiles).toHaveBeenCalledWith(
      'hst_1', 'wt_1', ['dest/folder/one.txt'], true,
    )
    expect(filesApi.removeFiles).toHaveBeenCalledWith(
      'hst_1', 'wt_1', ['dest/folder'], true,
    )

    // Re-establish a normal upload implementation and retry the same job.
    installHappyApi()
    filesApi.listFiles.mockResolvedValue({ path: '', entries: [], truncated: false, total: 0 })
    controller.retry(id)
    await waitFor(() => controller.jobView(id)?.phase === 'done')
    const retried = controller.jobView(id)
    expect(retried?.completedFiles).toBe(2)
    expect(retried?.canRetry).toBe(false)
  })

  it('rejects oversized drops before uploading and disables retry', async () => {
    const controller = new FileImportController()
    const huge = fakeFile('huge.bin', MAX_UPLOAD_FILE_BYTES + 1)
    const id = startInput(controller, filesSnapshot(huge))
    await waitFor(() => controller.jobView(id)?.phase === 'failed')
    const view = controller.jobView(id)
    expect(view?.errorCode).toBe('file_too_large')
    expect(view?.error).toContain('larger than')
    expect(view?.canRetry).toBe(false)
    expect(filesApi.beginFileUpload).not.toHaveBeenCalled()
  })

  it('rejects an empty drop', async () => {
    const controller = new FileImportController()
    const id = startInput(controller, filesSnapshot())
    await waitFor(() => controller.jobView(id)?.phase === 'failed')
    expect(controller.jobView(id)?.error).toBe('Nothing to import.')
    expect(controller.jobView(id)?.canRetry).toBe(false)
  })

  it('moves completed import files to the trash on undo', async () => {
    const controller = new FileImportController()
    const id = startInput(controller, filesSnapshot(fakeFile('a.txt', 1)))
    await waitFor(() => controller.jobView(id)?.phase === 'done')
    await controller.undo(id)
    expect(filesApi.trashFiles).toHaveBeenCalledWith('hst_1', 'wt_1', ['dest/a.txt'], true)
    const view = controller.jobView(id)
    expect(view?.phase).toBe('undone')
    expect(view?.canUndo).toBe(false)
    expect(view?.completedFiles).toBe(0)
  })

  it('keeps Undo available when the trash fails', async () => {
    const controller = new FileImportController()
    filesApi.trashFiles.mockResolvedValueOnce({
      entries: [],
      results: [{ path: 'dest/a.txt', ok: false, detail: 'denied' }],
    })
    const id = startInput(controller, filesSnapshot(fakeFile('a.txt', 1)))
    await waitFor(() => controller.jobView(id)?.phase === 'done')
    await controller.undo(id)
    const view = controller.jobView(id)
    expect(view?.phase).toBe('done')
    expect(view?.error).toBe('denied')
    expect(view?.canUndo).toBe(true)
  })

  it('uploads files read from the native clipboard and releases the session on dismiss', async () => {
    const controller = new FileImportController()
    const uploads = installHappyApi()
    const contents = new Map([
      ['f1', Buffer.from('hello')],
      ['f2', Buffer.from('world')],
    ])
    const readChunk = vi.fn(async (
      sessionId: string,
      entryId: string,
      offset: number,
      length: number,
    ) => {
      expect(sessionId).toBe('clip-1')
      const source = contents.get(entryId)
      if (source === undefined) throw new Error('unknown entry')
      return new Uint8Array(source.subarray(offset, offset + length))
    })
    const release = vi.fn(async () => undefined)
    const id = controller.startClipboard({
      hostId: 'hst_1',
      repoId: 'repo_1',
      worktreeId: 'wt_1',
      destination: 'dest',
      snapshot: {
        sessionId: 'clip-1',
        operation: 'copy',
        signature: 'clip-signature',
        entries: [
          { id: 'd1', parentId: null, name: 'docs', kind: 'directory', size: 0 },
          { id: 'f1', parentId: 'd1', name: 'a.txt', kind: 'file', size: 5 },
          { id: 'f2', parentId: null, name: 'b.txt', kind: 'file', size: 5 },
        ],
        problems: [],
      },
      readChunk,
      release,
    })
    await waitFor(() => controller.jobView(id)?.phase === 'done')
    const view = controller.jobView(id)
    expect(view?.completedFiles).toBe(2)
    expect(view?.totalBytes).toBe(10)
    expect(view?.uploadedBytes).toBe(10)
    expect(view?.importedTopLevel.sort()).toEqual(['dest/b.txt', 'dest/docs'])
    expect(filesApi.createFile).toHaveBeenCalledWith(
      'hst_1', 'wt_1', 'dest/docs', 'directory', expect.anything(),
    )
    const chunkOffsets = readChunk.mock.calls
      .map((call: unknown[]) => [call[1], call[2], call[3]])
      .sort()
    expect(chunkOffsets).toEqual([
      ['f1', 0, 4],
      ['f1', 4, 1],
      ['f2', 0, 4],
      ['f2', 4, 1],
    ])
    const f1Upload = [...uploads.entries()].find(([, info]) => info.name === 'a.txt')?.[0]
    expect(filesApi.uploadFileChunk.mock.calls
      .filter((call: unknown[]) => call[2] === f1Upload)
      .map((call: unknown[]) => [call[3], (call[4] as { size: number }).size]))
      .toEqual([[0, 4], [4, 1]])
    expect(release).not.toHaveBeenCalled()
    controller.dismiss(id)
    await waitFor(() => release.mock.calls.length === 1)
    expect(release).toHaveBeenCalledWith('clip-1')
  })
})
