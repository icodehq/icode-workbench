import { useMemo, useSyncExternalStore } from 'react'

import { getChatSessionStore } from './registry'
import type { ChatTranscriptState } from './types'
import type { ChatSessionStore } from './store'

export interface UseChatSessionResult {
  store: ChatSessionStore
  state: ChatTranscriptState
}

export function useChatSession(hostId: string, sessionId: string): UseChatSessionResult {
  const store = useMemo(() => getChatSessionStore(hostId, sessionId), [hostId, sessionId])
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshotServer)
  return { store, state }
}
