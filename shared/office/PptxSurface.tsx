import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PptxViewer,
  RECOMMENDED_ZIP_LIMITS,
  type SearchHighlightHandle,
  type TextSearchResult,
} from '@aiden0z/pptx-renderer'

import { OfficeFindBar } from './OfficeFindBar'
import { OfficeShadowHost } from './OfficeShadowHost'
import { installOfficeLinkHandler, openOfficeLink, sanitizeOfficeTree } from './sanitize'
import type { OfficeSurfaceProps } from './types'

const MIN_ZOOM = 25
const MAX_ZOOM = 400

export function OfficeSurface({ bytes, fileName, labels }: OfficeSurfaceProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<PptxViewer | null>(null)
  const [nonce, setNonce] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [slide, setSlide] = useState(0)
  const [slideCount, setSlideCount] = useState(0)
  const [zoom, setZoom] = useState(100)
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<TextSearchResult[]>([])
  const [current, setCurrent] = useState(0)
  const highlightRef = useRef<SearchHighlightHandle | null>(null)

  const onReady = useCallback((_root: ShadowRoot, body: HTMLDivElement): (() => void) => {
    let cancelled = false
    let detachLinks: (() => void) | null = null
    let observer: MutationObserver | null = null
    const viewerRoot = document.createElement('div')
    viewerRoot.className = 'pptx-root'
    body.append(viewerRoot)
    setLoading(true)
    setFailed(false)
    setMatches([])
    setCurrent(0)

    void (async () => {
      try {
        const viewer = await PptxViewer.open(bytes, viewerRoot, {
          renderMode: 'list',
          fitMode: 'contain',
          zoomPercent: 100,
          externalMedia: 'block',
          lazySlides: true,
          lazyMedia: true,
          zipLimits: RECOMMENDED_ZIP_LIMITS,
          scrollContainer: scrollRef.current ?? undefined,
          listOptions: { windowed: true, initialSlides: 4, batchSize: 4 },
          onSlideChange: (index) => {
            if (!cancelled) setSlide(index)
          },
        })
        if (cancelled) {
          viewer.destroy()
          return
        }
        viewerRef.current = viewer
        sanitizeOfficeTree(viewerRoot)
        detachLinks = installOfficeLinkHandler(viewerRoot, openOfficeLink)
        observer = new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (node instanceof Element) sanitizeOfficeTree(node)
            }
          }
        })
        observer.observe(viewerRoot, { childList: true, subtree: true })
        setSlideCount(viewer.slideCount)
        setSlide(viewer.currentSlideIndex)
        setZoom(Math.round(viewer.zoomPercent))
        setLoading(false)
      } catch {
        if (!cancelled) {
          setLoading(false)
          setFailed(true)
        }
      }
    })()

    return () => {
      cancelled = true
      observer?.disconnect()
      detachLinks?.()
      highlightRef.current?.dispose()
      highlightRef.current = null
      viewerRef.current?.destroy()
      viewerRef.current = null
    }
  }, [bytes])

  // Debounced model search; the renderer never rewrites slide text for find.
  useEffect(() => {
    if (loading || failed) return
    const viewer = viewerRef.current
    const value = query.trim()
    if (viewer === null || value === '') {
      setMatches([])
      setCurrent(0)
      return
    }
    const timer = window.setTimeout(() => {
      const results = viewer.searchText(value).slice(0, 2000)
      setMatches(results)
      setCurrent(0)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [failed, loading, query])

  useEffect(() => {
    const viewer = viewerRef.current
    const result = matches[current]
    highlightRef.current?.dispose()
    highlightRef.current = null
    if (viewer === null || result === undefined) return
    let cancelled = false
    void viewer.highlightSearchResult(result).then((handle) => {
      if (cancelled) {
        handle?.dispose()
        return
      }
      highlightRef.current = handle
    })
    return () => {
      cancelled = true
    }
  }, [current, matches])

  const goToMatch = (index: number): void => {
    if (matches.length === 0) return
    setCurrent(((index % matches.length) + matches.length) % matches.length)
  }

  const changeZoom = (next: number): void => {
    const viewer = viewerRef.current
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next)))
    setZoom(clamped)
    if (viewer !== null) void viewer.setZoom(clamped)
  }

  const fit = (): void => {
    const viewer = viewerRef.current
    setZoom(100)
    if (viewer !== null) {
      void viewer.setFitMode('contain').then(() => viewer.setZoom(100))
    }
  }

  const goToSlide = (index: number): void => {
    const viewer = viewerRef.current
    if (viewer === null) return
    const clamped = Math.max(0, Math.min(index, slideCount - 1))
    void viewer.goToSlide(clamped, { behavior: 'smooth', block: 'center' })
  }

  return (
    <div className="office-preview">
      <div className="office-stage">
        <div
          ref={scrollRef}
          className="office-scroll"
          tabIndex={0}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
              event.preventDefault()
              event.stopPropagation()
              setFindOpen(true)
            } else if (event.key === 'Escape' && findOpen) {
              event.stopPropagation()
              setFindOpen(false)
            }
          }}
        >
          <OfficeShadowHost key={nonce} className="office-shadow-host" onReady={onReady} />
        </div>
        <OfficeFindBar
          open={findOpen}
          labels={labels}
          query={query}
          current={matches.length === 0 ? 0 : current + 1}
          total={matches.length}
          onQueryChange={setQuery}
          onPrevious={() => goToMatch(current - 1)}
          onNext={() => goToMatch(current + 1)}
          onClose={() => {
            setFindOpen(false)
            setQuery('')
          }}
        />
        {loading || failed ? (
          <div className={`office-overlay${failed ? ' office-overlay-error' : ''}`} role={failed ? 'alert' : 'status'}>
            {failed ? (
              <>
                <span className="office-error-title">{labels.invalidFile}</span>
                <span className="office-error-file">{fileName}</span>
                <button type="button" className="office-badge-button" onClick={() => setNonce((value) => value + 1)}>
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
        ) : null}
      </div>
      <div className="office-toolbar">
        <button
          type="button"
          className="office-icon-button"
          onClick={() => changeZoom(zoom / 1.25)}
          disabled={zoom <= MIN_ZOOM}
          title={labels.zoomOut}
          aria-label={labels.zoomOut}
        >
          −
        </button>
        <button type="button" className="office-badge-button" onClick={fit}>
          {labels.fitPage}
        </button>
        <button
          type="button"
          className="office-icon-button"
          onClick={() => changeZoom(zoom * 1.25)}
          disabled={zoom >= MAX_ZOOM}
          title={labels.zoomIn}
          aria-label={labels.zoomIn}
        >
          +
        </button>
        <span className="office-toolbar-percent">{zoom}%</span>
        <span className="office-toolbar-divider" />
        <button
          type="button"
          className="office-icon-button"
          onClick={() => setFindOpen(true)}
          disabled={loading || failed}
          title={labels.find}
          aria-label={labels.find}
        >
          ⌕
        </button>
        <span className="office-toolbar-divider" />
        <button
          type="button"
          className="office-icon-button"
          onClick={() => goToSlide(slide - 1)}
          disabled={slide <= 0}
          title={labels.previousSlide}
          aria-label={labels.previousSlide}
        >
          ‹
        </button>
        <span className="office-toolbar-count">
          {slideCount > 0 ? labels.slideOf(slide + 1, slideCount) : '–'}
        </span>
        <button
          type="button"
          className="office-icon-button"
          onClick={() => goToSlide(slide + 1)}
          disabled={slideCount === 0 || slide >= slideCount - 1}
          title={labels.nextSlide}
          aria-label={labels.nextSlide}
        >
          ›
        </button>
        <span className="office-toolbar-file" title={fileName}>{fileName}</span>
      </div>
    </div>
  )
}
