import { afterEach, describe, expect, it } from 'vitest'

import {
  MAX_MEDIA_PLAYBACK_STATES,
  readPlaybackState,
  resetPlaybackStatesForTests,
  writePlaybackState,
} from './playback-state'

describe('media playback state', () => {
  afterEach(() => {
    resetPlaybackStatesForTests()
  })

  it('round-trips a state', () => {
    writePlaybackState('h\0wt\0clip.mp4', {
      volume: 0.4,
      muted: true,
      position: 12.5,
      rate: 1.5,
    })

    expect(readPlaybackState('h\0wt\0clip.mp4')).toEqual({
      volume: 0.4,
      muted: true,
      position: 12.5,
      rate: 1.5,
    })
    expect(readPlaybackState('missing')).toBeNull()
  })

  it('clamps and sanitizes invalid values', () => {
    writePlaybackState('clip.mp4', {
      volume: 4,
      muted: false,
      position: Number.POSITIVE_INFINITY,
      rate: 0,
    })
    const state = readPlaybackState('clip.mp4')
    expect(state?.volume).toBe(1)
    expect(state?.position).toBe(0)
    expect(state?.rate).toBe(0.25)

    writePlaybackState('clip.mp4', {
      volume: Number.NaN,
      muted: false,
      position: -3,
      rate: 99,
    })
    expect(readPlaybackState('clip.mp4')).toEqual({
      volume: 1,
      muted: false,
      position: 0,
      rate: 4,
    })
  })

  it('evicts the least recently used entry', () => {
    writePlaybackState('first.mp4', { volume: 1, muted: false, position: 1, rate: 1 })
    for (let index = 0; index < MAX_MEDIA_PLAYBACK_STATES - 1; index += 1) {
      writePlaybackState(`clip-${index}.mp4`, { volume: 1, muted: false, position: 0, rate: 1 })
    }
    // Touch the oldest entry so it is no longer first in line.
    expect(readPlaybackState('first.mp4')).not.toBeNull()
    writePlaybackState('new.mp4', { volume: 1, muted: false, position: 0, rate: 1 })

    expect(readPlaybackState('first.mp4')).not.toBeNull()
    expect(readPlaybackState('clip-0.mp4')).toBeNull()
    expect(readPlaybackState('new.mp4')).not.toBeNull()
  })
})
