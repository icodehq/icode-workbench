/**
 * Shared clipboard image rules for every chat composer. Keep the client
 * allowlist in sync with the server's image/png, image/jpeg, image/webp and
 * image/gif attachment validation.
 */
export const CHAT_IMAGE_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const

const CHAT_IMAGE_MIME_SET: ReadonlySet<string> = new Set(CHAT_IMAGE_MIMES)

export const MAX_CHAT_IMAGES = 8
export const MAX_CHAT_IMAGE_BYTES = 3 * 1024 * 1024
export const UNSUPPORTED_CHAT_IMAGE_MESSAGE = 'Only PNG, JPEG, WebP, or GIF images can be attached.'
export const TOO_MANY_CHAT_IMAGES_MESSAGE = `You can attach up to ${MAX_CHAT_IMAGES} images.`
export const CHAT_IMAGE_TOO_LARGE_MESSAGE = 'Each image must be 3 MB or smaller.'

export function isChatImageMime(mime: string): boolean {
  const base = mime.split(';')[0] ?? ''
  return CHAT_IMAGE_MIME_SET.has(base.trim().toLowerCase())
}
