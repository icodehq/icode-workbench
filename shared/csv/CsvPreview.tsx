import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

import { useT, type Translator } from '@shared/i18n'

import { detectCsvDelimiter } from './csv-delimiter'
import {
  CsvDocumentError,
  parseCsvDocument,
  updateCsvCell,
  type CsvDocument,
  type CsvErrorCode,
} from './csv-document'
import { delimiterForChoice, type CsvDelimiterChoice } from './csv-kinds'
import './csv.css'

const ROW_HEIGHT = 28
const HEADER_HEIGHT = 30
const ROW_NUMBER_MIN_WIDTH = 44
const COLUMN_MIN_WIDTH = 72
const COLUMN_MAX_WIDTH = 320
const OVERSCAN_ROWS = 8
const OVERSCAN_COLUMNS = 2

export interface CsvPreviewProps {
  source: string
  path: string
  editable: boolean
  onChange: (next: string) => void
}

interface CellPosition {
  row: number
  column: number
}

interface EditingCell extends CellPosition {
  value: string
}

type MoveDirection = 'up' | 'down' | 'left' | 'right'

function parseErrorMessage(code: CsvErrorCode, t: Translator): string {
  switch (code) {
    case 'too-many-cells':
      return t('This CSV has too many cells to preview.')
    case 'too-many-columns':
      return t('This CSV has too many columns to preview.')
    case 'record-too-large':
      return t('A CSV row is too long to preview.')
    default:
      return t('This CSV could not be previewed.')
  }
}

function editErrorMessage(code: CsvErrorCode, t: Translator): string {
  switch (code) {
    case 'too-many-cells':
      return t('This CSV has too many cells to edit.')
    case 'too-many-columns':
      return t('This CSV has too many columns to edit.')
    case 'record-too-large':
      return t('A CSV row is too long to edit.')
    default:
      return t('That cell could not be updated.')
  }
}

function CsvCellEditor({
  value,
  label,
  placeholder,
  onChange,
  onKeyDown,
  onBlur,
}: {
  value: string
  label: string
  placeholder?: string
  onChange: (value: string) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void
  onBlur: () => void
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  useEffect(() => {
    const element = ref.current
    if (element === null) return
    element.focus({ preventScroll: true })
    element.select()
  }, [])
  return (
    <textarea
      ref={ref}
      className="csv-cell-editor"
      value={value}
      rows={1}
      spellCheck={false}
      aria-label={label}
      placeholder={placeholder}
      onChange={(event) => onChange(event.currentTarget.value)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    />
  )
}

function delimiterName(delimiter: string, t: Translator): string {
  if (delimiter === '\t') return t('Tab')
  if (delimiter === ';') return t('Semicolon')
  return t('Comma')
}

export function CsvPreview({ source, path, editable, onChange }: CsvPreviewProps) {
  const t = useT()
  const gridId = useId()
  const [delimiterChoice, setDelimiterChoice] = useState<CsvDelimiterChoice>('auto')
  const [selected, setSelected] = useState<CellPosition | null>(null)
  const [editing, setEditing] = useState<EditingCell | null>(null)
  const [editError, setEditError] = useState<CsvErrorCode | null>(null)
  const [scrollPosition, setScrollPosition] = useState({ left: 0, top: 0 })
  const [viewport, setViewport] = useState({ width: 900, height: 600 })
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const editingRef = useRef<EditingCell | null>(null)
  const setEditingCell = useCallback((next: EditingCell | null) => {
    editingRef.current = next
    setEditing(next)
  }, [])

  useEffect(() => {
    setDelimiterChoice('auto')
    setSelected(null)
    setEditingCell(null)
    setEditError(null)
    setScrollPosition({ left: 0, top: 0 })
  }, [path, setEditingCell])

  const detectedDelimiter = useMemo(() => detectCsvDelimiter(path, source), [path, source])
  const delimiter = delimiterForChoice(delimiterChoice, detectedDelimiter)
  const parsed = useMemo<{ document: CsvDocument | null; error: CsvErrorCode | null }>(() => {
    try {
      return { document: parseCsvDocument(source, delimiter), error: null }
    } catch (cause) {
      return {
        document: null,
        error: cause instanceof CsvDocumentError ? cause.code : 'too-many-cells',
      }
    }
  }, [delimiter, source])
  const document = parsed.document

  const columnWidths = useMemo(() => {
    if (document === null) return []
    const sample = document.rows.slice(0, 200)
    return Array.from({ length: document.columnCount }, (_, column) => {
      let longest = 4
      for (const row of sample) {
        const length = (row[column] ?? '').length
        if (length > longest) {
          longest = length
          if (longest >= 40) break
        }
      }
      return Math.min(COLUMN_MAX_WIDTH, Math.max(COLUMN_MIN_WIDTH, longest * 7 + 24))
    })
  }, [document])

  const columnOffsets = useMemo(() => {
    const offsets: number[] = []
    let offset = 0
    for (const width of columnWidths) {
      offsets.push(offset)
      offset += width
    }
    return offsets
  }, [columnWidths])

  const rowNumberWidth = useMemo(
    () => Math.max(ROW_NUMBER_MIN_WIDTH, String(document?.rows.length ?? 0).length * 8 + 20),
    [document],
  )
  const totalColumnWidth = columnOffsets.at(-1) === undefined
    ? 0
    : columnOffsets.at(-1)! + columnWidths.at(-1)!
  const totalWidth = rowNumberWidth + totalColumnWidth
  const canvasWidth = Math.max(totalWidth, viewport.width)
  const dataRowCount = Math.max(0, (document?.rows.length ?? 0) - 1)

  const measure = useCallback(() => {
    const element = scrollRef.current
    if (element === null) return
    const width = element.clientWidth || 900
    const height = element.clientHeight || 600
    setViewport((previous) => (
      previous.width === width && previous.height === height
        ? previous
        : { width, height }
    ))
  }, [])

  useEffect(() => {
    if (document === null) return
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    if (scrollRef.current !== null) observer.observe(scrollRef.current)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [document, measure])

  useEffect(() => {
    if (document !== null) return
    setSelected(null)
    setEditingCell(null)
  }, [document, setEditingCell])

  const selection = useMemo<CellPosition | null>(() => {
    if (
      document === null || selected === null ||
      document.rows.length === 0 || document.columnCount === 0
    ) {
      return null
    }
    return {
      row: Math.min(selected.row, document.rows.length - 1),
      column: Math.min(selected.column, document.columnCount - 1),
    }
  }, [document, selected])

  const visibleColumns = useMemo(() => {
    if (document === null || document.columnCount === 0) return []
    const viewLeft = scrollPosition.left
    const viewRight = scrollPosition.left + viewport.width
    let first = 0
    while (
      first < document.columnCount - 1 &&
      rowNumberWidth + columnOffsets[first]! + columnWidths[first]! < viewLeft
    ) {
      first += 1
    }
    let last = document.columnCount - 1
    while (
      last > first &&
      rowNumberWidth + columnOffsets[last]! > viewRight
    ) {
      last -= 1
    }
    const start = Math.max(0, first - OVERSCAN_COLUMNS)
    const end = Math.min(document.columnCount - 1, last + OVERSCAN_COLUMNS)
    const columns: Array<{ index: number; left: number; width: number }> = []
    for (let column = start; column <= end; column += 1) {
      columns.push({
        index: column,
        left: rowNumberWidth + columnOffsets[column]!,
        width: columnWidths[column]!,
      })
    }
    return columns
  }, [columnOffsets, columnWidths, document, rowNumberWidth, scrollPosition.left, viewport.width])

  const visibleRows = useMemo(() => {
    if (dataRowCount === 0) return []
    const first = Math.max(0, Math.floor(scrollPosition.top / ROW_HEIGHT) - OVERSCAN_ROWS)
    const last = Math.min(
      dataRowCount - 1,
      Math.max(first, Math.ceil(
        (scrollPosition.top + viewport.height - HEADER_HEIGHT) / ROW_HEIGHT,
      ) + OVERSCAN_ROWS),
    )
    const rows: number[] = []
    for (let index = first; index <= last; index += 1) rows.push(index)
    return rows
  }, [dataRowCount, scrollPosition.top, viewport.height])

  const cellValue = useCallback(
    (row: number, column: number): string => document?.rows[row]?.[column] ?? '',
    [document],
  )

  const ensureCellVisible = useCallback((position: CellPosition) => {
    const element = scrollRef.current
    if (element === null) return
    const width = element.clientWidth || viewport.width
    const height = element.clientHeight || viewport.height
    if (position.row > 0) {
      const rowTop = HEADER_HEIGHT + (position.row - 1) * ROW_HEIGHT
      const visibleTop = element.scrollTop + HEADER_HEIGHT
      const visibleBottom = element.scrollTop + height
      if (rowTop < visibleTop) element.scrollTop = Math.max(0, rowTop - HEADER_HEIGHT)
      else if (rowTop + ROW_HEIGHT > visibleBottom) {
        element.scrollTop = rowTop + ROW_HEIGHT - height
      }
    }
    const columnLeft = rowNumberWidth + (columnOffsets[position.column] ?? 0)
    const columnRight = columnLeft + (columnWidths[position.column] ?? 0)
    const stickyLeft = element.scrollLeft + rowNumberWidth
    const visibleRight = element.scrollLeft + width
    if (columnLeft < stickyLeft) element.scrollLeft = Math.max(0, columnLeft - rowNumberWidth)
    else if (columnRight > visibleRight) element.scrollLeft = columnRight - width
  }, [columnOffsets, columnWidths, rowNumberWidth, viewport.width])

  const selectCell = useCallback((position: CellPosition) => {
    setSelected(position)
    ensureCellVisible(position)
  }, [ensureCellVisible])

  const moveSelection = useCallback((position: CellPosition, direction: MoveDirection, steps = 1) => {
    if (document === null) return
    const maxRow = document.rows.length - 1
    const maxColumn = document.columnCount - 1
    const next = { ...position }
    if (direction === 'up') next.row = Math.max(0, position.row - steps)
    if (direction === 'down') next.row = Math.min(maxRow, position.row + steps)
    if (direction === 'left') next.column = Math.max(0, position.column - steps)
    if (direction === 'right') next.column = Math.min(maxColumn, position.column + steps)
    selectCell(next)
  }, [document, selectCell])

  const commitEditing = useCallback((move?: MoveDirection, refocus = true) => {
    const draft = editingRef.current
    if (draft === null) return
    setEditingCell(null)
    if (document !== null && onChange !== undefined) {
      const current = cellValue(draft.row, draft.column)
      if (draft.value !== current) {
        try {
          const next = updateCsvCell(document, draft.row, draft.column, draft.value)
          if (next !== source) {
            onChange(next)
            setEditError(null)
          }
        } catch (cause) {
          setEditError(cause instanceof CsvDocumentError ? cause.code : 'cell-invalid')
        }
      }
    }
    if (move !== undefined && document !== null) {
      moveSelection({ row: draft.row, column: draft.column }, move)
    }
    if (refocus) scrollRef.current?.focus({ preventScroll: true })
  }, [cellValue, document, moveSelection, onChange, setEditingCell, source])

  const cancelEditing = useCallback(() => {
    setEditingCell(null)
    setEditError(null)
    scrollRef.current?.focus({ preventScroll: true })
  }, [setEditingCell])

  const beginEditing = useCallback((row: number, column: number, initial?: string) => {
    if (!editable || document === null) return
    if (editingRef.current !== null) commitEditing(undefined, false)
    const position = {
      row: Math.min(row, document.rows.length - 1),
      column: Math.min(column, document.columnCount - 1),
    }
    if (position.row < 0 || position.column < 0) return
    selectCell(position)
    setEditingCell({
      ...position,
      value: initial ?? cellValue(position.row, position.column),
    })
    setEditError(null)
  }, [cellValue, commitEditing, document, editable, selectCell, setEditingCell])

  const changeEditingValue = useCallback((value: string) => {
    const draft = editingRef.current
    if (draft === null) return
    const next = { ...draft, value }
    editingRef.current = next
    setEditing(next)
  }, [])

  const onCellPointerDown = useCallback((
    event: ReactPointerEvent<HTMLDivElement>,
    row: number,
    column: number,
  ) => {
    if (event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('textarea') !== null) return
    if (editingRef.current !== null) commitEditing(undefined, false)
    selectCell({ row, column })
    scrollRef.current?.focus({ preventScroll: true })
  }, [commitEditing, selectCell])

  const onGridKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (document === null || editingRef.current !== null) return
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const position = selection ?? { row: 0, column: 0 }
    const navigationKey = [
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
    ].includes(event.key)
    if (selection === null && navigationKey) {
      event.preventDefault()
      selectCell(position)
      return
    }
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault()
        moveSelection(position, 'up')
        return
      case 'ArrowDown':
        event.preventDefault()
        moveSelection(position, 'down')
        return
      case 'ArrowLeft':
        event.preventDefault()
        moveSelection(position, 'left')
        return
      case 'ArrowRight':
        event.preventDefault()
        moveSelection(position, 'right')
        return
      case 'Home':
        event.preventDefault()
        selectCell({ row: position.row, column: 0 })
        return
      case 'End':
        event.preventDefault()
        selectCell({ row: position.row, column: Math.max(0, document.columnCount - 1) })
        return
      case 'PageUp':
        event.preventDefault()
        moveSelection(position, 'up', 10)
        return
      case 'PageDown':
        event.preventDefault()
        moveSelection(position, 'down', 10)
        return
      case 'Enter':
      case 'F2':
        event.preventDefault()
        beginEditing(position.row, position.column)
        return
      case 'Escape':
        if (selection !== null) {
          event.preventDefault()
          setSelected(null)
        }
        return
      default:
        if (event.key.length === 1 && !event.nativeEvent.isComposing) {
          event.preventDefault()
          beginEditing(position.row, position.column, event.key)
        }
    }
  }, [beginEditing, document, moveSelection, selectCell, selection])

  const onGridCopy = useCallback((event: ReactClipboardEvent<HTMLDivElement>) => {
    if (editingRef.current !== null || selection === null || document === null) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', cellValue(selection.row, selection.column))
  }, [cellValue, document, selection])

  const onGridScroll = useCallback(() => {
    const element = scrollRef.current
    if (element === null) return
    const left = element.scrollLeft
    const top = element.scrollTop
    setScrollPosition((previous) => (
      previous.left === left && previous.top === top ? previous : { left, top }
    ))
  }, [])

  const changeDelimiter = useCallback((choice: CsvDelimiterChoice) => {
    if (editingRef.current !== null) commitEditing(undefined, false)
    setEditingCell(null)
    setSelected(null)
    setEditError(null)
    setDelimiterChoice(choice)
  }, [commitEditing, setEditingCell])

  const cellLabel = (row: number, column: number): string => (
    t('Cell row {row}, column {column}', { row: row + 1, column: column + 1 })
  )

  const renderEditor = (row: number, column: number) => (
    <CsvCellEditor
      value={editing?.value ?? ''}
      label={cellLabel(row, column)}
      onChange={changeEditingValue}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          cancelEditing()
          return
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          commitEditing('down')
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          event.stopPropagation()
          commitEditing(event.shiftKey ? 'left' : 'right')
          return
        }
        event.stopPropagation()
      }}
      onBlur={() => commitEditing(undefined, false)}
    />
  )

  const errorMessage = parsed.error === null ? null : parseErrorMessage(parsed.error, t)
  const editAlert = editError === null ? null : editErrorMessage(editError, t)

  return (
    <div className="csv-view" data-csv-preview="">
      {errorMessage === null && document !== null && document.rows.length > 0 ? (
        <div
          ref={scrollRef}
          className="csv-scroll"
          role="grid"
          aria-label={t('CSV table')}
          aria-rowcount={document.rows.length}
          aria-colcount={document.columnCount}
          tabIndex={0}
          onScroll={onGridScroll}
          onKeyDown={onGridKeyDown}
          onCopy={onGridCopy}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setSelected(null)
          }}
        >
          <div
            className="csv-canvas"
            style={{ width: canvasWidth, height: HEADER_HEIGHT + dataRowCount * ROW_HEIGHT }}
          >
            <div
              className="csv-header"
              role="row"
              aria-rowindex={1}
              style={{ width: canvasWidth, height: HEADER_HEIGHT }}
            >
              <div
                className="csv-rownum csv-corner"
                aria-hidden="true"
                style={{ width: rowNumberWidth, height: HEADER_HEIGHT }}
              />
              {visibleColumns.map((column) => {
                const value = cellValue(0, column.index)
                const isSelected = selection?.row === 0 && selection.column === column.index
                const isEditing = editing?.row === 0 && editing.column === column.index
                return (
                  <div
                    key={column.index}
                    id={`${gridId}-r0-c${column.index}`}
                    className="csv-header-cell"
                    role="columnheader"
                    aria-colindex={column.index + 1}
                    aria-selected={isSelected || undefined}
                    data-csv-header=""
                    data-csv-row={0}
                    data-csv-column={column.index}
                    data-selected={isSelected || undefined}
                    style={{ left: column.left, width: column.width, height: HEADER_HEIGHT }}
                    title={value}
                    onPointerDown={(event) => onCellPointerDown(event, 0, column.index)}
                    onDoubleClick={() => beginEditing(0, column.index)}
                  >
                    {isEditing ? renderEditor(0, column.index) : value}
                  </div>
                )
              })}
            </div>
            <div
              className="csv-body"
              style={{ width: canvasWidth, height: dataRowCount * ROW_HEIGHT }}
            >
              {visibleRows.map((dataIndex) => {
                const rowIndex = dataIndex + 1
                return (
                  <div
                    key={rowIndex}
                    className="csv-row"
                    role="row"
                    aria-rowindex={rowIndex + 1}
                    style={{
                      top: dataIndex * ROW_HEIGHT,
                      width: canvasWidth,
                      height: ROW_HEIGHT,
                    }}
                  >
                    <div
                      className="csv-rownum"
                      role="rowheader"
                      style={{ width: rowNumberWidth, height: ROW_HEIGHT }}
                    >
                      {dataIndex + 1}
                    </div>
                    {visibleColumns.map((column) => {
                      const value = cellValue(rowIndex, column.index)
                      const isSelected =
                        selection?.row === rowIndex && selection.column === column.index
                      const isEditing =
                        editing?.row === rowIndex && editing.column === column.index
                      return (
                        <div
                          key={column.index}
                          id={`${gridId}-r${rowIndex}-c${column.index}`}
                          className="csv-cell"
                          role="gridcell"
                          aria-colindex={column.index + 1}
                          aria-selected={isSelected || undefined}
                          data-csv-row={rowIndex}
                          data-csv-column={column.index}
                          data-selected={isSelected || undefined}
                          style={{ left: column.left, width: column.width, height: ROW_HEIGHT }}
                          title={value}
                          onPointerDown={(event) => onCellPointerDown(event, rowIndex, column.index)}
                          onDoubleClick={() => beginEditing(rowIndex, column.index)}
                        >
                          {isEditing ? renderEditor(rowIndex, column.index) : value}
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      ) : errorMessage !== null ? (
        <div className="csv-state" role="alert">
          <p className="csv-state-title">{errorMessage}</p>
          <p className="csv-state-detail">
            {t('Switch to Source to edit the raw text, or choose another delimiter.')}
          </p>
        </div>
      ) : (
        <div className="csv-state">
          <p className="csv-state-title">{t('This file is empty.')}</p>
        </div>
      )}

      <div className="csv-footer">
        <span className="csv-footer-count">
          {t('{rows} rows · {columns} columns', {
            rows: dataRowCount,
            columns: document?.columnCount ?? 0,
          })}
        </span>
        {editAlert !== null ? (
          <span className="csv-footer-error" role="alert">{editAlert}</span>
        ) : null}
        <label className="csv-delimiter">
          <span>{t('Delimiter')}</span>
          <select
            value={delimiterChoice}
            aria-label={t('Delimiter')}
            onChange={(event) => changeDelimiter(event.currentTarget.value as CsvDelimiterChoice)}
          >
            <option value="auto">
              {t('Auto ({delimiter})', { delimiter: delimiterName(detectedDelimiter, t) })}
            </option>
            <option value="comma">{t('Comma')}</option>
            <option value="semicolon">{t('Semicolon')}</option>
            <option value="tab">{t('Tab')}</option>
          </select>
        </label>
      </div>
    </div>
  )
}
