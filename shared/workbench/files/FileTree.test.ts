import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const filesApi = vi.hoisted(() => ({
  abortFileUpload: vi.fn(),
  beginFileUpload: vi.fn(),
  completeFileUpload: vi.fn(),
  copyFiles: vi.fn(),
  copyFilePaths: vi.fn(),
  createFile: vi.fn(),
  getFileIndex: vi.fn(),
  listFiles: vi.fn(),
  listTrash: vi.fn(),
  moveFiles: vi.fn(),
  removeFiles: vi.fn(),
  renameFile: vi.fn(),
  restoreTrash: vi.fn(),
  statFile: vi.fn(),
  trashFiles: vi.fn(),
  uploadFileChunk: vi.fn(),
}))
const gitApi = vi.hoisted(() => ({ gitStatus: vi.fn() }))
const iconRenderCounts = vi.hoisted(() => new Map<string, number>())

vi.mock('@shared/client/api/files', () => filesApi)
vi.mock('@shared/client/api/git', () => gitApi)
vi.mock('./FileTypeIcon', async () => {
  const React = await import('react')
  return {
    FileTypeIcon: ({ path, kind }: { path: string; kind: string }) => {
      iconRenderCounts.set(path, (iconRenderCounts.get(path) ?? 0) + 1)
      return React.createElement('span', { 'data-test-icon': path, 'data-kind': kind })
    },
  }
})

import { FileTree, isWithinScope, normalizeScopePath, pruneExpandedPath } from './FileTree'
import { FileImportController } from './file-import-controller'
import { fileClipboardStore, type NativeClipboardBridge } from './file-clipboard'
import type { FileTreeSync } from './file-tree-sync'
import { resetFileTreeCacheForTests } from './file-tree-cache'
import { updateWorkbenchPreferences } from '../preferences'
import { resetWorktreeStatusStore } from '@shared/workbench/worktree-status-store'

let root: Root | null = null
let container: HTMLDivElement | null = null

const emptyStatus = { staged: [], unstaged: [], untracked: [], conflicted: [] }

function file(name: string, path = name) {
  return { name, path, kind: 'file' as const }
}

function directory(name: string, path = name) {
  return { name, path, kind: 'directory' as const }
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15))
  })
}

async function renderTree(props: Partial<Parameters<typeof FileTree>[0]> = {}): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(FileTree, {
      hostId: 'hst_1',
      repoId: 'repo_1',
      worktreeId: 'wt_1',
      rootLabel: 'main',
      onOpenFile: () => undefined,
      ...props,
    }))
  })
  await flush()
  return container
}

interface FakeTransfer {
  types: string[]
  files: File[]
  items: unknown[]
  dropEffect: string
  effectAllowed: string
  setData: (type: string, value: string) => void
  getData: (type: string) => string
  setDragImage?: () => void
}

function fakeTransfer(options: {
  types?: string[]
  files?: File[]
  data?: Record<string, string>
} = {}): FakeTransfer {
  const data = options.data ?? {}
  return {
    types: options.types ?? ['Files'],
    files: options.files ?? [],
    items: [],
    dropEffect: 'none',
    effectAllowed: 'uninitialized',
    setData: (type, value) => { data[type] = value },
    getData: (type) => data[type] ?? '',
  }
}

function dispatchDropEvent(
  target: Element,
  type: 'dragover' | 'drop' | 'dragstart',
  transfer: FakeTransfer,
  init: { clientY?: number; ctrlKey?: boolean } = {},
): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  Object.defineProperty(event, 'clientY', { value: init.clientY ?? 120 })
  Object.defineProperty(event, 'clientX', { value: 120 })
  Object.defineProperty(event, 'ctrlKey', { value: init.ctrlKey ?? false })
  Object.defineProperty(event, 'altKey', { value: false })
  target.dispatchEvent(event)
}

async function waitUntil(check: () => boolean, timeout = 2000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for UI state')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
}

function installFastUploads(options: { renamed?: boolean } = {}): {
  uploads: Map<string, { directory: string; name: string; size: number }>
} {
  const uploads = new Map<string, { directory: string; name: string; size: number }>()
  let sequence = 0
  filesApi.beginFileUpload.mockImplementation(async (
    _hostId: string,
    _worktreeId: string,
    input: { directory: string; name: string; size: number },
  ) => {
    sequence += 1
    const uploadId = `u${String(sequence)}`
    uploads.set(uploadId, input)
    return { uploadId, chunkSize: 1024 }
  })
  filesApi.uploadFileChunk.mockImplementation(async (
    _hostId: string,
    _worktreeId: string,
    uploadId: string,
    offset: number,
    chunk: Blob,
  ) => {
    const info = uploads.get(uploadId)
    if (info === undefined) throw new Error('unknown upload')
    return { received: offset + chunk.size }
  })
  filesApi.completeFileUpload.mockImplementation(async (
    _hostId: string,
    _worktreeId: string,
    uploadId: string,
  ) => {
    const info = uploads.get(uploadId)
    if (info === undefined) throw new Error('unknown upload')
    const name = options.renamed === true
      ? info.name.replace(/(\.[^.]+)?$/u, ' 2$1')
      : info.name
    return {
      path: info.directory === '' ? name : `${info.directory}/${name}`,
      renamed: options.renamed === true,
      size: info.size,
    }
  })
  filesApi.abortFileUpload.mockResolvedValue({ ok: true })
  filesApi.statFile.mockRejectedValue(new Error('not found'))
  return { uploads }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function fakeClipboardBridge(
  overrides: Partial<NativeClipboardBridge> = {},
): NativeClipboardBridge {
  return {
    readFileListSignature: vi.fn(async () => null),
    readFileImportSnapshot: vi.fn(async () => ({ ok: true as const, snapshot: null })),
    readFileImportChunk: vi.fn(async () => new Uint8Array()),
    releaseFileImport: vi.fn(async () => undefined),
    writeFiles: vi.fn(async () => ({ ok: true })),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetWorktreeStatusStore()
  resetFileTreeCacheForTests()
  iconRenderCounts.clear()
  fileClipboardStore.clear()
  updateWorkbenchPreferences({
    compactFolders: true,
    showDotfiles: true,
    showIgnoredFiles: false,
    fileSortOrder: 'name',
    fileSortDirection: 'asc',
  })
  localStorage.clear()
  gitApi.gitStatus.mockResolvedValue(emptyStatus)
  filesApi.listFiles.mockImplementation(async (_hostId: string, _worktreeId: string, path: string) => ({
    path,
    entries: path === ''
      ? [directory('src'), file('README.md')]
      : [],
    truncated: false,
    total: path === '' ? 2 : 0,
  }))
  filesApi.getFileIndex.mockResolvedValue({
    paths: ['README.md', 'src/main.ts', 'src/components/Button.tsx'],
    truncated: false,
    builtAt: 1,
  })
  installFastUploads()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

describe('FileTree', () => {
  it('loads the root with ignored entries hidden and dotfiles visible', async () => {
    const tree = await renderTree()
    expect(filesApi.listFiles).toHaveBeenCalledWith('hst_1', 'wt_1', '', expect.objectContaining({
      hideIgnored: true,
      hideDotfiles: false,
    }))
    expect(tree.textContent).toContain('src')
    expect(tree.textContent).toContain('README.md')
  })

  it('concatenates consecutive single-child directories into one row', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => {
      if (path === '') {
        return { path, entries: [directory('src')], truncated: false, total: 1 }
      }
      if (path === 'src') {
        return { path, entries: [directory('features', 'src/features')], truncated: false, total: 1 }
      }
      if (path === 'src/features') {
        return {
          path,
          entries: [directory('auth', 'src/features/auth')],
          truncated: false,
          total: 1,
        }
      }
      if (path === 'src/features/auth') {
        return {
          path,
          entries: [file('session.ts', 'src/features/auth/session.ts')],
          truncated: false,
          total: 1,
        }
      }
      return { path, entries: [], truncated: false, total: 0 }
    })
    const tree = await renderTree()
    await waitUntil(() => tree.querySelector('[data-file-row="src/features/auth"]') !== null)
    const row = tree.querySelector<HTMLElement>('[data-file-row="src/features/auth"]') as HTMLElement
    expect(row.textContent).toContain('src/features/auth')
    expect(row.getAttribute('aria-level')).toBe('1')
    expect(tree.querySelector('[data-file-row="src"]')).toBeNull()
    expect(tree.querySelector('[data-file-row="src/features"]')).toBeNull()
    await act(async () => { row.click() })
    await waitUntil(() => tree.querySelector('[data-file-row="src/features/auth/session.ts"]') !== null)
    expect(tree.querySelector('[data-file-row="src/features/auth/session.ts"]')?.getAttribute('aria-level'))
      .toBe('2')
  })

  it('shows each directory level when compact folders are turned off', async () => {
    updateWorkbenchPreferences({ compactFolders: false })
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => {
      if (path === '') {
        return { path, entries: [directory('src')], truncated: false, total: 1 }
      }
      if (path === 'src') {
        return { path, entries: [directory('features', 'src/features')], truncated: false, total: 1 }
      }
      if (path === 'src/features') {
        return {
          path,
          entries: [directory('auth', 'src/features/auth')],
          truncated: false,
          total: 1,
        }
      }
      return { path, entries: [], truncated: false, total: 0 }
    })
    const tree = await renderTree()
    expect(tree.querySelector('[data-file-row="src"]')).not.toBeNull()
    expect(tree.querySelector('[data-file-row="src/features"]')).toBeNull()
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await waitUntil(() => tree.querySelector('[data-file-row="src/features"]') !== null)
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src/features"]')?.click()
    })
    await waitUntil(() => tree.querySelector('[data-file-row="src/features/auth"]') !== null)
    expect(
      tree.querySelector<HTMLElement>('[data-file-row="src/features/auth"]')?.textContent,
    ).toContain('auth')
  })

  it('copies local files to the system clipboard and pastes the internal selection', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => ({
      path,
      entries: path === ''
        ? [directory('src'), directory('dest'), file('README.md')]
        : [],
      truncated: false,
      total: path === '' ? 3 : 0,
    }))
    filesApi.copyFilePaths.mockResolvedValue({ paths: ['C:\\work\\src'] })
    filesApi.copyFiles.mockResolvedValue({
      results: [{ path: 'dest/src', ok: true }],
      applied: 1,
      failed: 0,
    } as never)
    const signature = 'copy-signature'
    const bridge = fakeClipboardBridge({
      readFileListSignature: vi.fn(async () => signature),
      writeFiles: vi.fn(async () => ({ ok: true, signature })),
    })
    const tree = await renderTree({
      localHostId: 'hst_1',
      clipboardBridge: bridge,
    })
    const treeEl = tree.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await act(async () => {
      treeEl.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'c',
        ctrlKey: true,
        bubbles: true,
      }))
    })
    await waitUntil(() => fileClipboardStore.get() !== null)
    expect(filesApi.copyFilePaths).toHaveBeenCalledWith(
      'hst_1', 'wt_1', ['src'], 'absolute',
    )
    expect(bridge.writeFiles).toHaveBeenCalledWith({ paths: ['C:\\work\\src'] })
    expect(fileClipboardStore.get()).toMatchObject({
      hostId: 'hst_1',
      worktreeId: 'wt_1',
      paths: ['src'],
      mode: 'copy',
      nativeSignature: signature,
    })

    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="dest"]')?.click()
    })
    await act(async () => {
      treeEl.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'v',
        ctrlKey: true,
        bubbles: true,
      }))
    })
    await waitUntil(() => filesApi.copyFiles.mock.calls.length === 1)
    expect(filesApi.copyFiles).toHaveBeenCalledWith(
      'hst_1', 'wt_1', [{ from: 'src', to: 'dest/src' }],
    )
  })

  it('pastes files copied from the system clipboard through the import controller', async () => {
    const controller = new FileImportController()
    const snapshot = {
      sessionId: 'clip-1',
      operation: 'copy' as const,
      signature: 'external-signature',
      entries: [
        {
          id: 'entry-1',
          parentId: null,
          name: 'outside.txt',
          kind: 'file' as const,
          size: 5,
        },
      ],
      problems: [],
    }
    const bridge = fakeClipboardBridge({
      readFileListSignature: vi.fn(async () => 'external-signature'),
      readFileImportSnapshot: vi.fn(async () => ({
        ok: true as const,
        snapshot,
      })),
      readFileImportChunk: vi.fn(async () => new TextEncoder().encode('hello')),
    })
    const tree = await renderTree({
      clipboardBridge: bridge,
      importController: controller,
    })
    const treeEl = tree.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    await act(async () => {
      treeEl.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'v',
        ctrlKey: true,
        bubbles: true,
      }))
    })
    await waitUntil(() => controller.jobsFor('hst_1', 'wt_1').length === 1)
    const job = controller.jobsFor('hst_1', 'wt_1')[0]
    await waitUntil(() => job !== undefined && controller.jobView(job.id)?.phase === 'done')
    expect(bridge.readFileImportSnapshot).toHaveBeenCalledTimes(1)
    expect(bridge.readFileImportChunk).toHaveBeenCalledWith('clip-1', 'entry-1', 0, 5)
    expect(filesApi.completeFileUpload).toHaveBeenCalledTimes(1)
    expect(controller.jobView(job.id)?.completedFiles).toBe(1)
  })

  it('keeps remote copies internal without writing the system clipboard', async () => {
    const bridge = fakeClipboardBridge()
    const tree = await renderTree({
      hostId: 'hst_remote',
      localHostId: 'hst_local',
      clipboardBridge: bridge,
    })
    const treeEl = tree.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await act(async () => {
      treeEl.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'c',
        ctrlKey: true,
        bubbles: true,
      }))
    })
    await waitUntil(() => fileClipboardStore.get() !== null)
    expect(filesApi.copyFilePaths).not.toHaveBeenCalled()
    expect(bridge.writeFiles).not.toHaveBeenCalled()
    expect(fileClipboardStore.get()).toMatchObject({
      hostId: 'hst_remote',
      paths: ['src'],
      nativeSignature: null,
    })
  })

  it('dims ignored entries when the ignored-files toggle is on', async () => {
    updateWorkbenchPreferences({ showIgnoredFiles: true })
    filesApi.listFiles.mockResolvedValueOnce({
      path: '',
      entries: [{ ...file('ignored.log'), ignored: true }, file('README.md')],
      truncated: false,
      total: 2,
    })
    const tree = await renderTree()
    expect(filesApi.listFiles).toHaveBeenCalledWith('hst_1', 'wt_1', '', expect.objectContaining({
      hideIgnored: false,
      hideDotfiles: false,
    }))
    const ignored = tree.querySelector('[data-file-row="ignored.log"]')
    expect(ignored?.getAttribute('data-ignored')).toBe('true')
    expect(ignored?.className).toContain('opacity-55')
    expect(tree.querySelector('[data-file-row="README.md"]')?.getAttribute('data-ignored')).toBeNull()
  })

  it('shows an inline empty row inside an expanded empty folder', async () => {
    const tree = await renderTree()
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await flush()
    expect(tree.textContent).toContain('This folder is empty.')
  })

  it('shows a directory load error inline with retry', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => {
      if (path === 'src') throw new Error('boom')
      return {
        path,
        entries: path === '' ? [directory('src'), file('README.md')] : [],
        truncated: false,
        total: path === '' ? 2 : 0,
      }
    })
    const tree = await renderTree()
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await flush()
    expect(tree.textContent).toContain('Unable to read this folder.')
    const retry = tree.querySelector<HTMLButtonElement>('[role="alert"] button')
    expect(retry?.textContent).toBe('Retry')
    filesApi.listFiles.mockImplementation(async (_h: string, _w: string, path: string) => ({
      path, entries: [], truncated: false, total: 0,
    }))
    await act(async () => { retry?.click() })
    await flush()
    expect(tree.textContent).toContain('This folder is empty.')
  })

  it('undoes and redoes a file creation from the actions menu', async () => {
    filesApi.createFile.mockResolvedValue({ path: 'notes.txt', kind: 'file' })
    filesApi.removeFiles.mockResolvedValue({ results: [{ path: 'notes.txt', ok: true }] })
    const tree = await renderTree()
    await act(async () => {
      tree.querySelector<HTMLButtonElement>('button[aria-label="New file"]')?.click()
    })
    const input = tree.querySelector<HTMLInputElement>('input[aria-label="New name"]')
    expect(input).not.toBeNull()
    await act(async () => {
      setInputValue(input as HTMLInputElement, 'notes.txt')
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flush()
    expect(filesApi.createFile).toHaveBeenCalledWith(
      'hst_1', 'wt_1', 'notes.txt', 'file',
    )

    async function openMenuAndClick(label: string): Promise<void> {
      await act(async () => {
        tree.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')?.click()
      })
      const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
        .find((button) => button.textContent === label)
      expect(item).toBeDefined()
      await act(async () => { item?.click() })
      await flush()
    }

    await openMenuAndClick('Undo')
    expect(filesApi.removeFiles).toHaveBeenCalledWith('hst_1', 'wt_1', ['notes.txt'])
    await openMenuAndClick('Redo')
    expect(filesApi.createFile).toHaveBeenCalledTimes(2)
  })

  it('shows a pagination footer and appends the next page', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
      options: { offset?: number } = {},
    ) => {
      if (path !== '') return { path, entries: [], truncated: false, total: 0 }
      if ((options.offset ?? 0) > 0) {
        return { path: '', entries: [file('c.txt')], truncated: false, total: 3 }
      }
      return {
        path: '',
        entries: [file('a.txt'), file('b.txt')],
        truncated: true,
        total: 3,
      }
    })
    const tree = await renderTree()
    expect(tree.textContent).toContain('Showing first 2 of 3')
    const loadMore = Array.from(tree.querySelectorAll('button'))
      .find((button) => button.textContent === 'Load more')
    expect(loadMore).toBeDefined()
    await act(async () => { loadMore?.click() })
    await flush()
    expect(filesApi.listFiles).toHaveBeenCalledWith('hst_1', 'wt_1', '', expect.objectContaining({
      hideIgnored: true,
      hideDotfiles: false,
      offset: 2,
    }))
    expect(tree.textContent).toContain('c.txt')
    expect(tree.textContent).not.toContain('Load more')
  })

  it('sends the listing revision on load more and replaces rows on a stale snapshot', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
      options: { offset?: number; revision?: string } = {},
    ) => {
      if (path !== '') return { path, entries: [], truncated: false, total: 0 }
      if ((options.offset ?? 0) > 0) {
        return {
          path: '',
          entries: [file('a.txt'), file('d.txt')],
          truncated: false,
          total: 2,
          revision: 'r2',
          stale: true,
        }
      }
      return {
        path: '',
        entries: [file('a.txt'), file('b.txt')],
        truncated: true,
        total: 3,
        revision: 'r1',
      }
    })
    const tree = await renderTree()
    const loadMore = Array.from(tree.querySelectorAll('button'))
      .find((button) => button.textContent === 'Load more')
    expect(loadMore).toBeDefined()
    await act(async () => { loadMore?.click() })
    await flush()
    expect(filesApi.listFiles).toHaveBeenCalledWith('hst_1', 'wt_1', '', expect.objectContaining({
      offset: 2,
      revision: 'r1',
    }))
    expect(tree.textContent).toContain('d.txt')
    expect(tree.textContent).not.toContain('b.txt')
    expect(tree.textContent).not.toContain('Load more')
  })

  it('cancels a superseded directory request and ignores its result', async () => {
    type Listing = {
      path: string
      entries: Array<ReturnType<typeof file>>
      truncated: boolean
      total: number
    }
    let resolveFirst: ((listing: Listing) => void) | null = null
    const signals: AbortSignal[] = []
    filesApi.listFiles.mockImplementation((
      _hostId: string,
      _worktreeId: string,
      path: string,
      options: { signal?: AbortSignal } = {},
    ): Promise<Listing> => {
      if (path !== '') return Promise.resolve({ path, entries: [], truncated: false, total: 0 })
      if (options.signal !== undefined) signals.push(options.signal)
      if (signals.length === 1) {
        return new Promise<Listing>((resolve) => { resolveFirst = resolve })
      }
      return Promise.resolve({
        path: '',
        entries: [file('fresh.txt')],
        truncated: false,
        total: 1,
      })
    })
    const tree = await renderTree()
    expect(signals).toHaveLength(1)
    await act(async () => {
      tree.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')?.click()
    })
    await flush()
    expect(signals[0]?.aborted).toBe(true)
    expect(tree.textContent).toContain('fresh.txt')
    if (resolveFirst !== null) {
      await act(async () => {
        resolveFirst?.({
          path: '',
          entries: [file('stale.txt')],
          truncated: false,
          total: 1,
        })
      })
    }
    await flush()
    expect(tree.textContent).toContain('fresh.txt')
    expect(tree.textContent).not.toContain('stale.txt')
  })

  it('refreshes shared git status when manually refreshing the tree', async () => {
    const tree = await renderTree()
    await waitUntil(() => gitApi.gitStatus.mock.calls.length === 1)
    await act(async () => {
      tree.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')?.click()
    })
    await flush()
    await waitUntil(() => gitApi.gitStatus.mock.calls.length >= 2)
  })

  it('applies watch batches to only the affected loaded directory', async () => {
    let sync: FileTreeSync | null = null
    const tree = await renderTree({ onSyncReady: (value) => { sync = value } })
    expect(sync).not.toBeNull()
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await flush()
    filesApi.listFiles.mockClear()
    gitApi.gitStatus.mockClear()
    await act(async () => {
      sync?.applyWatchBatch({ paths: ['src/main.ts'], rescan: false })
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)) })
    expect(filesApi.listFiles).toHaveBeenCalledTimes(1)
    expect(filesApi.listFiles).toHaveBeenCalledWith('hst_1', 'wt_1', 'src', expect.objectContaining({
      hideIgnored: true,
      hideDotfiles: false,
    }))
    await waitUntil(() => gitApi.gitStatus.mock.calls.length > 0)

    filesApi.listFiles.mockClear()
    await act(async () => {
      sync?.applyWatchBatch({ paths: [], rescan: true })
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)) })
    const paths = filesApi.listFiles.mock.calls.map((call) => call[2]).sort()
    expect(paths).toEqual(['', 'src'])
  })

  it('offers Reveal in OS with the absolute path when the host is local desktop', async () => {
    const onRevealInOs = vi.fn()
    const tree = await renderTree({ rootPath: '/repo', onRevealInOs })
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
      )
    })
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
      .find((button) => button.textContent === 'Reveal in OS')
    expect(item).toBeDefined()
    await act(async () => { item?.click() })
    expect(onRevealInOs).toHaveBeenCalledWith('/repo/src')
  })

  it('passes the configured sort order to list requests', async () => {
    updateWorkbenchPreferences({ fileSortOrder: 'modified', fileSortDirection: 'desc' })
    await renderTree()
    expect(filesApi.listFiles).toHaveBeenCalledWith('hst_1', 'wt_1', '', expect.objectContaining({
      hideIgnored: true,
      hideDotfiles: false,
      sort: 'modified',
      direction: 'desc',
    }))
  })

  it('opens a saved folder scope, exposes the breadcrumb, and reports scoped watch roots', async () => {
    localStorage.setItem('icode.web.files.scope.wt_1', 'src')
    filesApi.listFiles.mockImplementation(async (_host: string, _wt: string, path: string) => ({
      path,
      entries: path === 'src'
        ? [{ name: 'main.ts', path: 'src/main.ts', kind: 'file' }]
        : [directory('src'), file('README.md')],
      truncated: false,
      total: path === 'src' ? 1 : 2,
    }))
    const onRootsChange = vi.fn()
    const tree = await renderTree({ onRootsChange })
    expect(filesApi.listFiles).toHaveBeenCalledWith('hst_1', 'wt_1', 'src', expect.objectContaining({
      hideIgnored: true,
      hideDotfiles: false,
    }))
    expect(tree.querySelector('[data-file-row="src/main.ts"]')).not.toBeNull()
    expect(tree.querySelector('nav[aria-label="Folder scope"]')?.textContent).toContain('src')
    expect(onRootsChange).toHaveBeenCalledWith(expect.arrayContaining(['src']))
  })

  it('switches scope from the folder context menu', async () => {
    filesApi.listFiles.mockImplementation(async (_host: string, _wt: string, path: string) => ({
      path,
      entries: path === 'src'
        ? [{ name: 'main.ts', path: 'src/main.ts', kind: 'file' }]
        : [directory('src'), file('README.md')],
      truncated: false,
      total: path === 'src' ? 1 : 2,
    }))
    const tree = await renderTree()
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
      )
    })
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
      .find((button) => button.textContent === 'Browse this folder')
    expect(item).toBeDefined()
    await act(async () => { item?.click() })
    await flush()
    expect(localStorage.getItem('icode.web.files.scope.wt_1')).toBe('src')
    expect(tree.querySelector('[data-file-row="src/main.ts"]')).not.toBeNull()
    const rootCrumb = tree.querySelector<HTMLButtonElement>('nav[aria-label="Folder scope"] button')
    await act(async () => { rootCrumb?.click() })
    await flush()
    expect(localStorage.getItem('icode.web.files.scope.wt_1')).toBe('')
    expect(tree.querySelector('[data-file-row="README.md"]')).not.toBeNull()
  })

  it('normalizes scope paths and checks containment', () => {
    expect(normalizeScopePath('/src/components/')).toBe('src/components')
    expect(normalizeScopePath('src/../docs')).toBe('')
    expect(normalizeScopePath('')).toBe('')
    expect(isWithinScope('src/main.ts', 'src')).toBe(true)
    expect(isWithinScope('src', 'src')).toBe(true)
    expect(isWithinScope('src-other/main.ts', 'src')).toBe(false)
    expect(isWithinScope('docs/a.md', '')).toBe(true)
  })

  it('filters indexed files inline and restores the tree on Escape', async () => {
    const tree = await renderTree()
    const input = tree.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')
    expect(input).not.toBeNull()
    await act(async () => {
      setInputValue(input as HTMLInputElement, 'button')
    })
    await flush()
    expect(filesApi.getFileIndex).toHaveBeenCalledWith('hst_1', 'wt_1', expect.objectContaining({
      hideIgnored: true,
      hideDotfiles: false,
    }))
    expect(tree.textContent).toContain('Button.tsx')
    expect(tree.textContent).not.toContain('README.md')

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()
    expect(tree.textContent).toContain('README.md')
  })

  it('uses host-side filtering when the host returns filtered results', async () => {
    filesApi.getFileIndex.mockResolvedValue({
      paths: ['src/components/Button.tsx'],
      total: 3,
      truncated: true,
      indexTruncated: false,
      filtered: true,
      builtAt: 1,
    })
    const tree = await renderTree()
    const input = tree.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')
    await act(async () => {
      setInputValue(input as HTMLInputElement, 'button')
    })
    await flush()
    expect(filesApi.getFileIndex).toHaveBeenCalledWith('hst_1', 'wt_1', expect.objectContaining({
      hideIgnored: true,
      hideDotfiles: false,
      query: 'button',
      scope: '',
      limit: 500,
    }))
    expect(tree.textContent).toContain('Button.tsx')
    expect(tree.textContent).toContain('Showing first 1 of 3 matches')
    expect(tree.textContent).not.toContain('Some files are not indexed.')
  })

  it('reports index truncation separately from a capped match list', async () => {
    filesApi.getFileIndex.mockResolvedValue({
      paths: ['src/components/Button.tsx'],
      total: 1,
      truncated: true,
      indexTruncated: true,
      filtered: true,
      builtAt: 1,
    })
    const tree = await renderTree()
    const input = tree.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')
    await act(async () => {
      setInputValue(input as HTMLInputElement, 'button')
    })
    await flush()
    expect(tree.textContent).toContain('Some files are not indexed.')
    expect(tree.textContent).not.toContain('Showing first')
  })

  it('passes the folder scope and reuses a legacy full index locally', async () => {
    localStorage.setItem('icode.web.files.scope.wt_1', 'src')
    filesApi.getFileIndex.mockResolvedValue({
      paths: ['src/components/Button.tsx', 'src/main.ts'],
      truncated: false,
      builtAt: 1,
    })
    const tree = await renderTree()
    const input = tree.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')
    await act(async () => {
      setInputValue(input as HTMLInputElement, 'button')
    })
    await flush()
    expect(filesApi.getFileIndex).toHaveBeenCalledWith('hst_1', 'wt_1', expect.objectContaining({
      query: 'button',
      scope: 'src',
      limit: 500,
    }))
    expect(tree.textContent).toContain('Button.tsx')

    await act(async () => {
      setInputValue(input as HTMLInputElement, 'main')
    })
    await flush()
    expect(filesApi.getFileIndex).toHaveBeenCalledTimes(1)
    expect(tree.textContent).toContain('main.ts')
    expect(tree.textContent).not.toContain('Button.tsx')
  })

  it('aborts a superseded filter query and ignores its late result', async () => {
    type IndexResult = {
      paths: string[]
      total?: number
      truncated: boolean
      indexTruncated?: boolean
      filtered?: boolean
      builtAt: number
    }
    let resolveSlow: ((value: IndexResult) => void) | null = null
    const signals = new Map<string, AbortSignal | undefined>()
    filesApi.getFileIndex.mockImplementation((
      _hostId: string,
      _worktreeId: string,
      options: { query?: string; signal?: AbortSignal } = {},
    ): Promise<IndexResult> => {
      const query = options.query ?? ''
      signals.set(query, options.signal)
      if (query === 'in') {
        return new Promise<IndexResult>((resolve) => { resolveSlow = resolve })
      }
      if (query === 'main') {
        return Promise.resolve({
          paths: ['src/main.ts'],
          total: 1,
          truncated: false,
          indexTruncated: false,
          filtered: true,
          builtAt: 1,
        })
      }
      return Promise.resolve({
        paths: ['src/components/Button.tsx'],
        total: 1,
        truncated: false,
        indexTruncated: false,
        filtered: true,
        builtAt: 1,
      })
    })
    const tree = await renderTree()
    const input = tree.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')
    await act(async () => {
      setInputValue(input as HTMLInputElement, 'button')
    })
    await flush()
    expect(tree.textContent).toContain('Button.tsx')

    await act(async () => {
      setInputValue(input as HTMLInputElement, 'in')
    })
    await waitUntil(() => signals.has('in'))
    await act(async () => {
      setInputValue(input as HTMLInputElement, 'main')
    })
    await waitUntil(() => tree.textContent?.includes('main.ts') === true)
    expect(signals.get('in')?.aborted).toBe(true)
    if (resolveSlow !== null) {
      await act(async () => {
        resolveSlow?.({
          paths: ['src/components/Button.tsx'],
          total: 1,
          truncated: false,
          indexTruncated: false,
          filtered: true,
          builtAt: 1,
        })
      })
    }
    await flush()
    expect(tree.textContent).toContain('main.ts')
    expect(tree.textContent).not.toContain('Button.tsx')
  })

  it('does not prefetch sibling directories when compact folders are on', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => {
      if (path === '') {
        return {
          path,
          entries: [directory('src'), directory('docs'), directory('tests'), file('README.md')],
          truncated: false,
          total: 4,
        }
      }
      if (path === 'src') {
        return {
          path,
          entries: [directory('nested', 'src/nested'), file('main.ts', 'src/main.ts')],
          truncated: false,
          total: 2,
        }
      }
      return { path, entries: [], truncated: false, total: 0 }
    })
    const tree = await renderTree()
    expect(filesApi.listFiles.mock.calls.map((call) => call[2])).toEqual([''])
    expect(tree.querySelector('[data-file-row="src"]')).not.toBeNull()
    expect(tree.querySelector('[data-file-row="docs"]')).not.toBeNull()

    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await flush()
    // Expanding src reads src itself, never its collapsed child or siblings.
    expect(filesApi.listFiles.mock.calls.map((call) => call[2]).sort()).toEqual(['', 'src'])
    expect(tree.querySelector('[data-file-row="src/nested"]')).not.toBeNull()
  })

  it('follows a unary root chain without fanning out to sibling folders', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => {
      if (path === '') {
        return { path, entries: [directory('src')], truncated: false, total: 1 }
      }
      if (path === 'src') {
        return {
          path,
          entries: [directory('features', 'src/features')],
          truncated: false,
          total: 1,
        }
      }
      if (path === 'src/features') {
        return {
          path,
          entries: [file('main.ts', 'src/features/main.ts')],
          truncated: false,
          total: 1,
        }
      }
      return { path, entries: [], truncated: false, total: 0 }
    })
    const tree = await renderTree()
    await waitUntil(() => tree.querySelector('[data-file-row="src/features"]') !== null)
    expect(filesApi.listFiles.mock.calls.map((call) => call[2]).sort())
      .toEqual(['', 'src', 'src/features'])
    expect(tree.textContent).toContain('src/features')
  })

  it('reuses cached directories and restores selection when switching worktrees', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      worktreeId: string,
      path: string,
    ) => {
      if (path === '') return { path, entries: [directory('src'), file('README.md')], truncated: false, total: 2 }
      if (path === 'src') return { path, entries: [file('main.ts', 'src/main.ts')], truncated: false, total: 1 }
      return { path, entries: [], truncated: false, total: 0 }
    })
    // Worktree A: load root and expand src.
    localStorage.setItem('icode.web.files.expanded.wt_a', JSON.stringify(['src']))
    const treeA = await renderTree({ worktreeId: 'wt_a' })
    await waitUntil(() => treeA.querySelector('[data-file-row="src/main.ts"]') !== null)
    await act(async () => { treeA.querySelector<HTMLElement>('[data-file-row="src/main.ts"]')?.click() })
    await flush()
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null

    // Worktree B loads its own root.
    const treeB = await renderTree({ worktreeId: 'wt_b' })
    await waitUntil(() => treeB.querySelector('[data-file-row="src"]') !== null)
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null

    filesApi.listFiles.mockClear()
    const treeA2 = await renderTree({ worktreeId: 'wt_a' })
    await flush()
    expect(filesApi.listFiles).not.toHaveBeenCalled()
    expect(treeA2.querySelector('[data-file-row="src/main.ts"]')).not.toBeNull()
    expect(treeA2.querySelector('[data-file-row="src/main.ts"]')?.getAttribute('aria-selected')).toBe('true')
  })

  it('restores the scroll offset when returning to a cached worktree', async () => {
    const entries = Array.from({ length: 40 }, (_, index) => file(`row-${String(index).padStart(2, '0')}.txt`))
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => ({ path, entries: path === '' ? entries : [], truncated: false, total: entries.length }))
    const tree = await renderTree({ worktreeId: 'wt_scroll' })
    await waitUntil(() => tree.querySelector('[data-file-row="row-00.txt"]') !== null)
    const treeEl = tree.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    Object.defineProperty(treeEl, 'clientHeight', { configurable: true, value: 200 })
    treeEl.scrollTop = 252
    await act(async () => {
      treeEl.dispatchEvent(new Event('scroll', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()
    container = null

    filesApi.listFiles.mockClear()
    const restored = await renderTree({ worktreeId: 'wt_scroll' })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(filesApi.listFiles).not.toHaveBeenCalled()
    const restoredEl = restored.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    expect(restoredEl.scrollTop).toBe(252)
  })

  it('refreshes sibling directories without scanning collapsed folders on a watch event', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => {
      if (path === '') {
        return {
          path,
          entries: [directory('src'), directory('docs'), file('README.md')],
          truncated: false,
          total: 3,
        }
      }
      if (path === 'src') {
        return {
          path,
          entries: [directory('nested', 'src/nested'), file('main.ts', 'src/main.ts')],
          truncated: false,
          total: 2,
        }
      }
      return { path, entries: [], truncated: false, total: 0 }
    })
    let sync: FileTreeSync | null = null
    const tree = await renderTree({ onSyncReady: (value) => { sync = value } })
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await flush()
    filesApi.listFiles.mockClear()
    await act(async () => {
      sync?.applyWatchBatch({ paths: ['src/main.ts'], rescan: false })
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)) })
    expect(filesApi.listFiles.mock.calls.map((call) => call[2])).toEqual(['src'])
    expect(tree.querySelector('[data-file-row="src/nested"]')).not.toBeNull()
  })

  it('polls the scope root without a full refresh or git status read when unchanged', async () => {
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => ({
      path,
      entries: path === '' ? [directory('src'), file('README.md')] : [file('main.ts', 'src/main.ts')],
      truncated: false,
      total: path === '' ? 2 : 1,
    }))
    let sync: FileTreeSync | null = null
    const tree = await renderTree({ onSyncReady: (value) => { sync = value } })
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await flush()
    await waitUntil(() => gitApi.gitStatus.mock.calls.length > 0)
    filesApi.listFiles.mockClear()
    gitApi.gitStatus.mockClear()
    let changed: string[] = ['unexpected']
    await act(async () => {
      changed = (await sync?.pollReconcile()) ?? []
    })
    expect(changed).toEqual([])
    expect(filesApi.listFiles.mock.calls.map((call) => call[2])).toEqual([''])
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)) })
    expect(gitApi.gitStatus).not.toHaveBeenCalled()

    // A real root change is applied and reports the changed paths.
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => ({
      path,
      entries: path === ''
        ? [directory('src'), file('README.md'), file('new.txt')]
        : [file('main.ts', 'src/main.ts')],
      truncated: false,
      total: path === '' ? 3 : 1,
    }))
    await act(async () => {
      changed = (await sync?.pollReconcile()) ?? []
    })
    expect(changed).toContain('new.txt')
    expect(tree.querySelector('[data-file-row="new.txt"]')).not.toBeNull()
    await waitUntil(() => gitApi.gitStatus.mock.calls.length > 0)
  })

  it('re-renders only changed rows when selecting or scrolling', async () => {
    const entries = Array.from({ length: 60 }, (_, index) => file(`file-${String(index).padStart(2, '0')}.txt`))
    filesApi.listFiles.mockImplementation(async (
      _hostId: string,
      _worktreeId: string,
      path: string,
    ) => ({ path, entries: path === '' ? entries : [], truncated: false, total: 0 }))
    const tree = await renderTree()
    await waitUntil(() => tree.querySelector('[data-file-row="file-00.txt"]') !== null)
    const initialRows = [...tree.querySelectorAll('[data-file-row]')]
      .map((node) => node.getAttribute('data-file-row') ?? '')
    expect(initialRows.length).toBeLessThan(60)
    const renderedBefore = iconRenderCounts.size

    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="file-00.txt"]')?.click()
    })
    await flush()
    expect(iconRenderCounts.get('file-00.txt')).toBeGreaterThanOrEqual(1)
    expect(iconRenderCounts.get('file-30.txt')).toBeUndefined()

    iconRenderCounts.clear()
    const treeEl = tree.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    Object.defineProperty(treeEl, 'clientHeight', { configurable: true, value: 240 })
    await act(async () => {
      treeEl.dispatchEvent(new Event('scroll', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    // Growing the window keeps every pre-existing row mounted and only mounts
    // the rows newly inside the fixed-height window.
    for (const path of initialRows) {
      expect(iconRenderCounts.get(path)).toBeUndefined()
    }
    const newlyRendered = [...iconRenderCounts.values()]
      .reduce((sum, count) => sum + count, 0)
    expect(newlyRendered).toBeGreaterThan(0)
    expect(newlyRendered).toBeLessThan(renderedBefore)
  })
})

describe('FileTree OS drop import', () => {
  it('drops onto a folder row, shows the destination, and selects the imported file', async () => {
    const srcEntries: ReturnType<typeof file>[] = []
    filesApi.listFiles.mockImplementation(async (_h: string, _w: string, path: string) => {
      if (path === 'src') {
        return { path, entries: srcEntries, truncated: false, total: srcEntries.length }
      }
      return { path, entries: [directory('src')], truncated: false, total: 1 }
    })
    filesApi.completeFileUpload.mockImplementationOnce(async () => {
      srcEntries.push(file('src/notes.txt', 'src/notes.txt'))
      return { path: 'src/notes.txt', renamed: false, size: 5 }
    })
    const controller = new FileImportController()
    const tree = await renderTree({ importController: controller })
    const transfer = fakeTransfer({ files: [new File(['hello'], 'notes.txt')] })
    const folder = tree.querySelector<HTMLElement>('[data-file-row="src"]')
    expect(folder).not.toBeNull()
    await act(async () => {
      dispatchDropEvent(folder as HTMLElement, 'dragover', transfer)
    })
    await flush()
    expect(tree.textContent).toContain('Copy into src')
    await act(async () => {
      dispatchDropEvent(folder as HTMLElement, 'drop', transfer)
    })
    await waitUntil(() => tree.textContent?.includes('Copied 1 file(s)') === true)
    expect(filesApi.beginFileUpload).toHaveBeenCalledWith(
      'hst_1', 'wt_1', { directory: 'src', name: 'notes.txt', size: 5 }, expect.anything(),
    )
    await waitUntil(() =>
      tree.querySelector('[data-file-row="src/notes.txt"]')?.getAttribute('aria-selected') === 'true')
    expect(tree.querySelector('[data-file-row="src/notes.txt"]')).not.toBeNull()
    expect(tree.textContent).not.toContain('Copy into src')
  })

  it('drops onto a file row into its parent folder and onto blank space at scope root', async () => {
    filesApi.listFiles.mockImplementation(async (_h: string, _w: string, path: string) => {
      if (path === 'src') {
        return { path, entries: [file('src/inside.txt', 'src/inside.txt')], truncated: false, total: 1 }
      }
      return { path, entries: [directory('src')], truncated: false, total: 1 }
    })
    const controller = new FileImportController()
    const tree = await renderTree({ importController: controller })
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.click()
    })
    await waitUntil(() => tree.querySelector('[data-file-row="src/inside.txt"]') !== null)
    const insideTransfer = fakeTransfer({ files: [new File(['a'], 'a.txt')] })
    const inside = tree.querySelector<HTMLElement>('[data-file-row="src/inside.txt"]') as HTMLElement
    await act(async () => {
      dispatchDropEvent(inside, 'dragover', insideTransfer)
    })
    await flush()
    expect(tree.textContent).toContain('Copy into src')
    await act(async () => {
      dispatchDropEvent(inside, 'drop', insideTransfer)
    })
    await waitUntil(() => filesApi.beginFileUpload.mock.calls.length === 1)
    expect(filesApi.beginFileUpload).toHaveBeenCalledWith(
      'hst_1', 'wt_1', { directory: 'src', name: 'a.txt', size: 1 }, expect.anything(),
    )
    await waitUntil(() => tree.textContent?.includes('Copied 1 file(s)') === true)
    await act(async () => {
      const firstId = controller.jobsFor('hst_1', 'wt_1')[0]?.id
      if (firstId !== undefined) controller.dismiss(firstId)
    })

    const rootTransfer = fakeTransfer({ files: [new File(['b'], 'b.txt')] })
    const treeEl = tree.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    await act(async () => {
      dispatchDropEvent(treeEl, 'dragover', rootTransfer)
    })
    await flush()
    expect(tree.textContent).toContain('Copy into main')
    await act(async () => {
      dispatchDropEvent(treeEl, 'drop', rootTransfer)
    })
    await waitUntil(() => filesApi.beginFileUpload.mock.calls.length === 2)
    expect(filesApi.beginFileUpload).toHaveBeenLastCalledWith(
      'hst_1', 'wt_1', { directory: '', name: 'b.txt', size: 1 }, expect.anything(),
    )
    const secondId = controller.jobsFor('hst_1', 'wt_1')[0]?.id
    await waitUntil(() => (secondId !== undefined && controller.jobView(secondId)?.phase === 'done'))
    await waitUntil(() => tree.textContent?.includes('Copied 1 file(s)') === true)
  })

  it('shows progress, cancels an active upload, and leaves Retry available', async () => {
    installFastUploads()
    let signalSeen: AbortSignal | undefined
    filesApi.uploadFileChunk.mockImplementation((
      _h: string, _w: string, _id: string, _offset: number, _chunk: Blob, signal?: AbortSignal,
    ) => {
      signalSeen = signal
      return new Promise((_resolve, reject) => {
        const abort = () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (signal?.aborted) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
    })
    const controller = new FileImportController()
    const tree = await renderTree({ importController: controller })
    const treeEl = tree.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    await act(async () => {
      dispatchDropEvent(treeEl, 'drop', fakeTransfer({ files: [new File(['hello'], 'slow.txt')] }))
    })
    await waitUntil(() => tree.textContent?.includes('Copying 1 file(s) · 0%') === true)
    expect(tree.querySelector('[role="progressbar"]')).not.toBeNull()
    const cancel = [...tree.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Cancel')
    expect(cancel).toBeDefined()
    await act(async () => {
      cancel?.click()
    })
    await waitUntil(() => tree.textContent?.includes('Import cancelled') === true)
    expect(signalSeen?.aborted).toBe(true)
    expect(filesApi.abortFileUpload).toHaveBeenCalled()
    expect([...tree.querySelectorAll<HTMLButtonElement>('button')]
      .some((button) => button.textContent === 'Retry')).toBe(true)
  })

  it('shows renamed counts and a retryable failure in the status strip', async () => {
    installFastUploads({ renamed: true })
    const controller = new FileImportController()
    const tree = await renderTree({ importController: controller })
    const treeEl = tree.querySelector<HTMLElement>('[role="tree"]') as HTMLElement
    await act(async () => {
      dispatchDropEvent(treeEl, 'drop', fakeTransfer({ files: [new File(['x'], 'dup.txt')] }))
    })
    await waitUntil(() => tree.textContent?.includes('Copied 1 file(s) · 1 renamed') === true)

    installFastUploads()
    filesApi.completeFileUpload.mockRejectedValue(new Error('disk full'))
    await act(async () => {
      dispatchDropEvent(treeEl, 'drop', fakeTransfer({ files: [new File(['y'], 'bad.txt')] }))
    })
    await waitUntil(() => tree.textContent?.includes('Import failed') === true)
    expect(tree.textContent).toContain('disk full')
    expect([...tree.querySelectorAll<HTMLButtonElement>('button')]
      .some((button) => button.textContent === 'Retry')).toBe(true)
  })

  it('still moves files between folders for internal tree drags', async () => {
    filesApi.listFiles.mockResolvedValue({
      path: '',
      entries: [file('a.txt'), directory('src')],
      truncated: false,
      total: 2,
    })
    filesApi.moveFiles.mockResolvedValue({
      results: [{ from: 'a.txt', to: 'src/a.txt', ok: true }],
    })
    const controller = new FileImportController()
    const tree = await renderTree({ importController: controller })
    const transfer = fakeTransfer({
      types: ['application/x-icode-files', 'text/plain'],
      data: { 'application/x-icode-files': JSON.stringify({ hostId: 'hst_1', worktreeId: 'wt_1', paths: ['a.txt'] }) },
    })
    const source = tree.querySelector<HTMLElement>('[data-file-row="a.txt"]') as HTMLElement
    const target = tree.querySelector<HTMLElement>('[data-file-row="src"]') as HTMLElement
    await act(async () => {
      dispatchDropEvent(source, 'dragstart', transfer)
    })
    await act(async () => {
      dispatchDropEvent(target, 'dragover', transfer)
      dispatchDropEvent(target, 'drop', transfer)
    })
    await waitUntil(() => filesApi.moveFiles.mock.calls.length === 1)
    expect(filesApi.moveFiles).toHaveBeenCalledWith(
      'hst_1', 'wt_1', [{ from: 'a.txt', to: 'src/a.txt' }],
    )
  })
})


describe('FileTree open terminal menu', () => {
  it('opens a terminal from a folder row and from blank tree space', async () => {
    filesApi.listFiles.mockResolvedValue({
      path: '',
      entries: [directory('src'), file('README.md')],
      truncated: false,
      total: 2,
    })
    const onOpenTerminal = vi.fn()
    const tree = await renderTree({ onOpenTerminal })
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="src"]')?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
      )
    })
    const folderItem = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
      .find((button) => button.textContent === 'Open in terminal')
    expect(folderItem).toBeDefined()
    await act(async () => { folderItem?.click() })
    expect(onOpenTerminal).toHaveBeenCalledWith('src')

    const treeEl = tree.querySelector<HTMLElement>('[role="tree"][aria-label="Worktree files"]') as HTMLElement
    await act(async () => {
      treeEl.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
      )
    })
    const rootItem = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
      .find((button) => button.textContent === 'Open in terminal')
    expect(rootItem).toBeDefined()
    await act(async () => { rootItem?.click() })
    expect(onOpenTerminal).toHaveBeenLastCalledWith('')
  })

  it('does not offer Open in terminal on file rows', async () => {
    filesApi.listFiles.mockResolvedValue({
      path: '',
      entries: [directory('src'), file('README.md')],
      truncated: false,
      total: 2,
    })
    const tree = await renderTree({ onOpenTerminal: vi.fn() })
    await act(async () => {
      tree.querySelector<HTMLElement>('[data-file-row="README.md"]')?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
      )
    })
    expect(Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
      .some((button) => button.textContent === 'Open in terminal')).toBe(false)
  })
})

describe('pruneExpandedPath', () => {
  it('removes a missing directory and its nested expansions', () => {
    const current = new Set([
      'web/src/components/workbench',
      'web/src/components/workbench/actions',
      'web/src/components/ui',
      'shared/workbench',
    ])
    expect([...pruneExpandedPath(current, 'web/src/components/workbench')]).toEqual([
      'web/src/components/ui',
      'shared/workbench',
    ])
  })

  it('returns the same set when nothing matches', () => {
    const current = new Set(['shared/workbench'])
    expect(pruneExpandedPath(current, 'missing')).toBe(current)
  })
})
