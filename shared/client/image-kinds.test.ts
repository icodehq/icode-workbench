import { describe, expect, it } from 'vitest'
import {
  MAX_IMAGE_PREVIEW_BYTES,
  imageKindForPath,
  isRasterImageKind,
  svgDataURL,
} from './image-kinds'

describe('image kinds', () => {
  it('classifies every supported extension', () => {
    const cases: Array<[string, string]> = [
      ['logo.svg', 'svg'],
      ['photo.png', 'png'],
      ['photo.jpg', 'jpeg'],
      ['photo.jpeg', 'jpeg'],
      ['anim.gif', 'gif'],
      ['photo.webp', 'webp'],
      ['photo.avif', 'avif'],
      ['photo.bmp', 'bmp'],
      ['favicon.ico', 'ico'],
      ['folder/PHOTO.PNG', 'png'],
    ]
    for (const [path, kind] of cases) {
      expect(imageKindForPath(path)).toBe(kind)
    }
  })

  it('rejects unsupported, missing, and dotfile extensions', () => {
    expect(imageKindForPath('README.md')).toBeNull()
    expect(imageKindForPath('no-extension')).toBeNull()
    expect(imageKindForPath('.png')).toBeNull()
    expect(imageKindForPath('folder/.jpg')).toBeNull()
    expect(imageKindForPath('photo.svgz')).toBeNull()
  })

  it('separates SVG from raster kinds', () => {
    expect(isRasterImageKind('png')).toBe(true)
    expect(isRasterImageKind('ico')).toBe(true)
    expect(isRasterImageKind('svg')).toBe(false)
    expect(isRasterImageKind(null)).toBe(false)
  })

  it('builds an inert SVG data URL and keeps the 4 MiB cap', () => {
    const url = svgDataURL('<svg><path d="M0 0"/></svg>')
    expect(url).toContain('data:image/svg+xml;charset=utf-8,')
    expect(url).not.toContain('<svg>')
    expect(MAX_IMAGE_PREVIEW_BYTES).toBe(4 * 1024 * 1024)
  })
})
