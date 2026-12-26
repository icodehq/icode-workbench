import { useEffect, useRef, useState } from 'react'
import { apiPath, socketOrigin } from '@shared/client/api/base'
import { createGroupEventsTicket } from '@shared/client/api/ws-tickets'

export interface GroupEventsOptions {
  enabled: boolean
  currentGroupId: string | null
  onGroupChanged: (groupId: string) => void
  onGroupsChanged: () => void
  onSync: () => void
}

interface SocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  close: (code?: number, reason?: string) => void
}

const MAX_RETRY_DELAY_MS = 15_000

export function groupEventsSocketPath(ticket: string): string {
  return apiPath(`/v1/groups/events?${new URLSearchParams({ ticket }).toString()}`)
}

export function groupEventsSocketURL(origin: string, path: string): string {
  const url = new URL(path, origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

/**
 * API-wide group change subscription. Reconnects with backoff and resyncs on
 * open; callers fall back to polling while `connected` is false.
 */
export function useGroupEvents({
  enabled,
  currentGroupId,
  onGroupChanged,
  onGroupsChanged,
  onSync,
}: GroupEventsOptions): boolean {
  const [connected, setConnected] = useState(false)
  const callbacksRef = useRef({ currentGroupId, onGroupChanged, onGroupsChanged, onSync })
  callbacksRef.current = { currentGroupId, onGroupChanged, onGroupsChanged, onSync }

  useEffect(() => {
    if (!enabled) {
      setConnected(false)
      return
    }
    let disposed = false
    let socket: SocketLike | null = null
    let retryTimer: number | null = null
    let attempt = 0
    let connecting = false
    let ticketAbort: AbortController | null = null

    const dropSocket = (): void => {
      const current = socket
      socket = null
      if (current === null) return
      current.onopen = null
      current.onmessage = null
      current.onerror = null
      current.onclose = null
      try {
        current.close(1000)
      } catch {
        // Closing an already-closed socket is harmless.
      }
    }

    const scheduleRetry = (): void => {
      if (disposed || retryTimer !== null) return
      const delay = Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** Math.min(attempt, 4))
      attempt += 1
      retryTimer = window.setTimeout(() => {
        retryTimer = null
        connect()
      }, delay)
    }

    const disconnect = (): void => {
      if (disposed) return
      dropSocket()
      setConnected(false)
      scheduleRetry()
    }

    const receive = (data: unknown): void => {
      if (typeof data !== 'string') return
      let frame: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(data)
        if (parsed === null || typeof parsed !== 'object') return
        frame = parsed as Record<string, unknown>
      } catch {
        return
      }
      const type = typeof frame.type === 'string' ? frame.type : ''
      if (type === 'ready') {
        attempt = 0
        setConnected(true)
        callbacksRef.current.onSync()
        return
      }
      if (type === 'groups.changed') {
        callbacksRef.current.onGroupsChanged()
        return
      }
      if (type === 'group.changed') {
        const groupId = typeof frame.groupId === 'string' ? frame.groupId : ''
        if (groupId !== '') callbacksRef.current.onGroupChanged(groupId)
        return
      }
      if (type === 'error' || type === 'closed') disconnect()
    }

    const connect = (): void => {
      if (disposed || connecting || socket !== null) return
      if (typeof WebSocket === 'undefined') {
        scheduleRetry()
        return
      }
      connecting = true
      const abort = new AbortController()
      ticketAbort = abort
      void createGroupEventsTicket(abort.signal)
        .then((ticket) => {
          connecting = false
          if (disposed || abort.signal.aborted) return
          let next: SocketLike
          try {
            next = new WebSocket(groupEventsSocketURL(socketOrigin(), groupEventsSocketPath(ticket.ticket))) as unknown as SocketLike
          } catch {
            scheduleRetry()
            return
          }
          socket = next
          next.onopen = null
          next.onmessage = (event) => {
            if (disposed || socket !== next) return
            receive(event.data)
          }
          next.onerror = () => {
            if (disposed || socket !== next) return
            disconnect()
          }
          next.onclose = () => {
            if (disposed || socket !== next) return
            disconnect()
          }
        })
        .catch(() => {
          connecting = false
          if (disposed || abort.signal.aborted) return
          scheduleRetry()
        })
    }

    connect()
    return () => {
      disposed = true
      ticketAbort?.abort()
      if (retryTimer !== null) window.clearTimeout(retryTimer)
      dropSocket()
      setConnected(false)
    }
  }, [enabled])

  return connected
}
