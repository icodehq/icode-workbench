import { useEffect, useState, type CSSProperties } from 'react'

export interface ImagePreviewLabels {
  fit?: string
  actual?: string
  zoomIn?: string
  zoomOut?: string
  retry?: string
  loading?: string
}

export interface ImagePreviewProps {
  /** Image URL, data URL, or null when the parent has a fallback to show. */
  src: string | null
  name: string
  size: number
  maxBytes: number
  onRetry?: () => void
  fallbackTitle?: string
  fallbackDetail?: string
  errorTitle?: string
  errorDetail?: string
  labels?: ImagePreviewLabels
  className?: string
}

const DEFAULTS: Required<ImagePreviewLabels> = {
  fit: 'Fit',
  actual: '1:1',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  retry: 'Retry',
  loading: 'Loading image…',
}

const CHECKERBOARD: CSSProperties = {
  backgroundImage:
    'conic-gradient(rgba(127,127,127,0.16) 25%, transparent 0 50%, rgba(127,127,127,0.16) 0 75%, transparent 0)',
  backgroundSize: '16px 16px',
}

function formatSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return ''
  if (size < 1024) return `${size} B`
  const kb = size / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

function Fallback({
  title,
  detail,
  onRetry,
  retryLabel,
}: {
  title: string
  detail?: string
  onRetry?: () => void
  retryLabel: string
}) {
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-8 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9" r="1.5" />
          <path d="m21 15-4.4-4.4a2 2 0 0 0-2.8 0L4 20" />
        </svg>
      </span>
      <p className="max-w-[42ch] text-[12px] font-medium text-ink">{title}</p>
      {detail !== undefined && detail !== '' ? (
        <p className="max-w-[48ch] text-[11px] leading-relaxed text-muted">{detail}</p>
      ) : null}
      {onRetry !== undefined ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-1 h-7 rounded border border-line bg-panel px-2.5 text-[11px] text-ink transition-colors hover:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          {retryLabel}
        </button>
      ) : null}
    </div>
  )
}

/** Read-only image surface with fit, 1:1, and zoom controls. */
export function ImagePreview({
  src,
  name,
  size,
  maxBytes,
  onRetry,
  fallbackTitle,
  fallbackDetail,
  errorTitle,
  errorDetail,
  labels,
  className = '',
}: ImagePreviewProps) {
  const text = { ...DEFAULTS, ...labels }
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState<number | 'fit'>('fit')

  useEffect(() => {
    setNatural(null)
    setLoaded(false)
    setFailed(false)
    setZoom('fit')
  }, [src])

  if (src === null) {
    return (
      <Fallback
        title={fallbackTitle ?? 'Preview unavailable'}
        detail={fallbackDetail}
        onRetry={onRetry}
        retryLabel={text.retry}
      />
    )
  }
  if (size > maxBytes) {
    return (
      <Fallback
        title={fallbackTitle ?? 'Image is too large to preview'}
        detail={fallbackDetail ?? `${formatSize(size)} · limit ${formatSize(maxBytes)}`}
        retryLabel={text.retry}
      />
    )
  }
  if (failed) {
    return (
      <Fallback
        title={errorTitle ?? 'Could not load this image'}
        detail={errorDetail ?? name}
        onRetry={onRetry}
        retryLabel={text.retry}
      />
    )
  }

  const imageStyle: CSSProperties = zoom === 'fit' || natural === null
    ? { maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto' }
    : { width: natural.width * zoom, height: natural.height * zoom, maxWidth: 'none', maxHeight: 'none' }

  return (
    <div className={`flex h-full min-h-0 flex-col ${className}`}>
      <div className="flex h-9 shrink-0 flex-wrap items-center gap-1 border-b border-line/70 px-3">
        <button
          type="button"
          aria-pressed={zoom === 'fit'}
          onClick={() => setZoom('fit')}
          className={`h-6 rounded px-1.5 text-[10px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
            zoom === 'fit' ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
          }`}
        >
          {text.fit}
        </button>
        <button
          type="button"
          disabled={natural === null}
          aria-pressed={zoom === 1}
          onClick={() => setZoom(1)}
          className={`h-6 rounded px-1.5 text-[10px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40 ${
            zoom === 1 ? 'bg-panel-raised text-ink' : 'text-muted hover:bg-panel-raised hover:text-ink'
          }`}
        >
          {text.actual}
        </button>
        <span className="mx-1 h-3 w-px bg-line" aria-hidden="true" />
        <button
          type="button"
          disabled={natural === null || zoom === 0.1}
          aria-label={text.zoomOut}
          title={text.zoomOut}
          onClick={() => setZoom((current) => {
            const value = current === 'fit' ? 1 : current
            return Math.max(0.1, Math.round((value / 1.25) * 100) / 100)
          })}
          className="grid h-6 w-6 place-items-center rounded text-[13px] leading-none text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40"
        >
          <span aria-hidden="true">−</span>
        </button>
        <span className="min-w-[38px] text-center font-mono text-[10px] tabular-nums text-muted">
          {zoom === 'fit' ? text.fit : `${Math.round(zoom * 100)}%`}
        </span>
        <button
          type="button"
          disabled={natural === null || zoom === 8}
          aria-label={text.zoomIn}
          title={text.zoomIn}
          onClick={() => setZoom((current) => {
            const value = current === 'fit' ? 1 : current
            return Math.min(8, Math.round(value * 1.25 * 100) / 100)
          })}
          className="grid h-6 w-6 place-items-center rounded text-[13px] leading-none text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-40"
        >
          <span aria-hidden="true">+</span>
        </button>
        {natural !== null ? (
          <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-muted">
            {natural.width} × {natural.height}
          </span>
        ) : (
          <span className="ml-auto shrink-0 text-[10px] text-muted">{formatSize(size)}</span>
        )}
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto" style={CHECKERBOARD}>
        <div className="flex min-h-full min-w-full items-center justify-center p-4">
          <img
            src={src}
            alt={name}
            draggable={false}
            decoding="async"
            onLoad={(event) => {
              const image = event.currentTarget
              setNatural({ width: image.naturalWidth, height: image.naturalHeight })
              setLoaded(true)
            }}
            onError={() => setFailed(true)}
            className={`select-none transition-opacity duration-150 motion-reduce:transition-none ${loaded ? 'opacity-100' : 'opacity-0'}`}
            style={imageStyle}
          />
        </div>
        {!loaded ? (
          <span className="pointer-events-none absolute inset-0 grid place-items-center text-[11px] text-muted">
            {text.loading}
          </span>
        ) : null}
      </div>
    </div>
  )
}
