import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { ChatSessionStore } from '@shared/chat/store'
import type { ChatTranscriptState } from '@shared/chat/types'
import type { HostClient } from '../transport/host-client'
import { createMobileChatApi } from './api'

export interface UseChatStoreResult {
  store: ChatSessionStore
  state: ChatTranscriptState
}

/**
 * One chat store per open session screen. Host events arrive through the
 * shared chat-event bus; the pinned host event socket feeds that bus.
 */
export function useChatStore(
  client: HostClient,
  hostId: string,
  sessionId: string,
): UseChatStoreResult {
  const store = useMemo(
    () => new ChatSessionStore(hostId, sessionId, createMobileChatApi(client)),
    [client, hostId, sessionId],
  )
  useEffect(() => () => store.dispose(), [store])
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshotServer)
  return { store, state }
}
