/**
 * Audio and video preview kinds shared by the desktop renderer and previews.
 *
 * The extension/MIME allowlist mirrors server/internal/mediax/mediax.go.
 * Keep the two tables in sync; both test suites pin the same formats.
 */

export type MediaKind = 'audio' | 'video'

export const MEDIA_MIME_BY_EXTENSION: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  flac: 'audio/flac',
  opus: 'audio/ogg',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
}

function extensionOf(path: string): string | null {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = path.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return null
  return base.slice(dot + 1).toLowerCase()
}

/** MIME type served for a media path, or null when unsupported. */
export function mediaMIMEForPath(path: string): string | null {
  const extension = extensionOf(path)
  return extension === null ? null : MEDIA_MIME_BY_EXTENSION[extension] ?? null
}

/** Classify a supported media path as audio or video. */
export function mediaKindForPath(path: string): MediaKind | null {
  const mimeType = mediaMIMEForPath(path)
  if (mimeType === null) return null
  return mimeType.startsWith('audio/') ? 'audio' : 'video'
}

export function isMediaPath(path: string): boolean {
  return mediaMIMEForPath(path) !== null
}
