import { useEffect, useMemo, useRef, useState } from 'react'
import type { WorkBook } from 'xlsx'

import {
  MAX_PREVIEW_COLUMNS,
  MAX_PREVIEW_ROWS,
  cellText,
  columnLabel,
  columnWidths,
  readWorkbook,
  sheetInfo,
  visibleSheetNames,
} from './sheet-model'
import type { OfficeSurfaceProps } from './types'

const ROW_HEIGHT = 24
const ROW_HEADER_WIDTH = 48
const OVERSCAN_ROWS = 10

interface SheetTableProps {
  workbook: WorkBook
  sheetName: string
  labels: OfficeSurfaceProps['labels']
  viewport: { top: number; height: number }
}

function SheetTable({ workbook, sheetName, labels, viewport }: SheetTableProps) {
  const info = useMemo(() => sheetInfo(workbook, sheetName), [workbook, sheetName])
  const rows = Math.min(info.rows, MAX_PREVIEW_ROWS)
  const columns = Math.min(info.columns, MAX_PREVIEW_COLUMNS)
  const widths = useMemo(
    () => columnWidths(workbook, sheetName, columns),
    [workbook, sheetName, columns],
  )
  const totalWidth = ROW_HEADER_WIDTH + widths.reduce((total, width) => total + width, 0)

  const startRow = Math.min(
    rows,
    Math.max(0, Math.floor(viewport.top / ROW_HEIGHT) - OVERSCAN_ROWS),
  )
  const endRow = Math.min(
    rows,
    Math.max(
      startRow,
      Math.ceil((viewport.top + Math.max(viewport.height, 1)) / ROW_HEIGHT) + OVERSCAN_ROWS,
    ),
  )
  const topSpacer = startRow * ROW_HEIGHT
  const bottomSpacer = Math.max(0, (rows - endRow) * ROW_HEIGHT)

  if (rows === 0 || columns === 0) {
    return <div className="office-overlay">{labels.emptySheet}</div>
  }

  return (
    <table className="xlsx-table" style={{ width: totalWidth }}>
      <thead>
        <tr>
          <th className="xlsx-corner" style={{ width: ROW_HEADER_WIDTH }} aria-hidden="true" />
          {widths.map((width, column) => (
            <th key={column} style={{ width }} scope="col">
              {columnLabel(column)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {topSpacer > 0 ? (
          <tr className="xlsx-spacer" aria-hidden="true">
            <td colSpan={columns + 1} style={{ height: topSpacer }} />
          </tr>
        ) : null}
        {Array.from({ length: endRow - startRow }, (_, offset) => {
          const row = startRow + offset
          return (
            <tr key={row} style={{ height: ROW_HEIGHT }}>
              <th scope="row">{row + 1}</th>
              {widths.map((width, column) => {
                const text = cellText(workbook, sheetName, row, column)
                return (
                  <td key={column} style={{ width }} title={text}>
                    {text}
                  </td>
                )
              })}
            </tr>
          )
        })}
        {bottomSpacer > 0 ? (
          <tr className="xlsx-spacer" aria-hidden="true">
            <td colSpan={columns + 1} style={{ height: bottomSpacer }} />
          </tr>
        ) : null}
      </tbody>
    </table>
  )
}

export function OfficeSurface({ bytes, fileName, labels }: OfficeSurfaceProps) {
  const [workbook, setWorkbook] = useState<WorkBook | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [nonce, setNonce] = useState(0)
  const [activeSheet, setActiveSheet] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ top: 0, height: 600 })

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setFailed(false)
    setWorkbook(null)
    const timer = window.setTimeout(() => {
      try {
        const parsed = readWorkbook(bytes)
        if (cancelled) return
        const names = visibleSheetNames(parsed)
        setWorkbook(parsed)
        setActiveSheet(names[0] ?? '')
        setLoading(false)
      } catch {
        if (!cancelled) {
          setLoading(false)
          setFailed(true)
        }
      }
    }, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [bytes, nonce])

  const sheetNames = useMemo(
    () => (workbook === null ? [] : visibleSheetNames(workbook)),
    [workbook],
  )

  // The grid is windowed: track the scroll container's offset and height so
  // off-screen rows are replaced with spacer rows instead of DOM.
  useEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    // A smaller sheet must not inherit a large sheet's scroll offset.
    element.scrollTop = 0
    const update = (): void => {
      setViewport({ top: element.scrollTop, height: element.clientHeight })
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [activeSheet, workbook])
  const info = useMemo(
    () => (workbook === null || activeSheet === '' ? null : sheetInfo(workbook, activeSheet)),
    [activeSheet, workbook],
  )
  const note =
    info === null
      ? null
      : info.truncated
        ? labels.truncated
        : info.hasMerges
          ? labels.mergedNote
          : null

  if (loading || failed || workbook === null) {
    return (
      <div className="office-preview">
        <div className="office-stage">
          <div className={`office-overlay${failed ? ' office-overlay-error' : ''}`} role={failed ? 'alert' : 'status'}>
            {failed ? (
              <>
                <span className="office-error-title">{labels.invalidFile}</span>
                <span className="office-error-file">{fileName}</span>
                <button
                  type="button"
                  className="office-badge-button"
                  onClick={() => setNonce((value) => value + 1)}
                >
                  {labels.retry}
                </button>
              </>
            ) : (
              <>
                <span className="office-spinner" aria-hidden="true" />
                <span>{labels.loading}</span>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="office-preview">
      <div className="office-stage">
        <div className="xlsx-root">
          <div ref={scrollRef} className="xlsx-scroll">
            <SheetTable
              key={activeSheet}
              workbook={workbook}
              sheetName={activeSheet}
              labels={labels}
              viewport={viewport}
            />
          </div>
          <div className="xlsx-tabs" role="tablist" aria-label={fileName}>
            {sheetNames.map((name, index) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={name === activeSheet}
                className="xlsx-tab"
                onClick={() => setActiveSheet(name)}
              >
                {name}
                <span className="sr-only">
                  {labels.sheetOf(index + 1, sheetNames.length)}
                </span>
              </button>
            ))}
            {note !== null ? <span className="xlsx-note">{note}</span> : null}
          </div>
        </div>
      </div>
      <div className="office-toolbar">
        <span className="office-toolbar-count">
          {labels.sheetOf(
            Math.max(1, sheetNames.indexOf(activeSheet) + 1),
            Math.max(1, sheetNames.length),
          )}
        </span>
        <span className="office-toolbar-divider" />
        <span className="office-toolbar-file" title={fileName}>{fileName}</span>
      </div>
    </div>
  )
}
