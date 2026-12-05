import { useEffect, useState } from 'react'

export interface ViewportMetrics {
  height: number
  top: number
}

/**
 * The mobile shell follows the visual viewport, not the layout viewport.
 * iOS keeps the layout viewport tall when the soft keyboard opens; following
 * `visualViewport` keeps the composer above the keyboard and the terminal
 * footer on screen. Returns null when the API is unavailable.
 */
export function useViewportMetrics(): ViewportMetrics | null {
  const [metrics, setMetrics] = useState<ViewportMetrics | null>(null)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = (): void => {
      setMetrics({ height: viewport.height, top: viewport.offsetTop })
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])

  return metrics
}
