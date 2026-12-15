/**
 * RFC 4180-style CSV parsing and in-place cell editing.
 *
 * The parser follows Orca's MIT-licensed CSV model: rows keep their raw source
 * spans so editing a cell rewrites only that record and leaves every other
 * row's quoting and line endings byte-for-byte intact.
 */

export type CsvErrorCode =
  | 'too-many-cells'
  | 'too-many-columns'
  | 'record-too-large'
  | 'cell-invalid'

export class CsvDocumentError extends Error {
  constructor(readonly code: CsvErrorCode) {
    super(code)
    this.name = 'CsvDocumentError'
  }
}

export const CSV_MAX_CELLS = 1_048_576
export const CSV_MAX_COLUMNS = 4_096
export const CSV_MAX_RECORD_LENGTH = 1_000_000

export interface CsvRecordSpan {
  start: number
  contentEnd: number
  end: number
}

export interface CsvDocument {
  source: string
  delimiter: string
  rows: string[][]
  columnCount: number
  cellCount: number
  bom: string
  lineEnding: string
  trailingNewline: boolean
  records: CsvRecordSpan[]
}

interface ParseOptions {
  maxCells?: number
  maxColumns?: number
  maxRecordLength?: number
  stripBom?: boolean
  retainRows?: boolean
  onField?: (start: number, end: number) => void
  onRecord?: (record: CsvRecordSpan) => void
}

function parseCsvCore(
  source: string,
  delimiter: string,
  options: ParseOptions,
): { rows: string[][]; maxColumns: number } {
  const rows: string[][] = []
  let row: string[] = []
  const maxColumns = options.maxColumns ?? CSV_MAX_COLUMNS
  const maxCells = options.maxCells ?? CSV_MAX_CELLS
  const maxRecordLength = options.maxRecordLength ?? CSV_MAX_RECORD_LENGTH
  const stripBom = options.stripBom !== false
  const retainRows = options.retainRows !== false
  let start = stripBom && source.charCodeAt(0) === 0xfeff ? 1 : 0
  let recordStart = start
  let fieldStart = start
  let parts: string[] = []
  let fieldLength = 0
  let inQuotes = false
  let hasContent = false
  let cellCount = 0
  let maxRecordColumns = 0

  const appendSpan = (end: number): void => {
    if (end > start) {
      parts.push(source.slice(start, end))
      fieldLength += end - start
    }
  }

  const pushField = (end: number): void => {
    if (row.length >= maxColumns) throw new CsvDocumentError('too-many-columns')
    cellCount += 1
    if (cellCount > maxCells) throw new CsvDocumentError('too-many-cells')
    if (parts.length > 0) {
      appendSpan(end)
      row.push(parts.join(''))
    } else {
      row.push(source.slice(start, end))
    }
    options.onField?.(fieldStart, end)
    parts = []
    fieldLength = 0
    start = end + 1
    fieldStart = start
  }

  const pushRow = (end: number, next: number): void => {
    if (end - recordStart > maxRecordLength) throw new CsvDocumentError('record-too-large')
    pushField(end)
    maxRecordColumns = Math.max(maxRecordColumns, row.length)
    if (retainRows) rows.push(row)
    options.onRecord?.({ start: recordStart, contentEnd: end, end: next })
    row = []
    hasContent = false
    start = next
    recordStart = next
    fieldStart = next
  }

  for (let index = start; index < source.length; index += 1) {
    const ch = source[index]
    if (
      index - recordStart >= maxRecordLength &&
      (inQuotes || (ch !== '\r' && ch !== '\n'))
    ) {
      throw new CsvDocumentError('record-too-large')
    }
    if (inQuotes) {
      if (ch === '"') {
        appendSpan(index)
        if (source[index + 1] === '"') {
          parts.push('"')
          fieldLength += 1
          index += 1
        } else {
          inQuotes = false
        }
        start = index + 1
      }
      continue
    }
    if (ch === '"' && fieldLength + index - start === 0) {
      inQuotes = true
      hasContent = true
      start = index + 1
    } else if (ch === delimiter) {
      pushField(index)
      hasContent = true
    } else if (ch === '\r' || ch === '\n') {
      const end = index
      if (ch === '\r' && source[index + 1] === '\n') index += 1
      pushRow(end, index + 1)
    } else {
      hasContent = true
    }
  }
  if (hasContent || row.length > 0) pushRow(source.length, source.length)
  return { rows, maxColumns: maxRecordColumns }
}

/** Parse one CSV/TSV source into rows plus the metadata an editor needs to patch it. */
export function parseCsvDocument(source: string, delimiter: string): CsvDocument {
  const records: CsvRecordSpan[] = []
  const parsed = parseCsvCore(source, delimiter, {
    onRecord: (record) => records.push(record),
  })
  const firstTerminated = records.find((record) => record.end > record.contentEnd)
  const lineEnding = firstTerminated === undefined
    ? '\n'
    : source.slice(firstTerminated.contentEnd, firstTerminated.end)
  const last = records.at(-1)
  let cellCount = 0
  for (const row of parsed.rows) cellCount += row.length
  return {
    source,
    delimiter,
    rows: parsed.rows,
    columnCount: parsed.maxColumns,
    cellCount,
    bom: source.charCodeAt(0) === 0xfeff ? '﻿' : '',
    lineEnding,
    trailingNewline: last !== undefined && last.end > last.contentEnd,
    records,
  }
}

/** Split one record into its original raw field tokens, preserving quoting. */
function recordTokens(document: CsvDocument, row: number): string[] {
  const record = document.records[row]
  if (record === undefined) return []
  const recordText = document.source.slice(record.start, record.contentEnd)
  if (recordText === '') return ['']
  const tokens: string[] = []
  parseCsvCore(recordText, document.delimiter, {
    stripBom: false,
    retainRows: false,
    maxCells: Number.POSITIVE_INFINITY,
    maxColumns: Number.POSITIVE_INFINITY,
    maxRecordLength: Number.POSITIVE_INFINITY,
    onField: (start, end) => tokens.push(recordText.slice(start, end)),
  })
  return tokens
}

function serializeCsvCell(value: string, delimiter: string, forceQuote = false): string {
  return forceQuote || /["\r\n]/.test(value) || value.includes(delimiter) || value.startsWith('﻿')
    ? `"${value.replaceAll('"', '""')}"`
    : value
}

function serializeCsvRecord(
  values: readonly string[],
  delimiter: string,
  originalValues: readonly string[] = [],
  originalTokens: readonly string[] = [],
): string {
  return values
    .map((value, index) => {
      const token = originalTokens[index]
      const quoteSingleField = values.length === 1 && (value === '' || /[,;\t]/.test(value))
      const validToken =
        token !== undefined &&
        (token.startsWith('"') ? /^"(?:[^"]|"")*"$/.test(token) : !/["\r\n]/.test(token))
      if (
        value === originalValues[index] &&
        validToken &&
        !(quoteSingleField && !token?.startsWith('"'))
      ) {
        return token
      }
      return serializeCsvCell(value, delimiter, token?.startsWith('"') || quoteSingleField)
    })
    .join(delimiter)
}

/** Replace one cell and return the new source with untouched rows preserved verbatim. */
export function updateCsvCell(
  document: CsvDocument,
  row: number,
  column: number,
  value: string,
): string {
  if (
    !Number.isInteger(row) || row < 0 || row >= document.rows.length ||
    !Number.isInteger(column) || column < 0 || column >= document.columnCount
  ) {
    throw new CsvDocumentError('cell-invalid')
  }
  const record = document.records[row]
  if (record === undefined) throw new CsvDocumentError('cell-invalid')
  const originalValues = document.rows[row] ?? []
  const current = originalValues[column] ?? ''
  if (current === value) return document.source
  const values = [...originalValues]
  while (values.length <= column) values.push('')
  values[column] = value
  if (values.length > CSV_MAX_COLUMNS) throw new CsvDocumentError('too-many-columns')
  if (document.cellCount + (values.length - originalValues.length) > CSV_MAX_CELLS) {
    throw new CsvDocumentError('too-many-cells')
  }
  const recordText = serializeCsvRecord(
    values,
    document.delimiter,
    originalValues,
    recordTokens(document, row),
  )
  if (recordText.length > CSV_MAX_RECORD_LENGTH) throw new CsvDocumentError('record-too-large')
  return document.source.slice(0, record.start) + recordText + document.source.slice(record.contentEnd)
}

/** Raw record serialization used by the viewer's tests. */
export function serializeCsvSource(
  rows: readonly (readonly string[])[],
  options: { delimiter: string; lineEnding?: string; trailingNewline?: boolean; bom?: string },
): string {
  const lineEnding = options.lineEnding ?? '\n'
  const body = rows
    .map((row) => row.map((value) => serializeCsvCell(value, options.delimiter)).join(options.delimiter))
    .join(lineEnding)
  return `${options.bom ?? ''}${body}${options.trailingNewline === true && rows.length > 0 ? lineEnding : ''}`
}
