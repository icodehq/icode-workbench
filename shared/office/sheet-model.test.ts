import * as XLSX from 'xlsx'
import { describe, expect, it } from 'vitest'

import {
  MAX_PREVIEW_COLUMNS,
  cellText,
  columnLabel,
  columnWidths,
  readWorkbook,
  sheetInfo,
  visibleSheetNames,
} from './sheet-model'

function workbookBytes(): Uint8Array {
  const workbook = XLSX.utils.book_new()
  const visible = XLSX.utils.aoa_to_sheet([
    ['Name', 'Score'],
    ['Ada', 42],
  ])
  visible['!cols'] = [{ wch: 20 }, { wch: 4 }]
  XLSX.utils.book_append_sheet(workbook, visible, 'Visible')
  const hidden = XLSX.utils.aoa_to_sheet([['secret']])
  XLSX.utils.book_append_sheet(workbook, hidden, 'Hidden')
  workbook.Workbook = { Sheets: [{ name: 'Visible' }, { name: 'Hidden', Hidden: 1 }] }
  const data = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return new Uint8Array(data)
}

describe('sheet model', () => {
  it('reads a workbook and hides hidden sheets', () => {
    const workbook = readWorkbook(workbookBytes())

    expect(visibleSheetNames(workbook)).toEqual(['Visible'])
    const info = sheetInfo(workbook, 'Visible')
    expect(info).toMatchObject({ name: 'Visible', rows: 2, columns: 2, truncated: false, hasMerges: false })
  })

  it('returns formatted cell text and configured column widths', () => {
    const workbook = readWorkbook(workbookBytes())

    expect(cellText(workbook, 'Visible', 0, 0)).toBe('Name')
    expect(cellText(workbook, 'Visible', 1, 1)).toBe('42')
    expect(cellText(workbook, 'Visible', 9, 9)).toBe('')

    const widths = columnWidths(workbook, 'Visible', 3)
    expect(widths).toHaveLength(3)
    expect(widths[0]).toBe(125)
    expect(widths[1]).toBe(48)
    expect(widths[2]).toBe(96)
  })

  it('reports merged ranges and truncation', () => {
    const workbook = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet([['a', 'b']])
    sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }]
    XLSX.utils.book_append_sheet(workbook, sheet, 'Merged')
    const loaded = readWorkbook(new Uint8Array(
      XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer,
    ))

    expect(sheetInfo(loaded, 'Merged').hasMerges).toBe(true)

    const wide = {
      SheetNames: ['Wide'],
      Sheets: {
        Wide: {
          '!ref': `A1:${columnLabel(MAX_PREVIEW_COLUMNS)}1`,
        },
      },
    } as unknown as XLSX.WorkBook
    expect(sheetInfo(wide, 'Wide').truncated).toBe(true)
  })

  it('labels spreadsheet columns', () => {
    expect(columnLabel(0)).toBe('A')
    expect(columnLabel(25)).toBe('Z')
    expect(columnLabel(26)).toBe('AA')
    expect(columnLabel(701)).toBe('ZZ')
    expect(columnLabel(702)).toBe('AAA')
  })
})
