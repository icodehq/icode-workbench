import type { ChatEvent } from '@shared/client/types/chat'

type Listener = (events: ChatEvent[]) => void

const listeners = new Map<string, Set<Listener>>()

export function chatEventKey(hostId: string, sessionId: string): string {
  return hostId + ':' + sessionId
}

export function subscribeChatEvents(
  hostId: string,
  sessionId: string,
  listener: Listener,
): () => void {
  const key = chatEventKey(hostId, sessionId)
  let set = listeners.get(key)
  if (set === undefined) {
    set = new Set()
    listeners.set(key, set)
  }
  set.add(listener)
  return () => {
    const current = listeners.get(key)
    if (current === undefined) return
    current.delete(listener)
    if (current.size === 0) listeners.delete(key)
  }
}

export function dispatchChatEvents(hostId: string, events: ChatEvent[]): void {
  if (events.length === 0) return
  for (const event of events) {
    const set = listeners.get(chatEventKey(hostId, event.sessionId))
    if (set === undefined) continue
    for (const listener of set) listener([event])
  }
}
