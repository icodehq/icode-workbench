import { describe, expect, it } from 'vitest'

import {
  copiedClipboardFileError,
  copiedClipboardFileToFile,
  copiedFilesLabelOnly,
  textOnlyLabelsCopiedFiles,
} from './clipboard-files'

describe('clipboard file paste helpers', () => {
  it('recognizes filename labels copied by file managers', () => {
    expect(textOnlyLabelsCopiedFiles('report.xlsx', ['report.xlsx'])).toBe(true)
    expect(textOnlyLabelsCopiedFiles('报表.xlsx\n', ['报表.xlsx'])).toBe(true)
    expect(textOnlyLabelsCopiedFiles('C:\\Users\\olive\\report.xlsx', ['report.xlsx'])).toBe(true)
    expect(textOnlyLabelsCopiedFiles('"C:\\Users\\olive\\report.xlsx"', ['report.xlsx'])).toBe(true)
    expect(textOnlyLabelsCopiedFiles('file:///tmp/notes%20a.txt', ['notes a.txt'])).toBe(true)
    expect(textOnlyLabelsCopiedFiles('notes\nother', ['notes.txt', 'other.txt'])).toBe(true)
    expect(textOnlyLabelsCopiedFiles('notes\nother.txt', ['notes.txt', 'other.txt'])).toBe(false)
    expect(textOnlyLabelsCopiedFiles('report', ['report.xlsx'])).toBe(true)
    expect(textOnlyLabelsCopiedFiles('report.xlsx\nplease read this', ['report.xlsx'])).toBe(false)
    expect(textOnlyLabelsCopiedFiles('unrelated', ['report.xlsx'])).toBe(false)
    expect(copiedFilesLabelOnly('  \n', ['report.xlsx'])).toBe(true)
  })

  it('decodes native clipboard file entries into File objects', async () => {
    const file = copiedClipboardFileToFile({
      name: '报表.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 5,
      dataBase64: 'aGVsbG8=',
    })
    expect(file).not.toBeNull()
    expect(file?.name).toBe('报表.xlsx')
    expect(file?.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(file?.size).toBe(5)
    expect(await file?.text()).toBe('hello')
    expect(copiedClipboardFileToFile({ name: 'notes.txt', mime: 'text/plain', size: 5 }))
      .toBeNull()
  })

  it('explains per-file native clipboard failures', () => {
    expect(copiedClipboardFileError({
      name: 'large.pdf', mime: 'application/pdf', size: 9_000_000, error: 'too-large',
    })).toBe('large.pdf is too large to attach (max 8 MB).')
    expect(copiedClipboardFileError({
      name: 'gone.txt', mime: 'text/plain', size: 0, error: 'unreadable',
    })).toBe('gone.txt could not be read.')
  })
})
