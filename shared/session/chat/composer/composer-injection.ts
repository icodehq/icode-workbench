export type ComposerTextInjector = (text: string) => boolean

const injectors = new Map<string, Set<ComposerTextInjector>>()

function composerKey(hostId: string, sessionId: string): string {
  return `${hostId}\u0000${sessionId}`
}

/** Register one mounted composer as a draft target for preview feedback. */
export function subscribeComposerText(
  hostId: string,
  sessionId: string,
  injector: ComposerTextInjector,
): () => void {
  const key = composerKey(hostId, sessionId)
  const set = injectors.get(key) ?? new Set<ComposerTextInjector>()
  set.add(injector)
  injectors.set(key, set)
  return () => {
    const current = injectors.get(key)
    if (!current) return
    current.delete(injector)
    if (current.size === 0) injectors.delete(key)
  }
}

/**
 * Append Markdown to one chat composer draft. Returns false when the session
 * has no mounted accepting composer.
 */
export function injectComposerText(
  hostId: string,
  sessionId: string,
  text: string,
): boolean {
  if (text === '') return false
  const injectorsForSession = injectors.get(composerKey(hostId, sessionId))
  if (!injectorsForSession) return false
  let delivered = false
  for (const injector of [...injectorsForSession]) {
    if (injector(text)) delivered = true
  }
  return delivered
}

export function resetComposerInjectionForTests(): void {
  injectors.clear()
}
