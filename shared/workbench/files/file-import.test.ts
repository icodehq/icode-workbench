import { describe, expect, it } from 'vitest'
import {
  collectDropItems,
  ImportCancelledError,
  ImportLimitError,
  snapshotDrop,
  type DropSnapshot,
  type ImportDirectoryNode,
  type ImportFileNode,
} from './file-import'

interface FakeEntry {
  name: string
  isFile: boolean
  isDirectory: boolean
  file?: (success: (file: File) => void, error?: (cause: unknown) => void) => void
  createReader?: () => {
    readEntries: (success: (entries: FakeEntry[]) => void, error?: (cause: unknown) => void) => void
  }
}

function fileEntry(name: string, content: string): FakeEntry {
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (success) => success(new File([content], name)),
  }
}

function directoryEntry(name: string, batches: FakeEntry[][]): FakeEntry {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let index = 0
      return {
        readEntries: (success) => {
          const batch = batches[index] ?? []
          index += 1
          success(batch)
        },
      }
    },
  }
}

function snapshot(entries: FakeEntry[]): DropSnapshot {
  return { entries, files: [] }
}

describe('collectDropItems', () => {
  it('walks nested folders, preserves empty folders, and totals files and bytes', async () => {
    const plan = await collectDropItems(snapshot([
      directoryEntry('docs', [
        [fileEntry('index.md', 'hello'), directoryEntry('empty', [[]])],
        [directoryEntry('sub', [[fileEntry('deep.txt', '1234')]])],
      ]),
      fileEntry('root.txt', 'abc'),
    ]))
    expect(plan.fileCount).toBe(3)
    expect(plan.totalBytes).toBe(12)
    expect(plan.problems).toEqual([])
    const docs = plan.nodes[0] as ImportDirectoryNode
    expect(docs.kind).toBe('directory')
    expect(docs.name).toBe('docs')
    expect(docs.children.map((child) => child.name)).toEqual(['index.md', 'empty', 'sub'])
    const sub = docs.children[2] as ImportDirectoryNode
    expect((sub.children[0] as ImportFileNode).file.name).toBe('deep.txt')
    const rootFile = plan.nodes[1] as ImportFileNode
    expect(rootFile.size).toBe(3)
  })

  it('falls back to top-level files when no entry API is available', async () => {
    const plan = await collectDropItems({
      entries: [],
      files: [new File(['a'], 'a.txt'), new File(['bb'], 'b.txt')],
    })
    expect(plan.fileCount).toBe(2)
    expect(plan.totalBytes).toBe(3)
    expect(plan.nodes.map((node) => node.name)).toEqual(['a.txt', 'b.txt'])
  })

  it('records unreadable files and folders and keeps the rest', async () => {
    const brokenFile: FakeEntry = {
      name: 'broken.txt',
      isFile: true,
      isDirectory: false,
      file: (_success, error) => error?.(new Error('denied')),
    }
    const brokenDir: FakeEntry = {
      name: 'locked',
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (_success, error) => error?.(new Error('denied')),
      }),
    }
    const plan = await collectDropItems(snapshot([brokenFile, brokenDir, fileEntry('ok.txt', 'x')]))
    expect(plan.fileCount).toBe(1)
    expect(plan.problems.length).toBe(2)
    expect(plan.problems[0]).toContain('broken.txt')
    expect(plan.problems[1]).toContain('locked')
    expect(plan.nodes.some((node) => node.kind === 'directory' && node.name === 'locked')).toBe(true)
  })

  it('rejects oversized files and collections before returning a plan', async () => {
    await expect(collectDropItems(snapshot([fileEntry('big.txt', '123456')]), {
      maxFileBytes: 5,
    })).rejects.toMatchObject({ name: 'ImportLimitError', code: 'file_too_large' })

    await expect(collectDropItems(snapshot([
      fileEntry('a.txt', '123'),
      fileEntry('b.txt', '456'),
    ]), { maxFiles: 1 })).rejects.toMatchObject({ name: 'ImportLimitError', code: 'too_many_files' })

    await expect(collectDropItems(snapshot([fileEntry('a.txt', '123456')]), {
      maxBytes: 5,
    })).rejects.toMatchObject({ name: 'ImportLimitError', code: 'too_large' })
  })

  it('cancels promptly while a file entry is pending', async () => {
    const pending: FakeEntry = {
      name: 'slow.txt',
      isFile: true,
      isDirectory: false,
      file: () => undefined,
    }
    const controller = new AbortController()
    const promise = collectDropItems(snapshot([pending]), { signal: controller.signal })
    controller.abort()
    await expect(promise).rejects.toBeInstanceOf(ImportCancelledError)
  })

  it('limits pathological folder nesting', async () => {
    let entry: FakeEntry = fileEntry('leaf.txt', 'x')
    for (let depth = 0; depth < 70; depth += 1) {
      entry = directoryEntry(`d${String(depth)}`, [[entry]])
    }
    const plan = await collectDropItems(snapshot([entry]))
    expect(plan.problems.some((problem) => problem.includes('too deep'))).toBe(true)
  })

  it('captures entries synchronously from a DataTransfer', () => {
    const seen: number[] = []
    const first = fileEntry('a.txt', 'a')
    const second = directoryEntry('docs', [[]])
    const dataTransfer = {
      items: [
        { kind: 'file', webkitGetAsEntry: () => { seen.push(1); return first } },
        { kind: 'string', webkitGetAsEntry: () => second },
        { kind: 'file', webkitGetAsEntry: () => { seen.push(2); return second } },
        { kind: 'file', webkitGetAsEntry: () => null },
      ],
      files: [new File(['x'], 'fallback.txt')],
    } as unknown as DataTransfer
    const captured = snapshotDrop(dataTransfer)
    expect(seen).toEqual([1, 2])
    expect(captured.entries).toEqual([first, second])
    expect(captured.files.map((file) => file.name)).toEqual(['fallback.txt'])
  })

  it('exposes ImportLimitError as an Error subclass', () => {
    const error = new ImportLimitError('too_many_items', 'too many')
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe('too_many_items')
  })
})
