import { useCallback, useEffect, useRef, useState } from 'react'
import { getDocument, type PDFDocumentLoadingTask } from 'pdfjs-dist'
import 'pdfjs-dist/web/pdf_viewer.css'
import type { EventBus } from 'pdfjs-dist/web/pdf_viewer.mjs'

import { PDF_RANGE_CHUNK_BYTES } from '../client/pdf-kinds'
import { PdfFindBar } from './PdfFindBar'
import { configurePdfWorker, pdfVendorURL } from './pdf-assets'
import { PdfRangeError, PdfSourceChangedError } from './pdf-range'
import { PDF_MAX_SCALE, PDF_MIN_SCALE } from './pdf-scale'
import { createPdfViewerSession, type PdfViewerSession } from './pdf-session'
import { PdfRangeTransport } from './range-transport'
import type { PdfLabels, PdfPreviewProps } from './types'
import './pdf.css'

// Adapted from Orca (MIT, Lovecast Inc.) PdfViewer.tsx and pdf-document-loader,
// with its IPC grants, editable forms, and app store replaced by iCode's
// host range callback. Read-only: no form editing, scripting, or saving.

configurePdfWorker()

type PdfErrorKind = 'password' | 'invalid' | 'changed' | 'range' | 'failed'

function classifyError(error: unknown): PdfErrorKind {
  if (error instanceof PdfSourceChangedError) return 'changed'
  if (error instanceof PdfRangeError) return 'range'
  const name = error instanceof Error ? error.name : ''
  if (name === 'PasswordException') return 'password'
  if (name === 'InvalidPDFException' || name === 'MissingPDFException') return 'invalid'
  return 'failed'
}

function errorMessage(kind: PdfErrorKind, labels: PdfLabels): string {
  switch (kind) {
    case 'password':
      return labels.passwordProtected
    case 'invalid':
      return labels.invalidPdf
    case 'changed':
      return labels.changedOnDisk
    case 'range':
      return labels.rangeFailed
    default:
      return labels.loadFailed
  }
}

function IconZoom({ direction }: { direction: 'in' | 'out' }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M5 7h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      {direction === 'in' ? (
        <path d="M7 5v4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      ) : null}
    </svg>
  )
}

function IconFitWidth() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
      <path
        d="M2 8h12M4 6L2 8l2 2M12 6l2 2-2 2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function IconSearch() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

export function PdfPreview({
  size,
  etag,
  readRange,
  labels,
  fileName,
  scaleKey,
  scrollKey,
}: PdfPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerDivRef = useRef<HTMLDivElement>(null)
  const sessionRef = useRef<PdfViewerSession | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [errorKind, setErrorKind] = useState<PdfErrorKind | null>(null)
  const [scale, setScale] = useState(1)
  const [pageNumber, setPageNumber] = useState(1)
  const [pagesCount, setPagesCount] = useState(0)
  const [findOpen, setFindOpen] = useState(false)
  const [findBus, setFindBus] = useState<EventBus | null>(null)

  useEffect(() => {
    const container = containerRef.current
    const viewerDiv = viewerDivRef.current
    if (container === null || viewerDiv === null) return
    let cancelled = false
    let task: PDFDocumentLoadingTask | null = null
    let session: PdfViewerSession | null = null
    let transport: PdfRangeTransport | null = null

    setErrorKind(null)
    setLoading(true)
    setFindOpen(false)
    setFindBus(null)
    setPagesCount(0)
    setPageNumber(1)

    const destroy = (): void => {
      if (session !== null) {
        session.dispose()
        session = null
        sessionRef.current = null
      }
      if (transport !== null) {
        transport.abort()
        transport = null
      }
      if (task !== null) {
        void task.destroy().catch(() => {})
        task = null
      }
    }
    const fail = (error: unknown): void => {
      if (cancelled) return
      destroy()
      setErrorKind(classifyError(error))
      setLoading(false)
    }

    // pdf.js reads the file only through this transport, so every page is a
    // bounded host range read.
    transport = new PdfRangeTransport(size, readRange, fail)
    let loadingTask: PDFDocumentLoadingTask
    try {
      loadingTask = getDocument({
        range: transport,
        // One 1 MiB read per pdf.js chunk. Fetch on demand: a remote host
        // must not push an entire large PDF just to show the first page.
        rangeChunkSize: PDF_RANGE_CHUNK_BYTES,
        disableAutoFetch: true,
        cMapUrl: pdfVendorURL('cmaps/'),
        cMapPacked: true,
        standardFontDataUrl: pdfVendorURL('standard_fonts/'),
        wasmUrl: pdfVendorURL('wasm/'),
        iccUrl: pdfVendorURL('iccs/'),
        // The desktop app serves assets from the icode:// scheme; main-thread
        // fetching is deterministic there and under a web context path.
        useWorkerFetch: false,
        useSystemFonts: true,
        enableXfa: false,
      })
    } catch (error) {
      fail(error)
      return
    }
    task = loadingTask
    loadingTask.promise.then(
      (doc) => {
        if (cancelled) {
          void loadingTask.destroy().catch(() => {})
          return
        }
        try {
          session = createPdfViewerSession({
            container,
            viewerDiv,
            doc,
            scaleKey,
            scrollKey,
            onScaleChanging: (next) => {
              if (!cancelled) setScale(next)
            },
            onPageChanging: (page) => {
              if (!cancelled) setPageNumber(page)
            },
            onPagesCount: (count) => {
              if (!cancelled) setPagesCount(count)
            },
          })
          sessionRef.current = session
          setFindBus(session.eventBus)
          setLoading(false)
        } catch (error) {
          fail(error)
        }
      },
      (error: unknown) => fail(error),
    )

    return () => {
      cancelled = true
      destroy()
    }
  }, [attempt, etag, readRange, scaleKey, scrollKey, size])

  const openFind = useCallback(() => setFindOpen(true), [])
  const closeFind = useCallback(() => {
    findBus?.dispatch('findbarclose', { source: null })
    setFindOpen(false)
  }, [findBus])

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        event.stopPropagation()
        openFind()
        return
      }
      if (event.key === 'Escape' && findOpen) {
        event.stopPropagation()
        closeFind()
      }
    },
    [closeFind, findOpen, openFind],
  )

  const zoomPercent = Math.round(scale * 100)
  const errorText = errorKind === null ? null : errorMessage(errorKind, labels)

  return (
    <div className="pdf-preview" aria-busy={loading} onKeyDown={handleKeyDown}>
      <div className="pdf-stage">
        <div className="pdf-canvas-host">
          <div ref={containerRef} className="pdf-scroll-container" tabIndex={0}>
            <div ref={viewerDivRef} className="pdfViewer" />
          </div>
        </div>
        <PdfFindBar open={findOpen} eventBus={findBus} labels={labels} onClose={closeFind} />
        {loading && errorKind === null ? (
          <div className="pdf-overlay" role="status">
            <span className="pdf-spinner" aria-hidden="true" />
            <span>{labels.loading}</span>
          </div>
        ) : null}
        {errorText !== null ? (
          <div className="pdf-overlay pdf-overlay-error" role="alert">
            <span className="pdf-error-title">{errorText}</span>
            <span className="pdf-error-file">{fileName}</span>
            <button
              type="button"
              className="pdf-retry-button"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {labels.retry}
            </button>
          </div>
        ) : null}
      </div>
      <div className="pdf-toolbar">
        <button
          type="button"
          className="pdf-icon-button"
          onClick={() => sessionRef.current?.zoomOut()}
          disabled={errorKind !== null || scale <= PDF_MIN_SCALE}
          title={labels.zoomOut}
          aria-label={labels.zoomOut}
        >
          <IconZoom direction="out" />
        </button>
        <button
          type="button"
          className="pdf-icon-button"
          onClick={() => sessionRef.current?.fitWidth()}
          disabled={errorKind !== null}
          title={labels.fitWidth}
          aria-label={labels.fitWidth}
        >
          <IconFitWidth />
        </button>
        <button
          type="button"
          className="pdf-icon-button"
          onClick={() => sessionRef.current?.zoomIn()}
          disabled={errorKind !== null || scale >= PDF_MAX_SCALE}
          title={labels.zoomIn}
          aria-label={labels.zoomIn}
        >
          <IconZoom direction="in" />
        </button>
        <span className="pdf-toolbar-percent">{zoomPercent}%</span>
        <span className="pdf-toolbar-divider" />
        <button
          type="button"
          className="pdf-icon-button"
          onClick={openFind}
          disabled={errorKind !== null}
          title={labels.find}
          aria-label={labels.find}
        >
          <IconSearch />
        </button>
        <span className="pdf-toolbar-divider" />
        <button
          type="button"
          className="pdf-icon-button"
          onClick={() => sessionRef.current?.goToPage(pageNumber - 1)}
          disabled={errorKind !== null || pageNumber <= 1}
          title={labels.previousPage}
          aria-label={labels.previousPage}
        >
          <span aria-hidden="true">‹</span>
        </button>
        <span className="pdf-toolbar-pages">
          {pagesCount > 0 ? labels.pageOf(pageNumber, pagesCount) : '–'}
        </span>
        <button
          type="button"
          className="pdf-icon-button"
          onClick={() => sessionRef.current?.goToPage(pageNumber + 1)}
          disabled={errorKind !== null || pagesCount === 0 || pageNumber >= pagesCount}
          title={labels.nextPage}
          aria-label={labels.nextPage}
        >
          <span aria-hidden="true">›</span>
        </button>
        <span className="pdf-toolbar-file" title={fileName}>
          {fileName}
        </span>
      </div>
    </div>
  )
}
