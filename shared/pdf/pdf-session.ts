import type { PDFDocumentProxy } from 'pdfjs-dist'
import {
  EventBus,
  LinkTarget,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
} from 'pdfjs-dist/web/pdf_viewer.mjs'

import {
  applyPdfScalePreference,
  readStoredPdfScale,
  stepPdfScalePreference,
  writeStoredPdfScale,
  type PdfScalePreference,
} from './pdf-scale'
import {
  buildPdfScrollDestination,
  clampPdfViewPosition,
  createPdfViewPositionRecorder,
  getPdfViewPosition,
  type PdfScrollDestination,
} from './pdf-scroll'

// Adapted from Orca (MIT, Lovecast Inc.) pdf-viewer-session.ts, minus the
// editable forms, Orca commands, and store. iCode viewers are read-only.

const PAGE_WIDTH_REFIT_SETTLE_MS = 150

// Push buttons stay live: they are links, and a reset only changes this view's copy.
const FORM_FIELD_SELECTOR =
  '.textWidgetAnnotation, .choiceWidgetAnnotation, .checkBox, .radioButton'

const USER_SCROLL_INPUT_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

function watchUserScrollInput(container: HTMLElement, onInput: () => void): () => void {
  for (const type of USER_SCROLL_INPUT_EVENTS) {
    container.addEventListener(type, onInput, { passive: true })
  }
  return () => {
    for (const type of USER_SCROLL_INPUT_EVENTS) {
      container.removeEventListener(type, onInput)
    }
  }
}

export interface PdfViewerSessionOptions {
  container: HTMLDivElement
  viewerDiv: HTMLDivElement
  doc: PDFDocumentProxy
  scaleKey?: string
  scrollKey?: string
  onScaleChanging: (scale: number) => void
  onPageChanging: (page: number) => void
  onPagesCount: (count: number) => void
}

export interface PdfViewerSession {
  eventBus: EventBus
  dispose: () => void
  zoomIn: () => void
  zoomOut: () => void
  fitWidth: () => void
  goToPage: (page: number) => void
}

export function createPdfViewerSession({
  container,
  viewerDiv,
  doc,
  scaleKey,
  scrollKey,
  onScaleChanging,
  onPageChanging,
  onPagesCount,
}: PdfViewerSessionOptions): PdfViewerSession {
  let cancelled = false
  const eventBus = new EventBus()
  const linkService = new PDFLinkService({
    eventBus,
    externalLinkTarget: LinkTarget.BLANK,
    externalLinkRel: 'noopener noreferrer nofollow',
  })
  const findController = new PDFFindController({ linkService, eventBus })
  const abortController = new AbortController()
  // pdf.js accepts abortSignal at runtime; its type declaration omits it.
  const viewerOptions = {
    container,
    viewer: viewerDiv,
    eventBus,
    linkService,
    findController,
    textLayerMode: 1,
    removePageBorders: true,
    abortSignal: abortController.signal,
  }
  const viewer = new PDFViewer(viewerOptions)
  linkService.setViewer(viewer)

  let preference: PdfScalePreference = readStoredPdfScale(scaleKey)
  const recordScale = (next: PdfScalePreference): void => {
    preference = next
    writeStoredPdfScale(scaleKey, next)
  }

  const handleScaleChanging = (evt: { scale: number }): void => {
    if (!cancelled) onScaleChanging(evt.scale)
  }
  const handlePageChanging = (evt: { pageNumber: number }): void => {
    if (!cancelled) onPageChanging(evt.pageNumber)
  }
  eventBus.on('scalechanging', handleScaleChanging)
  eventBus.on('pagechanging', handlePageChanging)

  const recorder =
    scrollKey !== undefined && scrollKey !== ''
      ? createPdfViewPositionRecorder(scrollKey)
      : null
  let restored: PdfScrollDestination | null = null
  let userMoved = false
  let detachInputWatcher: (() => void) | null = null
  const stopWatchingInput = (): void => {
    detachInputWatcher?.()
    detachInputWatcher = null
  }
  const markUserMoved = (): void => {
    userMoved = true
    stopWatchingInput()
    recorder?.arm()
  }

  let visibilityObserver: ResizeObserver | null = null
  const disconnectVisibilityObserver = (): void => {
    visibilityObserver?.disconnect()
    visibilityObserver = null
  }

  // A hidden pane becoming visible fires no scroll or resize event.
  const observeVisibility = (): void => {
    if (visibilityObserver !== null) return
    visibilityObserver = new ResizeObserver(() => {
      if (container.clientHeight > 0) handlePagesLoaded()
    })
    visibilityObserver.observe(container)
  }

  const handlePagesInit = (): void => {
    // pdf.js drops a preset scale set before its page views exist.
    applyPdfScalePreference(viewer, preference)
    onPagesCount(viewer.pagesCount)
    onPageChanging(viewer.currentPageNumber)
    onScaleChanging(viewer.currentScale)
    const cached = getPdfViewPosition(scrollKey)
    const clamped = cached ? clampPdfViewPosition(cached, viewer.pagesCount) : null
    if (clamped === null) {
      recorder?.arm()
      return
    }
    restored = buildPdfScrollDestination(clamped)
    viewer.scrollPageIntoView(restored)
    // Provisional restore events must not overwrite the cached position.
    detachInputWatcher = watchUserScrollInput(container, markUserMoved)
  }

  function handlePagesLoaded(): void {
    // A hidden viewer cannot restore; keep its recorder disarmed until visible.
    if (container.clientHeight === 0) {
      observeVisibility()
      return
    }
    disconnectVisibilityObserver()
    const destination = restored
    restored = null
    stopWatchingInput()
    if (cancelled) return
    if (destination !== null && !userMoved) {
      viewer.scrollPageIntoView(destination)
      // Recompute pdf.js's location so the next zoom preserves the offset.
      viewer.update()
    }
    recorder?.arm()
  }

  let refitTimer: ReturnType<typeof setTimeout> | null = null
  const refitPageWidth = (): void => {
    refitTimer = null
    // A hidden pane measures zero wide and would fit pages to nothing.
    if (
      container.clientWidth > 0 &&
      viewer.pagesCount > 0 &&
      viewer.currentScaleValue === 'page-width'
    ) {
      viewer.currentScaleValue = 'page-width'
    }
  }
  const fitWidthObserver = new ResizeObserver(() => {
    if (refitTimer !== null) clearTimeout(refitTimer)
    refitTimer = setTimeout(refitPageWidth, PAGE_WIDTH_REFIT_SETTLE_MS)
  })
  // Border-box ignores the scrollbar a refit can toggle, which would loop.
  fitWidthObserver.observe(container, { box: 'border-box' })

  // inert, not AnnotationMode.ENABLE: that mode prints password values as text.
  const handleAnnotationLayerRendered = (evt: {
    source: { annotationLayer?: { div?: HTMLElement | null } | null }
  }): void => {
    for (const field of evt.source.annotationLayer?.div?.querySelectorAll(FORM_FIELD_SELECTOR) ??
      []) {
      field.setAttribute('inert', '')
    }
  }

  const handleUpdateViewArea = (evt: { location?: unknown }): void => {
    recorder?.record(evt.location)
  }

  eventBus.on('annotationlayerrendered', handleAnnotationLayerRendered)
  eventBus.on('pagesinit', handlePagesInit)
  eventBus.on('pagesloaded', handlePagesLoaded)
  eventBus.on('updateviewarea', handleUpdateViewArea)
  // Finding a match moves the reader without input on the scroll container.
  eventBus.on('find', markUserMoved)

  const dispose = (): void => {
    if (cancelled) return
    cancelled = true
    stopWatchingInput()
    disconnectVisibilityObserver()
    fitWidthObserver.disconnect()
    if (refitTimer !== null) {
      clearTimeout(refitTimer)
      refitTimer = null
    }
    recorder?.dispose()
    eventBus.off('annotationlayerrendered', handleAnnotationLayerRendered)
    eventBus.off('pagesinit', handlePagesInit)
    eventBus.off('pagesloaded', handlePagesLoaded)
    eventBus.off('updateviewarea', handleUpdateViewArea)
    eventBus.off('find', markUserMoved)
    eventBus.off('scalechanging', handleScaleChanging)
    eventBus.off('pagechanging', handlePageChanging)
    try {
      // pdf.js accepts null to detach, but its declaration omits it.
      viewer.setDocument(null as unknown as PDFDocumentProxy)
    } finally {
      // setDocument(null) does not release pdf.js's scroll listener/observer.
      abortController.abort()
      // The default localization service owns a separate MutationObserver.
      void viewer.l10n?.destroy().catch(() => {})
    }
  }

  try {
    viewer.setDocument(doc)
    linkService.setDocument(doc)
    findController.setDocument(doc)
    // The stored scale is applied on `pagesinit`, once page views exist;
    // applying it here makes pdf.js scroll to a page view that is not built.
  } catch (error) {
    dispose()
    throw error
  }

  return {
    eventBus,
    dispose,
    zoomIn: () => {
      const next = stepPdfScalePreference(viewer.currentScale, 'in')
      viewer.currentScale = next.scale
      recordScale(next.preference)
      onScaleChanging(next.scale)
    },
    zoomOut: () => {
      const next = stepPdfScalePreference(viewer.currentScale, 'out')
      viewer.currentScale = next.scale
      recordScale(next.preference)
      onScaleChanging(next.scale)
    },
    fitWidth: () => {
      viewer.currentScaleValue = 'page-width'
      recordScale('page-width')
      onScaleChanging(viewer.currentScale)
    },
    goToPage: (page) => {
      const clamped = Math.min(Math.max(1, Math.floor(page)), viewer.pagesCount)
      if (clamped < 1) return
      viewer.currentPageNumber = clamped
      viewer.scrollPageIntoView({ pageNumber: clamped })
    },
  }
}
