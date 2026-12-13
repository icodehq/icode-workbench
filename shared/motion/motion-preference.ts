/** iCode's own motion switch. Defaults to full motion and ignores the OS
 *  reduced-motion query so a stale Windows performance setting cannot make the
 *  app look broken; readers who need less motion turn it off here. */

export type MotionPreference = 'full' | 'reduced'

const STORAGE_KEY = 'icode.motion'
const CHANGE_EVENT = 'icode:motion-change'

export function readMotionPreference(): MotionPreference {
  if (typeof window === 'undefined') return 'full'
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'reduced' ? 'reduced' : 'full'
  } catch {
    return 'full'
  }
}

export function motionReduced(): boolean {
  return readMotionPreference() === 'reduced'
}

/** Mirror the choice onto <html> so CSS animations can follow it. */
export function applyMotionPreference(preference: MotionPreference = readMotionPreference()): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.motion = preference
}

export function setMotionPreference(preference: MotionPreference): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // Per-window preference only.
  }
  applyMotionPreference(preference)
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

export function subscribeMotionPreference(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handle = (): void => {
    // A storage event from another window has not touched this document yet.
    applyMotionPreference()
    listener()
  }
  window.addEventListener(CHANGE_EVENT, handle)
  window.addEventListener('storage', handle)
  return () => {
    window.removeEventListener(CHANGE_EVENT, handle)
    window.removeEventListener('storage', handle)
  }
}
