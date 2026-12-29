import { useEffect, useRef, useState } from 'react'

import { Button } from '../ui'
import { readPlaybackState, writePlaybackState } from './playback-state'
import type { MediaPreviewProps } from './types'

type MediaFailure = 'unsupported' | 'failed'

function baseName(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return path.slice(slash + 1) || path
}

/**
 * Native audio/video playback over the authenticated media URL. The browser
 * handles decoding and range requests; this component only restores per-tab
 * playback state and shows the binary fallbacks when a codec is unsupported.
 */
export function MediaPreview({
  kind,
  src,
  fileName,
  stateKey,
  labels,
  actions,
  onRetry,
}: MediaPreviewProps) {
  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const [failure, setFailure] = useState<MediaFailure | null>(null)

  useEffect(() => {
    const media = mediaRef.current
    if (media === null) return
    setFailure(null)
    const saved = readPlaybackState(stateKey)
    let restored = false

    const restore = (): void => {
      if (restored) return
      restored = true
      const state = saved ?? { volume: 1, muted: false, position: 0, rate: 1 }
      try {
        media.volume = state.volume
        media.muted = state.muted
        media.playbackRate = state.rate
        if (Number.isFinite(media.duration)) {
          media.currentTime = Math.min(state.position, media.duration)
        }
      } catch {
        // A media element without metadata rejects these writes; defaults stay.
      }
    }

    const save = (): void => {
      // Do not overwrite a valid position with a failed element's zeroes.
      if (media.error !== null) return
      if (Number.isNaN(media.duration)) return
      writePlaybackState(stateKey, {
        volume: media.volume,
        muted: media.muted,
        position: media.ended || !Number.isFinite(media.currentTime) ? 0 : media.currentTime,
        rate: media.playbackRate,
      })
    }

    media.addEventListener('loadedmetadata', restore)
    media.addEventListener('pause', save)
    media.addEventListener('ratechange', save)
    media.addEventListener('volumechange', save)
    media.src = src
    if (media.readyState >= 1) restore()

    return () => {
      media.removeEventListener('loadedmetadata', restore)
      media.removeEventListener('pause', save)
      media.removeEventListener('ratechange', save)
      media.removeEventListener('volumechange', save)
      save()
      try {
        media.pause()
      } catch {
        // A detached element can reject pause in tests.
      }
      media.removeAttribute('src')
      media.load()
    }
  }, [src, stateKey])

  const onError = (): void => {
    setFailure(mediaRef.current?.error?.code === 4 ? 'unsupported' : 'failed')
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4">
        {failure === null ? (
          kind === 'audio' ? (
            <audio
              ref={(element) => { mediaRef.current = element }}
              controls
              preload="metadata"
              aria-label={baseName(fileName)}
              className="w-full max-w-lg"
              onError={onError}
            />
          ) : (
            <video
              ref={(element) => { mediaRef.current = element }}
              controls
              preload="metadata"
              playsInline
              aria-label={baseName(fileName)}
              className="max-h-full max-w-full bg-black"
              onError={onError}
            />
          )
        ) : (
          <div role="alert" className="flex max-w-md flex-col items-center gap-2 text-center">
            <p className="text-[12px] font-medium text-ink">
              {failure === 'unsupported' ? labels.unsupported : labels.loadFailed}
            </p>
            <p className="max-w-full break-all text-[11px] text-muted">{fileName}</p>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" variant="ghost" onClick={onRetry}>
                {labels.retry}
              </Button>
              {actions}
            </div>
          </div>
        )}
      </div>
      {failure === null && actions !== undefined ? (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-3 py-2">
          {actions}
        </div>
      ) : null}
    </div>
  )
}
