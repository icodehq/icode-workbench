import { useCallback, useState } from 'react'

/** Bound disclosure memory across long-lived sessions. */
export const MAX_CHAT_DISCLOSURES = 512

const openByKey = new Map<string, boolean>()

export function readChatDisclosure(key: string): boolean | undefined {
  return openByKey.get(key)
}

export function writeChatDisclosure(key: string, open: boolean): void {
  // Re-insert so the oldest entry is the least recently written.
  openByKey.delete(key)
  openByKey.set(key, open)
  if (openByKey.size > MAX_CHAT_DISCLOSURES) {
    const oldest = openByKey.keys().next().value
    if (oldest !== undefined && oldest !== key) openByKey.delete(oldest)
  }
}

/** Test seam: clear remembered disclosure choices. */
export function resetChatDisclosures(): void {
  openByKey.clear()
}

/**
 * A reader's choice outlives the row: windowing, and a live thought settling
 * into its finished row, keep the disclosure open.
 */
export function useChatDisclosure(
  key: string | undefined,
  initialOpen = false,
): [boolean, (next: boolean) => void] {
  const [open, setOpen] = useState(() =>
    key === undefined ? initialOpen : (readChatDisclosure(key) ?? initialOpen),
  )
  const set = useCallback((next: boolean) => {
    setOpen(next)
    if (key !== undefined) writeChatDisclosure(key, next)
  }, [key])
  return [open, set]
}
