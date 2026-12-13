import { ChatSessionStore } from './store'

const stores = new Map<string, ChatSessionStore>()

function key(hostId: string, sessionId: string): string {
  return hostId + ':' + sessionId
}

export function getChatSessionStore(hostId: string, sessionId: string): ChatSessionStore {
  const id = key(hostId, sessionId)
  let store = stores.get(id)
  if (store === undefined) {
    store = new ChatSessionStore(hostId, sessionId)
    stores.set(id, store)
  }
  return store
}

export function refreshHostChatSessions(hostId: string): void {
  for (const [id, store] of stores) {
    if (id.startsWith(hostId + ':')) void store.reload()
  }
}

export function disposeChatSessionStore(hostId: string, sessionId: string): void {
  stores.delete(key(hostId, sessionId))
}
