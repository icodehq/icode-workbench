import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MediaPreview } from './MediaPreview'
import { resetPlaybackStatesForTests, writePlaybackState } from './playback-state'
import type { MediaLabels } from './types'

const labels: MediaLabels = {
  unsupported: 'This media format is not supported in the preview.',
  loadFailed: 'Could not load this media file.',
  retry: 'Retry',
}

describe('MediaPreview', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    resetPlaybackStatesForTests()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    resetPlaybackStatesForTests()
    vi.restoreAllMocks()
  })

  async function render(kind: 'audio' | 'video' = 'video', onRetry = vi.fn()): Promise<void> {
    await act(async () => {
      root.render(createElement(MediaPreview, {
        kind,
        src: 'http://test.local/v1/file/media?path=clip.mp4',
        fileName: 'clips/clip.mp4',
        stateKey: 'host\0worktree\0clips/clip.mp4',
        labels,
        actions: createElement('button', { type: 'button' }, 'Download'),
        onRetry,
      }))
    })
  }

  it('renders native controls without autoplay', async () => {
    await render('video')
    const video = container.querySelector('video')
    expect(video).not.toBeNull()
    expect(video?.controls).toBe(true)
    expect(video?.preload).toBe('metadata')
    expect(video?.autoplay).toBe(false)
    expect(video?.getAttribute('aria-label')).toBe('clip.mp4')
    expect(video?.getAttribute('src')).toContain('/file/media?path=clip.mp4')
    expect(container.querySelector('audio')).toBeNull()
  })

  it('renders an audio element for audio kinds', async () => {
    await render('audio')
    expect(container.querySelector('audio')).not.toBeNull()
    expect(container.querySelector('video')).toBeNull()
  })

  it('restores volume, mute, rate, and position on loadedmetadata', async () => {
    writePlaybackState('host\0worktree\0clips/clip.mp4', {
      volume: 0.3,
      muted: true,
      position: 5,
      rate: 1.5,
    })
    await render('video')
    const video = container.querySelector('video') as HTMLVideoElement
    Object.defineProperty(video, 'duration', { value: 10, configurable: true })
    await act(async () => {
      video.dispatchEvent(new Event('loadedmetadata'))
    })

    expect(video.volume).toBe(0.3)
    expect(video.muted).toBe(true)
    expect(video.playbackRate).toBe(1.5)
    expect(video.currentTime).toBe(5)
  })

  it('shows the unsupported-format fallback and retries', async () => {
    const onRetry = vi.fn()
    await render('video', onRetry)
    const video = container.querySelector('video') as HTMLVideoElement
    Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true })
    await act(async () => {
      video.dispatchEvent(new Event('error'))
    })

    expect(container.textContent).toContain(labels.unsupported)
    const retry = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === labels.retry,
    )
    await act(async () => {
      retry?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows the generic failure fallback for other media errors', async () => {
    await render('audio')
    const audio = container.querySelector('audio') as HTMLAudioElement
    Object.defineProperty(audio, 'error', { value: { code: 2 }, configurable: true })
    await act(async () => {
      audio.dispatchEvent(new Event('error'))
    })
    expect(container.textContent).toContain(labels.loadFailed)
  })

  it('pauses and clears the source on unmount', async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    await render('video')
    const video = container.querySelector('video')
    await act(async () => root.unmount())
    expect(pause).toHaveBeenCalled()
    expect(video?.getAttribute('src')).toBeNull()
    // Recreate the root so afterEach's unmount is harmless.
    root = createRoot(container)
    await act(async () => root.render(createElement('div')))
  })
})
