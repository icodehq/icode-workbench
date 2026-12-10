import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ImagePreview } from './ImagePreview'

describe('ImagePreview', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('shows the too-large fallback without an image request', async () => {
    await act(async () => {
      root.render(createElement(ImagePreview, {
        src: '/v1/image',
        name: 'huge.png',
        size: 5 * 1024 * 1024,
        maxBytes: 4 * 1024 * 1024,
      }))
    })
    expect(container.textContent).toContain('Image is too large to preview')
    expect(container.querySelector('img')).toBeNull()
  })

  it('shows a fallback when the parent has no source', async () => {
    await act(async () => {
      root.render(createElement(ImagePreview, {
        src: null,
        name: 'missing.png',
        size: 10,
        maxBytes: 4 * 1024 * 1024,
        fallbackTitle: 'File no longer exists',
      }))
    })
    expect(container.textContent).toContain('File no longer exists')
    expect(container.querySelector('img')).toBeNull()
  })

  it('renders the image and supports 1:1 after load', async () => {
    await act(async () => {
      root.render(createElement(ImagePreview, {
        src: 'data:image/png;base64,AA==',
        name: 'assets/logo.png',
        size: 10,
        maxBytes: 4 * 1024 * 1024,
      }))
    })
    const image = container.querySelector('img')
    expect(image?.getAttribute('alt')).toBe('assets/logo.png')
    expect(image?.getAttribute('src')).toBe('data:image/png;base64,AA==')
    if (image === null) return
    Object.defineProperty(image, 'naturalWidth', { value: 800 })
    Object.defineProperty(image, 'naturalHeight', { value: 600 })
    await act(async () => image.dispatchEvent(new Event('load')))
    expect(container.textContent).toContain('800 × 600')
    const actual = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '1:1')
    await act(async () => actual?.click())
    expect(image.style.width).toBe('800px')
    expect(image.style.height).toBe('600px')
  })

  it('shows a retryable error when the image fails', async () => {
    const retry = vi.fn()
    await act(async () => {
      root.render(createElement(ImagePreview, {
        src: '/v1/image',
        name: 'bad.png',
        size: 10,
        maxBytes: 4 * 1024 * 1024,
        onRetry: retry,
      }))
    })
    const image = container.querySelector('img')
    await act(async () => image?.dispatchEvent(new Event('error')))
    expect(container.textContent).toContain('Could not load this image')
    const button = Array.from(container.querySelectorAll('button')).find((entry) => entry.textContent === 'Retry')
    await act(async () => button?.click())
    expect(retry).toHaveBeenCalledOnce()
  })
})
