import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applyMotionPreference,
  motionReduced,
  readMotionPreference,
  setMotionPreference,
  subscribeMotionPreference,
} from './motion-preference'

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.motion
})

describe('motion preference', () => {
  it('defaults to full motion', () => {
    expect(readMotionPreference()).toBe('full')
    expect(motionReduced()).toBe(false)
  })

  it('remembers Reduce motion and mirrors it onto the document', () => {
    setMotionPreference('reduced')
    expect(readMotionPreference()).toBe('reduced')
    expect(motionReduced()).toBe(true)
    expect(document.documentElement.dataset.motion).toBe('reduced')
    applyMotionPreference()
    expect(document.documentElement.dataset.motion).toBe('reduced')
  })

  it('notifies subscribers', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeMotionPreference(listener)
    setMotionPreference('reduced')
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    setMotionPreference('full')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
