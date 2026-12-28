import { describe, expect, it } from 'vitest'

import {
  CHAT_IMAGE_MIMES,
  CHAT_IMAGE_TOO_LARGE_MESSAGE,
  MAX_CHAT_IMAGES,
  TOO_MANY_CHAT_IMAGES_MESSAGE,
  UNSUPPORTED_CHAT_IMAGE_MESSAGE,
  isChatImageMime,
} from './image-attachments'

describe('chat image attachment rules', () => {
  it('accepts only the inline image allowlist, ignoring parameters and case', () => {
    expect(CHAT_IMAGE_MIMES).toEqual(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
    expect(isChatImageMime('image/png')).toBe(true)
    expect(isChatImageMime('IMAGE/JPEG; charset=binary')).toBe(true)
    expect(isChatImageMime('image/webp')).toBe(true)
    expect(isChatImageMime('image/gif')).toBe(true)
    expect(isChatImageMime('image/svg+xml')).toBe(false)
    expect(isChatImageMime('text/plain')).toBe(false)
    expect(isChatImageMime('')).toBe(false)
  })

  it('keeps one shared cap and message set for both composers', () => {
    expect(MAX_CHAT_IMAGES).toBe(8)
    expect(UNSUPPORTED_CHAT_IMAGE_MESSAGE).toBe('Only PNG, JPEG, WebP, or GIF images can be attached.')
    expect(TOO_MANY_CHAT_IMAGES_MESSAGE).toBe('You can attach up to 8 images.')
    expect(CHAT_IMAGE_TOO_LARGE_MESSAGE).toBe('Each image must be 3 MB or smaller.')
  })
})
