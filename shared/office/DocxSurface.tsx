import { useCallback, useEffect, useRef, useState } from 'react'
import { renderAsync } from 'docx-preview'

import { OfficeFindBar } from './OfficeFindBar'
import { OfficeShadowHost } from './OfficeShadowHost'
import {
  installOfficeLinkHandler,
  openOfficeLink,
  sanitizeOfficeCss,
  sanitizeOfficeTree,
} from './sanitize'
import type { OfficeSurfaceProps } from './types'

// Adapted from the MIT-licensed Orca Word Document Viewer
// (stablyai/orca-plugins, plugins/docx): page layout, altChunk disabling, a
// targeted sanitizer, and the find/highlight approach.
const RENDER_OPTIONS = {
  inWrapper: true,
  breakPages: true,
  ignoreLastRenderedPageBreak: true,
  renderHeaders: true,
  renderFooters: true,
  renderFootnotes: true,
  renderEndnotes: true,
  renderAltChunks: false,
  renderComments: false,
  renderChanges: false,
  experimental: false,
  useBase64URL: true,
}

const MIN_ZOOM = 0.25
const MAX_ZOOM = 4

interface TextPiece {
  node: Text
  start: number
  end: number
}

function supportsHighlights(): boolean {
  return typeof Highlight !== 'undefined' && typeof CSS !== 'undefined' && 'highlights' in CSS
}

function findRanges(root: HTMLElement, query: string): Range[] {
  if (query === '' || root.isConnected === false) return []
  const pieces: TextPiece[] = []
  let text = ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Text) || node.data === '') continue
    pieces.push({ node, start: text.length, end: text.length + node.data.length })
    text += node.data
  }
  const needle = query.toLowerCase()
  const haystack = text.toLowerCase()
  const ranges: Range[] = []
  let from = 0
  while (ranges.length < 2000) {
    const index = haystack.indexOf(needle, from)
    if (index < 0) break
    const start = pointAt(pieces, index)
    const end = pointAt(pieces, index + needle.length)
    if (start !== null && end !== null) {
      const range = document.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      ranges.push(range)
    }
    from = index + Math.max(1, needle.length)
  }
  return ranges
}

function pointAt(pieces: TextPiece[], offset: number): { node: Text; offset: number } | null {
  for (const piece of pieces) {
    if (offset >= piece.start && offset <= piece.end) {
      return { node: piece.node, offset: Math.min(offset - piece.start, piece.node.data.length) }
    }
  }
  return null
}

function applyHighlights(ranges: Range[], current: number): void {
  if (!supportsHighlights()) return
  const registry = CSS.highlights
  if (ranges.length === 0) {
    registry.delete('office-find')
    registry.delete('office-find-current')
    return
  }
  registry.set('office-find', new Highlight(...ranges))
  const active = ranges[current]
  if (active !== undefined) registry.set('office-find-current', new Highlight(active))
  else registry.delete('office-find-current')
}

function clearHighlights(): void {
  if (!supportsHighlights()) return
  CSS.highlights.delete('office-find')
  CSS.highlights.delete('office-find-current')
}

function promoteFontFaces(styleHost: HTMLElement, fontHost: HTMLElement | null): void {
  if (fontHost === null) return
  const rules: string[] = []
  for (const style of styleHost.querySelectorAll('style')) {
    try {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(style.textContent ?? '')
      for (const rule of sheet.cssRules) {
        if (rule.type === CSSRule.FONT_FACE_RULE) rules.push(rule.cssText)
      }
    } catch {
      // A malformed sheet is already sanitized; skip font promotion.
    }
  }
  fontHost.textContent = sanitizeOfficeCss(rules.join('\n'))
}

export function OfficeSurface({ bytes, fileName, labels }: OfficeSurfaceProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const fontHostRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [nonce, setNonce] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [fit, setFit] = useState(true)
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<Range[]>([])
  const [current, setCurrent] = useState(0)

  const fitWidth = useCallback((): void => {
    const container = scrollRef.current
    const body = bodyRef.current
    if (container === null || body === null) return
    const page = body.querySelector('section.docx')
    if (!(page instanceof HTMLElement)) return
    const intrinsic = page.getBoundingClientRect().width / zoom
    if (!Number.isFinite(intrinsic) || intrinsic <= 0) return
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (container.clientWidth - 48) / intrinsic))
    setZoom(next)
  }, [zoom])

  useEffect(() => {
    if (!fit) return
    const container = scrollRef.current
    if (container === null) return
    const observer = new ResizeObserver(() => fitWidth())
    observer.observe(container)
    return () => observer.disconnect()
  }, [fit, fitWidth, loading])

  useEffect(() => {
    const rangeRoot = bodyRef.current
    if (rangeRoot === null || query.trim() === '') {
      setMatches([])
      setCurrent(0)
      applyHighlights([], 0)
      return
    }
    const ranges = findRanges(rangeRoot, query.trim())
    setMatches(ranges)
    setCurrent(0)
    applyHighlights(ranges, 0)
  }, [query, loading])

  useEffect(() => () => clearHighlights(), [])

  const scrollToMatch = (index: number): void => {
    const range = matches[index]
    const container = scrollRef.current
    if (range === undefined || container === null) return
    const rect = range.getBoundingClientRect()
    const bounds = container.getBoundingClientRect()
    if (rect.top < bounds.top + 40 || rect.bottom > bounds.bottom - 40) {
      container.scrollTop += rect.top - bounds.top - 60
    }
  }

  const goToMatch = (index: number): void => {
    if (matches.length === 0) return
    const next = ((index % matches.length) + matches.length) % matches.length
    setCurrent(next)
    applyHighlights(matches, next)
    scrollToMatch(next)
  }

  const onReady = useCallback((root: ShadowRoot, body: HTMLDivElement): (() => void) => {
    let cancelled = false
    let detachLinks: (() => void) | null = null
    const styleHost = document.createElement('div')
    root.append(styleHost)
    setLoading(true)
    setFailed(false)
    void (async () => {
      try {
        await renderAsync(bytes, body, styleHost, RENDER_OPTIONS)
        if (cancelled) return
        sanitizeOfficeTree(body)
        sanitizeOfficeTree(styleHost)
        promoteFontFaces(styleHost, fontHostRef.current)
        detachLinks = installOfficeLinkHandler(body, openOfficeLink)
        bodyRef.current = body
        setLoading(false)
        requestAnimationFrame(() => fitWidth())
      } catch {
        if (!cancelled) {
          setLoading(false)
          setFailed(true)
        }
      }
    })()
    return () => {
      cancelled = true
      detachLinks?.()
      bodyRef.current = null
      clearHighlights()
    }
  }, [bytes, fitWidth])

  const changeZoom = (next: number, keepFit: boolean): void => {
    setFit(keepFit)
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)))
  }

  const zoomPercent = Math.round(zoom * 100)

  return (
    <div className="office-preview">
      <div className="office-stage">
        <div
          ref={scrollRef}
          className="office-scroll"
          tabIndex={0}
          style={{ '--office-docx-zoom': zoom } as React.CSSProperties}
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
          <OfficeShadowHost
            key={nonce}
            className="office-shadow-host"
            onReady={onReady}
          />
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
        <div ref={fontHostRef} hidden />
      </div>
      <div className="office-toolbar">
        <button
          type="button"
          className="office-icon-button"
          onClick={() => changeZoom(zoom / 1.25, false)}
          disabled={zoom <= MIN_ZOOM}
          title={labels.zoomOut}
          aria-label={labels.zoomOut}
        >
          −
        </button>
        <button
          type="button"
          className="office-badge-button"
          aria-pressed={fit}
          onClick={() => {
            setFit(true)
            requestAnimationFrame(() => fitWidth())
          }}
        >
          {labels.fitWidth}
        </button>
        <button
          type="button"
          className="office-icon-button"
          onClick={() => changeZoom(zoom * 1.25, false)}
          disabled={zoom >= MAX_ZOOM}
          title={labels.zoomIn}
          aria-label={labels.zoomIn}
        >
          +
        </button>
        <span className="office-toolbar-percent">{zoomPercent}%</span>
        <span className="office-toolbar-divider" />
        <button
          type="button"
          className="office-icon-button"
          onClick={() => setFindOpen(true)}
          disabled={!supportsHighlights()}
          title={labels.find}
          aria-label={labels.find}
        >
          ⌕
        </button>
        <span className="office-toolbar-file" title={fileName}>{fileName}</span>
      </div>
    </div>
  )
}
