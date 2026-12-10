/**
 * Image formats the workbench can preview.
 *
 * This table mirrors server/internal/imagex/imagex.go. Keep both lists and the
 * preview size cap in sync.
 */
export type ImageKind =
  | 'svg'
  | 'png'
  | 'jpeg'
  | 'gif'
  | 'webp'
  | 'avif'
  | 'bmp'
  | 'ico'

export type RasterImageKind = Exclude<ImageKind, 'svg'>

/** Four MiB of raw bytes stays below the host protocol's 6 MiB control cap. */
export const MAX_IMAGE_PREVIEW_BYTES = 4 * 1024 * 1024

const KIND_BY_EXTENSION: Record<string, ImageKind> = {
  svg: 'svg',
  png: 'png',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  gif: 'gif',
  webp: 'webp',
  avif: 'avif',
  bmp: 'bmp',
  ico: 'ico',
}

/** Classify an image path by its basename and extension. */
export function imageKindForPath(value: string): ImageKind | null {
  const base = value.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return null
  return KIND_BY_EXTENSION[base.slice(dot + 1).toLowerCase()] ?? null
}

export function isRasterImageKind(
  kind: ImageKind | null,
): kind is RasterImageKind {
  return kind !== null && kind !== 'svg'
}

/** Build an inert SVG image URL for a source buffer. */
export function svgDataURL(source: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
}
