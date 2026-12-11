import { describe, expect, it } from 'vitest'

import { isMediaPath, mediaKindForPath, mediaMIMEForPath } from './media-kinds'

describe('mediaKindForPath', () => {
  it('classifies audio formats', () => {
    expect(mediaKindForPath('song.mp3')).toBe('audio')
    expect(mediaKindForPath('audio/take.WAV')).toBe('audio')
    expect(mediaKindForPath('voice.m4a')).toBe('audio')
    expect(mediaKindForPath('voice.aac')).toBe('audio')
    expect(mediaKindForPath('voice.ogg')).toBe('audio')
    expect(mediaKindForPath(`audio\\take.oga`)).toBe('audio')
    expect(mediaKindForPath('voice.flac')).toBe('audio')
    expect(mediaKindForPath('voice.opus')).toBe('audio')
  })

  it('classifies video formats', () => {
    expect(mediaKindForPath('clip.mp4')).toBe('video')
    expect(mediaKindForPath('clip.M4V')).toBe('video')
    expect(mediaKindForPath('clip.mov')).toBe('video')
    expect(mediaKindForPath('clip.webm')).toBe('video')
  })

  it('returns the MIME type', () => {
    expect(mediaMIMEForPath('song.mp3')).toBe('audio/mpeg')
    expect(mediaMIMEForPath('voice.opus')).toBe('audio/ogg')
    expect(mediaMIMEForPath('clip.mp4')).toBe('video/mp4')
    expect(mediaMIMEForPath('clip.mov')).toBe('video/quicktime')
  })

  it('rejects unknown, container-only, and extensionless paths', () => {
    expect(mediaKindForPath('README.md')).toBeNull()
    expect(mediaKindForPath('clip.avi')).toBeNull()
    expect(mediaKindForPath('clip.mkv')).toBeNull()
    expect(mediaKindForPath('clip.mp4.bak')).toBeNull()
    expect(mediaKindForPath('.mp3')).toBeNull()
    expect(mediaKindForPath('audio')).toBeNull()
    expect(isMediaPath('cover.png')).toBe(false)
    expect(isMediaPath('clip.webm')).toBe(true)
  })
})
