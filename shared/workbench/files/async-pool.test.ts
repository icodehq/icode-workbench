import { describe, expect, it } from 'vitest'
import { mapLimit } from './async-pool'

describe('mapLimit', () => {
  it('preserves order and bounds active workers', async () => {
    let active = 0
    let peak = 0
    const result = await mapLimit([1, 2, 3, 4, 5], 2, async (value) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return value * 2
    })
    expect(result).toEqual([2, 4, 6, 8, 10])
    expect(peak).toBeLessThanOrEqual(2)
  })

  it('handles an empty list', async () => {
    await expect(mapLimit([], 4, async () => 1)).resolves.toEqual([])
  })
})
