import { useEffect, useState } from 'react'

import { motionReduced, subscribeMotionPreference } from '@shared/motion/motion-preference'

/**
 * iCode's reduced-motion choice. Deliberately not the OS media query: the app
 * defaults to full motion and exposes its own Reduce motion setting.
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(motionReduced)
  useEffect(() => subscribeMotionPreference(() => setReduced(motionReduced())), [])
  return reduced
}
