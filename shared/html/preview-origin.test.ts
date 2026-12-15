import { afterEach, describe, expect, it, vi } from 'vitest'
import { desktopPreviewBridge, previewOriginKey } from './preview-origin'

describe('desktop preview origin helper', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'icodeShell')
  })

  it('derives a stable hostname-safe origin key per document', () => {
    const first = previewOriginKey('hst_1', 'wt_1', 'docs/index.html')
    expect(first).toMatch(/^p[0-9a-f]{16}$/)
    expect(previewOriginKey('hst_1', 'wt_1', 'docs/index.html')).toBe(first)
    expect(previewOriginKey('hst_1', 'wt_1', 'docs/other.html')).not.toBe(first)
    expect(previewOriginKey('hst_2', 'wt_1', 'docs/index.html')).not.toBe(first)
    expect(previewOriginKey('hst_1', 'wt_2', 'docs/index.html')).not.toBe(first)
  })

  it('detects only enabled desktop preview bridges', () => {
    expect(desktopPreviewBridge()).toBeNull()
    const bind = vi.fn()
    const unbind = vi.fn()
    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { preview: { enabled: true, partition: 'persist:preview', bind, unbind } },
    })
    const bridge = desktopPreviewBridge()
    expect(bridge).not.toBeNull()
    expect(bridge?.partition).toBe('persist:preview')
    bridge?.unbind('p1', 'grant')
    expect(unbind).toHaveBeenCalledWith('p1', 'grant')

    Object.defineProperty(window, 'icodeShell', {
      configurable: true,
      value: { preview: { enabled: false, partition: 'persist:preview', bind, unbind } },
    })
    expect(desktopPreviewBridge()).toBeNull()
  })
})
