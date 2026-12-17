import { describe, expect, it } from 'vitest'
import { dragEdgeScrollSpeed } from './drag-scroll'

describe('dragEdgeScrollSpeed', () => {
  it('scrolls up near the top edge and down near the bottom edge', () => {
    expect(dragEdgeScrollSpeed(105, 100, 500)).toBeLessThan(0)
    expect(dragEdgeScrollSpeed(495, 100, 500)).toBeGreaterThan(0)
    expect(dragEdgeScrollSpeed(300, 100, 500)).toBe(0)
  })

  it('ramps speed closer to the edge and tolerates pointer overshoot', () => {
    const near = dragEdgeScrollSpeed(102, 100, 500)
    const farther = dragEdgeScrollSpeed(122, 100, 500)
    expect(Math.abs(near)).toBeGreaterThan(Math.abs(farther))
    expect(dragEdgeScrollSpeed(98, 100, 500)).toBeLessThan(0)
    expect(dragEdgeScrollSpeed(300, 500, 100)).toBe(0)
    expect(dragEdgeScrollSpeed(300, 100, 500, 0)).toBe(0)
  })
})
