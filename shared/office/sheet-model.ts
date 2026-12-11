import * as XLSX from 'xlsx'

export const MAX_PREVIEW_ROWS = 100_000
export const MAX_PREVIEW_COLUMNS = 256

const READ_OPTIONS: XLSX.ParsingOptions = {
  type: 'array',
  dense: true,
  cellFormula: true,
  cellText: true,
  cellNF: true,
  cellHTML: false,
  cellStyles: true,
  cellDates: false,
  sheetStubs: false,
  bookVBA: false,
  bookDeps: false,
  bookFiles: false,
}

type DenseSheet = Array<Array<XLSX.CellObject | undefined>> & {
  '!ref'?: string
  '!merges'?: XLSX.Range[]
  '!cols'?: Array<{ wpx?: number; wch?: number; width?: number } | undefined>
  '!data'?: Array<Array<XLSX.CellObject | undefined>>
}

export interface SheetInfo {
  name: string
  rows: number
  columns: number
  truncated: boolean
  hasMerges: boolean
}

export function readWorkbook(bytes: Uint8Array): XLSX.WorkBook {
  return XLSX.read(bytes, READ_OPTIONS)
}

export function visibleSheetNames(workbook: XLSX.WorkBook): string[] {
  const hidden = new Set<string>()
  for (const sheet of workbook.Workbook?.Sheets ?? []) {
    if (sheet.name === undefined) continue
    if (sheet.Hidden !== undefined && sheet.Hidden !== 0) hidden.add(sheet.name)
  }
  const names = workbook.SheetNames.filter((name) => !hidden.has(name))
  return names.length > 0 ? names : workbook.SheetNames
}

function denseSheet(workbook: XLSX.WorkBook, name: string): DenseSheet {
  return workbook.Sheets[name] as unknown as DenseSheet
}

function denseRows(workbook: XLSX.WorkBook, name: string): Array<Array<XLSX.CellObject | undefined>> {
  const sheet = denseSheet(workbook, name)
  return sheet?.['!data'] ?? (sheet as unknown as Array<Array<XLSX.CellObject | undefined>>) ?? []
}

export function sheetInfo(workbook: XLSX.WorkBook, name: string): SheetInfo {
  const sheet = denseSheet(workbook, name)
  const reference = sheet?.['!ref']
  if (reference === undefined) {
    return { name, rows: 0, columns: 0, truncated: false, hasMerges: false }
  }
  const range = XLSX.utils.decode_range(reference)
  const rows = range.e.r + 1
  const columns = range.e.c + 1
  return {
    name,
    rows,
    columns,
    truncated: rows > MAX_PREVIEW_ROWS || columns > MAX_PREVIEW_COLUMNS,
    hasMerges: (sheet['!merges']?.length ?? 0) > 0,
  }
}

export function cellText(workbook: XLSX.WorkBook, name: string, row: number, column: number): string {
  const cell = denseRows(workbook, name)[row]?.[column]
  if (cell === undefined) return ''
  if (typeof cell.w === 'string' && cell.w !== '') return cell.w
  if (cell.v === undefined || cell.v === null) return ''
  return String(cell.v)
}

export function columnWidths(
  workbook: XLSX.WorkBook,
  name: string,
  columns: number,
): number[] {
  const sheet = denseSheet(workbook, name)
  const configured = sheet?.['!cols'] ?? []
  const widths: number[] = []
  for (let index = 0; index < columns; index += 1) {
    const entry = configured[index]
    const width = entry?.wpx ?? (entry?.wch !== undefined ? entry.wch * 7 : 0)
    widths.push(Math.min(400, Math.max(48, width > 0 ? width : 96)))
  }
  return widths
}

/** Spreadsheet column label: 0 → A, 26 → AA. */
export function columnLabel(index: number): string {
  let value = index + 1
  let label = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    label = String.fromCharCode(0x41 + remainder) + label
    value = Math.floor((value - 1) / 26)
  }
  return label
}
