import { useCallback, useEffect, useRef, useState } from 'react'
import { listHosts } from '@shared/client/api/hosts'
import { listHostSessions, markSessionRead } from '@shared/client/api/sessions'
import {
  HostEventsController,
  type HostEvent,
} from '../components/workbench/host-events-controller'
import { buildAttentionItems, type AttentionItem } from '../components/workbench/attention'
import type { Host } from '@shared/client/types/host'
import type { Session, SessionState } from '@shared/client/types/session'

export interface MobileFleet {
  hosts: Host[]
  sessionsByHost: Record<string, Session[]>
  attention: AttentionItem[]
  loading: boolean
  refreshing: boolean
  error: string | null
  refresh: () => Promise<void>
  markRead: (hostId: string, sessionId: string) => void
  patchSession: (hostId: string, session: Session) => void
  setSessionState: (hostId: string, sessionId: string, state: SessionState) => void
  removeSession: (hostId: string, sessionId: string) => void
}

function sameSession(left: Session, right: Session): boolean {
  return left === right
}

/**
 * Fleet state for the mobile home. Deliberately a small read-only controller:
 * the desktop HostTree keeps owning its tree, while both shells use the same
 * HTTP endpoints and host-event stream.
 */
export function useMobileFleet(): MobileFleet {
  const [hosts, setHosts] = useState<Host[]>([])
  const [sessionsByHost, setSessionsByHost] = useState<Record<string, Session[]>>({})
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)
  const loadedRef = useRef(false)

  const patchSession = useCallback((hostId: string, session: Session): void => {
    setSessionsByHost((current) => {
      const list = current[hostId]
      if (list === undefined) return { ...current, [hostId]: [session] }
      const index = list.findIndex((entry) => entry.id === session.id)
      if (index < 0) return { ...current, [hostId]: [session, ...list] }
      if (sameSession(list[index]!, session)) return current
      const next = [...list]
      next[index] = session
      return { ...current, [hostId]: next }
    })
  }, [])

  const removeSession = useCallback((hostId: string, sessionId: string): void => {
    setSessionsByHost((current) => {
      const list = current[hostId]
      if (list === undefined) return current
      const next = list.filter((entry) => entry.id !== sessionId)
      if (next.length === list.length) return current
      return { ...current, [hostId]: next }
    })
  }, [])

  const setSessionState = useCallback((
    hostId: string,
    sessionId: string,
    state: SessionState,
  ): void => {
    setSessionsByHost((current) => {
      const list = current[hostId]
      if (list === undefined) return current
      const index = list.findIndex((entry) => entry.id === sessionId)
      const session = index < 0 ? undefined : list[index]
      if (session === undefined || session.state === state) return current
      const next = [...list]
      next[index] = { ...session, state }
      return { ...current, [hostId]: next }
    })
  }, [])

  const markRead = useCallback((hostId: string, sessionId: string): void => {
    setSessionsByHost((current) => {
      const list = current[hostId]
      const index = list?.findIndex((entry) => entry.id === sessionId) ?? -1
      const session = index < 0 ? undefined : list![index]
      if (session === undefined || session.activity === undefined || !session.activity.unread) {
        return current
      }
      const next = [...list!]
      next[index!] = {
        ...session,
        activity: { ...session.activity, unread: false },
      }
      return { ...current, [hostId]: next }
    })
    void markSessionRead(hostId, sessionId).catch(() => undefined)
  }, [])

  const reloadHost = useCallback(async (hostId: string): Promise<void> => {
    try {
      const result = await listHostSessions(hostId)
      setSessionsByHost((current) => ({ ...current, [hostId]: result.sessions }))
    } catch {
      // Keep the last snapshot; the next ready/lagged event will retry.
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const token = ++requestRef.current
    if (loadedRef.current) setRefreshing(true)
    else setLoading(true)
    setError(null)
    try {
      const result = await listHosts()
      if (token !== requestRef.current) return
      const online = result.hosts.filter((host) => host.online)
      const lists = await Promise.all(online.map(async (host) => {
        try {
          const data = await listHostSessions(host.id)
          return [host.id, data.sessions] as const
        } catch {
          return [host.id, null] as const
        }
      }))
      if (token !== requestRef.current) return
      setHosts(result.hosts)
      setSessionsByHost((current) => {
        const next: Record<string, Session[]> = {}
        for (const [hostId, sessions] of lists) {
          next[hostId] = sessions ?? current[hostId] ?? []
        }
        // An offline host keeps its last snapshot so an open session does not
        // vanish mid-turn when the host drops and then reconnects.
        for (const host of result.hosts) {
          const previous = current[host.id]
          if (!host.online && previous !== undefined) {
            next[host.id] = previous
          }
        }
        return next
      })
      loadedRef.current = true
    } catch (cause) {
      if (token !== requestRef.current) return
      setError(cause instanceof Error ? cause.message : 'Unable to load sessions.')
    } finally {
      if (token === requestRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  const eventRef = useRef<(hostId: string, event: HostEvent) => void>(() => undefined)
  eventRef.current = (hostId, event) => {
    switch (event.kind) {
      case 'session.changed':
      case 'session.activity':
        if (event.session !== null) patchSession(hostId, event.session)
        return
      case 'session.removed':
        if (event.removedId !== null) removeSession(hostId, event.removedId)
        return
      default:
        return
    }
  }

  const reloadRef = useRef(reloadHost)
  reloadRef.current = reloadHost

  const onlineKey = hosts
    .filter((host) => host.online)
    .map((host) => host.id)
    .join('|')

  useEffect(() => {
    if (onlineKey === '') return
    const controllers = onlineKey.split('|').map((hostId) => {
      const controller = new HostEventsController({
        hostId,
        onEvent: (event) => eventRef.current(hostId, event),
        onSync: () => { void reloadRef.current(hostId) },
      })
      controller.start()
      return controller
    })
    return () => {
      for (const controller of controllers) controller.dispose()
    }
  }, [onlineKey])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])

  return {
    hosts,
    sessionsByHost,
    attention: buildAttentionItems(hosts, sessionsByHost),
    loading,
    refreshing,
    error,
    refresh,
    markRead,
    patchSession,
    setSessionState,
    removeSession,
  }
}
