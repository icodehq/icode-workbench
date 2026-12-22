import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useQueries, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { router, useRootNavigationState } from 'expo-router'
import { AppState } from 'react-native'
import { dispatchChatEvents } from '@shared/chat/events'
import type { ChatHistory, ChatRequest } from '@shared/client/types/chat'
import { attentionReason, type AttentionTone } from './attention'
import { acknowledgeSession, markSessionRead } from '../chat/api'
import { MobileHostEvents, publishHostSync, type MobileHostEvent } from '../events/host-events'
import { hostClientFor } from '../hosts/queries'
import { useHostCatalog } from '../hosts/HostCatalogProvider'
import {
  configureNotifications,
  notifyLocal,
  onNotificationTap,
} from '../notifications'
import type { HostClient } from '../transport/host-client'
import { loadFleet, type FleetSnapshot } from '../transport/fleet'
import type { HostSummary, RepoSummary, SessionSummary, WorktreeSummary } from '../transport/tree'

export interface WorktreeContext {
  id: string
  repoId: string
  repoName: string
  branch: string
  path: string
  kind: string
}

export interface InboxItem {
  key: string
  instanceId: string
  hostId: string
  host: HostSummary
  session: SessionSummary
  worktree: WorktreeContext | null
  label: string
  tone: AttentionTone
  priority: number
  dismissible: boolean
  at: number
}

export interface InboxWorkingItem {
  key: string
  instanceId: string
  hostId: string
  host: HostSummary
  session: SessionSummary
  worktree: WorktreeContext | null
}

export interface InboxHostWorktree {
  worktree: WorktreeSummary
  info: WorktreeContext
  sessions: SessionSummary[]
}

export interface InboxHostRepo {
  repo: RepoSummary
  worktrees: InboxHostWorktree[]
}

export interface InboxHostEntry {
  key: string
  instanceId: string
  desktopName: string
  host: HostSummary
  repos: InboxHostRepo[]
}

export interface HostStatusSummary {
  label: string
  tone: 'green' | 'orange' | 'faint'
  onlineHosts: number
  totalHosts: number
  onlineDesktops: number
  totalDesktops: number
}

interface InboxContextValue {
  items: InboxItem[]
  working: InboxWorkingItem[]
  fleetHosts: InboxHostEntry[]
  hostStatus: HostStatusSummary
  /** Pending permission/question by inbox item key; undefined while loading. */
  requests: Record<string, ChatRequest | null>
  loading: boolean
  refreshing: boolean
  offlineDesktops: number
  refresh: () => Promise<void>
  dismiss: (item: InboxItem) => Promise<void>
  markRead: (item: InboxItem) => void
  hostName: (instanceId: string, hostId: string) => string
  setActiveSession: (key: string | null) => void
  respondPermission: (
    item: InboxItem,
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
  ) => Promise<void>
  respondQuestion: (item: InboxItem, requestId: string, answers: string[]) => Promise<void>
}

const InboxContext = createContext<InboxContextValue | null>(null)

export function useInbox(): InboxContextValue {
  const context = useContext(InboxContext)
  if (context === null) throw new Error('useInbox must be used inside InboxProvider')
  return context
}

function replaceSession(snapshot: FleetSnapshot, hostId: string, updated: SessionSummary): FleetSnapshot {
  const sessions = snapshot.sessionsByHost[hostId] ?? []
  const exists = sessions.some((session) => session.id === updated.id)
  return {
    ...snapshot,
    sessionsByHost: {
      ...snapshot.sessionsByHost,
      [hostId]: exists
        ? sessions.map((session) => (session.id === updated.id ? updated : session))
        : [...sessions, updated],
    },
  }
}

function patchSessionUnread(snapshot: FleetSnapshot, hostId: string, sessionId: string): FleetSnapshot {
  const sessions = snapshot.sessionsByHost[hostId]
  if (sessions === undefined) return snapshot
  return {
    ...snapshot,
    sessionsByHost: {
      ...snapshot.sessionsByHost,
      [hostId]: sessions.map((session) => (
        session.id === sessionId && session.activity !== undefined && session.activity.unread === true
          ? { ...session, activity: { ...session.activity, unread: false } }
          : session
      )),
    },
  }
}

function patchSessionResolved(snapshot: FleetSnapshot, hostId: string, sessionId: string): FleetSnapshot {
  const sessions = snapshot.sessionsByHost[hostId]
  if (sessions === undefined) return snapshot
  return {
    ...snapshot,
    sessionsByHost: {
      ...snapshot.sessionsByHost,
      [hostId]: sessions.map((session) => (
        session.id === sessionId && session.activity !== undefined
          ? {
              ...session,
              activity: {
                ...session.activity,
                state: 'idle',
                attentionKind: null,
                unread: false,
              },
            }
          : session
      )),
    },
  }
}

function worktreeContextOf(
  fleet: FleetSnapshot,
  hostId: string,
  worktreeId: string,
): WorktreeContext | null {
  const entry = fleet.worktreesByHost[hostId]?.find((candidate) => candidate.worktree.id === worktreeId)
  if (entry === undefined) return null
  return {
    id: entry.worktree.id,
    repoId: entry.worktree.repoId,
    repoName: entry.repoName,
    branch: entry.worktree.branch,
    path: entry.worktree.path,
    kind: entry.worktree.kind,
  }
}

function applyFleetEvent(
  queryClient: QueryClient,
  instanceId: string,
  hostId: string,
  event: MobileHostEvent,
): void {
  if ((event.kind === 'session.changed' || event.kind === 'session.activity') && event.session !== null) {
    const updated = event.session
    queryClient.setQueryData<FleetSnapshot>(['fleet', instanceId], (current) => (
      current === undefined ? current : replaceSession(current, hostId, updated)
    ))
    return
  }
  if (event.kind === 'session.removed' && event.removedId !== null) {
    const removedId = event.removedId
    queryClient.setQueryData<FleetSnapshot>(['fleet', instanceId], (current) => {
      if (current === undefined) return current
      const sessions = current.sessionsByHost[hostId]
      if (sessions === undefined) return current
      return {
        ...current,
        sessionsByHost: {
          ...current.sessionsByHost,
          [hostId]: sessions.filter((session) => session.id !== removedId),
        },
      }
    })
    return
  }
  if (event.kind === 'lagged') {
    void queryClient.invalidateQueries({ queryKey: ['fleet', instanceId] })
  }
}

function eventData(value: unknown): Record<string, any> {
  if (value !== null && typeof value === 'object') return value as Record<string, any>
  if (typeof value === 'string' && value !== '') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed !== null && typeof parsed === 'object') return parsed as Record<string, any>
    } catch {
      return {}
    }
  }
  return {}
}

function defaultRetry(attempt: number): number {
  return Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4))
}

export function InboxProvider({ children }: { children: ReactNode }) {
  const { hosts } = useHostCatalog()
  const queryClient = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)
  const [requests, setRequests] = useState<Record<string, ChatRequest | null>>({})
  const requestsRef = useRef(requests)
  requestsRef.current = requests
  const inFlightRequestsRef = useRef<Set<string>>(new Set())
  const activeSessionRef = useRef<string | null>(null)
  const notifiedRef = useRef<Set<string>>(new Set())
  const onlineEntriesRef = useRef<Array<{ instanceId: string; hostId: string; hostName: string }>>([])
  const rootNavigationState = useRootNavigationState()
  const navigationReady = rootNavigationState?.key !== undefined
  const navigationReadyRef = useRef(navigationReady)
  navigationReadyRef.current = navigationReady
  const pendingNotificationRef = useRef<Record<string, unknown> | null>(null)

  const clients = useMemo(() => hosts.map((host) => hostClientFor(host)), [hosts])
  const meQueries = useQueries({
    queries: hosts.map((host, index) => ({
      queryKey: ['instance', host.instanceId, 'me'] as const,
      queryFn: () => clients[index]!.connect(),
      retry: false,
      refetchInterval: 15000,
    })),
  })
  const fleetQueries = useQueries({
    queries: hosts.map((host, index) => ({
      queryKey: ['fleet', host.instanceId] as const,
      queryFn: () => loadFleet(clients[index]!),
      enabled: meQueries[index]?.isSuccess === true,
      retry: false,
      refetchInterval: 20000,
    })),
  })

  const items = useMemo(() => {
    const out: InboxItem[] = []
    hosts.forEach((paired, index) => {
      if (meQueries[index]?.isSuccess !== true) return
      const fleet = fleetQueries[index]?.data
      if (fleet === undefined) return
      for (const host of fleet.hosts) {
        if (!host.online) continue
        for (const session of fleet.sessionsByHost[host.id] ?? []) {
          const reason = attentionReason(session)
          if (reason === null) continue
          out.push({
            key: `${paired.instanceId}:${host.id}:${session.id}`,
            instanceId: paired.instanceId,
            hostId: host.id,
            host,
            session,
            worktree: worktreeContextOf(fleet, host.id, session.worktreeId),
            label: reason.label,
            tone: reason.tone,
            priority: reason.priority,
            dismissible: reason.dismissible,
            at: reason.at,
          })
        }
      }
    })
    return out.sort((left, right) => (
      left.priority - right.priority
      || right.at - left.at
      || left.key.localeCompare(right.key)
    ))
  }, [hosts, meQueries, fleetQueries])

  const waitingItems = useMemo(
    () => items.filter((item) => (
      item.session.activity?.state === 'waiting'
      && (item.session.activity.attentionKind === 'permission' || item.session.activity.attentionKind === 'question')
    )),
    [items],
  )
  const waitingSignature = waitingItems.map((item) => item.key).join(',')

  useEffect(() => {
    // Drop cached requests for sessions that are no longer waiting.
    setRequests((current) => {
      const keys = Object.keys(current)
      if (keys.length === 0) return current
      const waitingKeys = new Set(waitingItems.map((item) => item.key))
      let changed = false
      const next = { ...current }
      for (const key of keys) {
        if (!waitingKeys.has(key)) {
          delete next[key]
          changed = true
        }
      }
      return changed ? next : current
    })
    // Only the set of waiting sessions matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingSignature])

  useEffect(() => {
    for (const item of waitingItems) {
      if (requestsRef.current[item.key] !== undefined || inFlightRequestsRef.current.has(item.key)) continue
      const paired = hosts.find((host) => host.instanceId === item.instanceId)
      if (paired === undefined) continue
      inFlightRequestsRef.current.add(item.key)
      void hostClientFor(paired)
        .request<ChatHistory>(
          `/m/v1/hosts/${encodeURIComponent(item.hostId)}/sessions/${encodeURIComponent(item.session.id)}/chat/history?limit=50`,
        )
        .then((history) => {
          const pending = history.requests?.find((request) => (
            request.state === 'pending'
            && (request.kind === 'permission' || request.kind === 'question')
          ))
          setRequests((current) => ({ ...current, [item.key]: pending ?? null }))
        })
        .catch(() => {
          setRequests((current) => ({ ...current, [item.key]: null }))
        })
        .finally(() => {
          inFlightRequestsRef.current.delete(item.key)
        })
    }
    // Fetch details only when the set of waiting sessions changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingSignature, hosts])

  const working = useMemo(() => {
    const out: InboxWorkingItem[] = []
    hosts.forEach((paired, index) => {
      if (meQueries[index]?.isSuccess !== true) return
      const fleet = fleetQueries[index]?.data
      if (fleet === undefined) return
      for (const host of fleet.hosts) {
        if (!host.online) continue
        for (const session of fleet.sessionsByHost[host.id] ?? []) {
          if (session.harness === 'shell' || session.kind === 'terminal') continue
          if (session.activity?.state !== 'working') continue
          out.push({
            key: `${paired.instanceId}:${host.id}:${session.id}`,
            instanceId: paired.instanceId,
            hostId: host.id,
            host,
            session,
            worktree: worktreeContextOf(fleet, host.id, session.worktreeId),
          })
        }
      }
    })
    return out.sort((left, right) => (
      (right.session.activity?.since ?? 0) - (left.session.activity?.since ?? 0)
      || left.key.localeCompare(right.key)
    ))
  }, [hosts, meQueries, fleetQueries])

  const fleetHosts = useMemo(() => {
    const out: InboxHostEntry[] = []
    hosts.forEach((paired, index) => {
      if (meQueries[index]?.isSuccess !== true) return
      const fleet = fleetQueries[index]?.data
      if (fleet === undefined) return
      for (const host of fleet.hosts) {
        const repos = fleet.reposByHost[host.id] ?? []
        const fleetWorktrees = fleet.worktreesByHost[host.id] ?? []
        const sessions = fleet.sessionsByHost[host.id] ?? []
        out.push({
          key: `${paired.instanceId}:${host.id}`,
          instanceId: paired.instanceId,
          desktopName: paired.name,
          host,
          repos: repos.map((repo) => ({
            repo,
            worktrees: fleetWorktrees
              .filter((entry) => entry.worktree.repoId === repo.id)
              .map((entry) => ({
                worktree: entry.worktree,
                info: {
                  id: entry.worktree.id,
                  repoId: entry.worktree.repoId,
                  repoName: entry.repoName,
                  branch: entry.worktree.branch,
                  path: entry.worktree.path,
                  kind: entry.worktree.kind,
                },
                sessions: sessions.filter((session) => session.worktreeId === entry.worktree.id),
              })),
          })),
        })
      }
    })
    return out
  }, [hosts, meQueries, fleetQueries])

  const hostStatus = useMemo<HostStatusSummary>(() => {
    let totalHosts = 0
    let onlineHosts = 0
    let onlineDesktops = 0
    const totalDesktops = hosts.length
    let singleName: string | null = null
    let singleOnline = false
    hosts.forEach((paired, index) => {
      const connected = meQueries[index]?.isSuccess === true
      if (connected) onlineDesktops += 1
      const fleet = fleetQueries[index]?.data
      if (connected && fleet !== undefined && fleet.hosts.length > 0) {
        totalHosts += fleet.hosts.length
        onlineHosts += fleet.hosts.filter((host) => host.online).length
        if (fleet.hosts.length === 1) {
          singleName = fleet.hosts[0]?.name ?? paired.name
          singleOnline = fleet.hosts[0]?.online === true
        }
      } else {
        totalHosts += 1
        if (totalDesktops === 1 && singleName === null) {
          singleName = paired.name
          singleOnline = connected
        }
      }
    })
    let label = 'Not paired'
    let tone: HostStatusSummary['tone'] = 'faint'
    if (totalDesktops > 0) {
      if (totalHosts <= 1) {
        label = `${singleName ?? hosts[0]?.name ?? 'Desktop'} · ${singleOnline ? 'online' : 'offline'}`
        tone = singleOnline ? 'green' : 'faint'
      } else if (onlineHosts === totalHosts) {
        label = `${totalHosts} hosts`
        tone = 'green'
      } else {
        label = `${onlineHosts} of ${totalHosts} online`
        tone = onlineHosts > 0 ? 'green' : 'faint'
      }
    }
    return { label, tone, onlineHosts, totalHosts, onlineDesktops, totalDesktops }
  }, [hosts, meQueries, fleetQueries])

  const hostNames = useMemo(() => {
    const map: Record<string, string> = {}
    hosts.forEach((paired, index) => {
      map[`${paired.instanceId}:`] = paired.name
      for (const host of fleetQueries[index]?.data?.hosts ?? []) {
        map[`${paired.instanceId}:${host.id}`] = host.name
      }
    })
    return map
  }, [hosts, fleetQueries])

  const hostName = useCallback(
    (instanceId: string, hostId: string): string => (
      hostNames[`${instanceId}:${hostId}`] ?? hostNames[`${instanceId}:`] ?? 'Desktop'
    ),
    [hostNames],
  )

  const hasFleetData = hosts.some((_, index) => fleetQueries[index]?.data !== undefined)
  const loading = hosts.length > 0 && !hasFleetData && (
    meQueries.some((query) => query.isLoading) || fleetQueries.some((query) => query.isLoading)
  )
  const offlineDesktops = hosts.filter((_, index) => meQueries[index]?.isSuccess !== true).length

  const onlineEntries = useMemo(() => {
    const out: Array<{ instanceId: string; hostId: string; client: HostClient; hostName: string }> = []
    hosts.forEach((paired, index) => {
      if (meQueries[index]?.isSuccess !== true) return
      const client = clients[index]
      const fleet = fleetQueries[index]?.data
      if (client === undefined || fleet === undefined) return
      for (const host of fleet.hosts) {
        if (host.online) out.push({ instanceId: paired.instanceId, hostId: host.id, client, hostName: host.name })
      }
    })
    return out
  }, [hosts, clients, meQueries, fleetQueries])
  const onlineSignature = onlineEntries.map((entry) => `${entry.instanceId}:${entry.hostId}`).join(',')
  onlineEntriesRef.current = onlineEntries.map((entry) => ({
    instanceId: entry.instanceId,
    hostId: entry.hostId,
    hostName: entry.hostName,
  }))

  useEffect(() => {
    const controllers: MobileHostEvents[] = []
    const notifyOnce = (key: string, title: string, body: string, sessionKey: string, data: Record<string, string>) => {
      if (activeSessionRef.current === sessionKey) return
      if (AppState.currentState !== 'active') return
      if (notifiedRef.current.has(key)) return
      notifiedRef.current.add(key)
      if (notifiedRef.current.size > 200) notifiedRef.current.clear()
      void notifyLocal(title, body, data)
    }
    const sessionTitle = (instanceId: string, hostId: string, sessionId: string): string => {
      const fleet = queryClient.getQueryData<FleetSnapshot>(['fleet', instanceId])
      const session = fleet?.sessionsByHost[hostId]?.find((entry) => entry.id === sessionId)
      return session?.title || session?.harness || 'Session'
    }
    for (const entry of onlineEntries) {
      const controller = new MobileHostEvents({
        client: entry.client,
        hostId: entry.hostId,
        retryDelay: defaultRetry,
        onEvent: (event) => {
          if (event.kind === 'chat.event') {
            dispatchChatEvents(entry.hostId, event.chat)
            for (const chatEvent of event.chat) {
              const data = eventData(chatEvent.data)
              const sessionId = chatEvent.sessionId
              const sessionKey = `${entry.instanceId}:${entry.hostId}:${sessionId}`
              const dataFields = { instanceId: entry.instanceId, hostId: entry.hostId, sessionId }
              const requestType = chatEvent.type === 'permission.requested'
                ? 'permission'
                : chatEvent.type === 'question.requested'
                  ? 'question'
                  : null
              if (requestType !== null) {
                const requestId = String(data.requestId ?? chatEvent.turnId ?? chatEvent.ordinal)
                const request: ChatRequest = {
                  requestId,
                  ...(chatEvent.turnId === undefined ? {} : { turnId: chatEvent.turnId }),
                  kind: requestType,
                  state: 'pending',
                  payload: data,
                  createdAt: new Date().toISOString(),
                  resolvedAt: null,
                }
                setRequests((current) => ({ ...current, [sessionKey]: request }))
                const title = sessionTitle(entry.instanceId, entry.hostId, sessionId)
                notifyOnce(
                  `${requestType === 'permission' ? 'perm' : 'question'}:${sessionId}:${requestId}`,
                  requestType === 'permission' ? 'Permission needed' : 'Question for you',
                  `${title} · ${entry.hostName}`,
                  sessionKey,
                  dataFields,
                )
              } else if (chatEvent.type === 'permission.resolved' || chatEvent.type === 'question.resolved') {
                setRequests((current) => {
                  if (!(sessionKey in current)) return current
                  const next = { ...current }
                  delete next[sessionKey]
                  return next
                })
              }
            }
            return
          }
          applyFleetEvent(queryClient, entry.instanceId, entry.hostId, event)
          if (
            event.kind === 'repo.changed'
            || event.kind === 'repo.removed'
            || event.kind === 'worktree.changed'
            || event.kind === 'worktree.removed'
          ) {
            void queryClient.invalidateQueries({ queryKey: ['fleet', entry.instanceId] })
          }
          if ((event.kind === 'session.changed' || event.kind === 'session.activity') && event.session !== null) {
            const session = event.session
            const reason = attentionReason(session)
            if (reason === null) return
            // Waiting states are announced by their permission/question events.
            if (session.activity?.state === 'waiting') return
            const sessionKey = `${entry.instanceId}:${entry.hostId}:${session.id}`
            const title = session.title || session.harness || 'Session'
            notifyOnce(
              `session:${session.id}:${reason.label}:${String(reason.at)}`,
              reason.tone === 'danger' ? 'Session failed' : reason.tone === 'success' ? 'Session finished' : 'Session stopped',
              `${title} · ${entry.hostName}`,
              sessionKey,
              { instanceId: entry.instanceId, hostId: entry.hostId, sessionId: session.id },
            )
          }
        },
        onSync: () => {
          void queryClient.invalidateQueries({ queryKey: ['fleet', entry.instanceId] })
          publishHostSync(entry.hostId)
        },
      })
      controller.start()
      controllers.push(controller)
    }
    return () => {
      for (const controller of controllers) controller.dispose()
    }
    // The signature tracks which host sockets should be open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlineSignature, queryClient])

  useEffect(() => {
    const openNotification = (data: Record<string, unknown>): void => {
      const instanceId = typeof data.instanceId === 'string' ? data.instanceId : ''
      const hostId = typeof data.hostId === 'string' ? data.hostId : ''
      const sessionId = typeof data.sessionId === 'string' ? data.sessionId : ''
      if (instanceId === '' || hostId === '' || sessionId === '') return
      router.push({
        pathname: '/session/[instanceId]/[hostId]/[sessionId]',
        params: { instanceId, hostId, sessionId },
      })
    }
    configureNotifications()
    return onNotificationTap((data) => {
      // A cold-start notification can resolve before the root navigator is
      // mounted; pushing then is dropped, so wait for navigation to be ready.
      if (!navigationReadyRef.current) {
        pendingNotificationRef.current = data
        return
      }
      openNotification(data)
    })
  }, [])

  useEffect(() => {
    if (!navigationReady) return
    const pending = pendingNotificationRef.current
    if (pending === null) return
    pendingNotificationRef.current = null
    const instanceId = typeof pending.instanceId === 'string' ? pending.instanceId : ''
    const hostId = typeof pending.hostId === 'string' ? pending.hostId : ''
    const sessionId = typeof pending.sessionId === 'string' ? pending.sessionId : ''
    if (instanceId === '' || hostId === '' || sessionId === '') return
    router.push({
      pathname: '/session/[instanceId]/[hostId]/[sessionId]',
      params: { instanceId, hostId, sessionId },
    })
  }, [navigationReady])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return
      void queryClient.invalidateQueries({ queryKey: ['fleet'] })
      void queryClient.invalidateQueries({ queryKey: ['instance'] })
      for (const entry of onlineEntriesRef.current) publishHostSync(entry.hostId)
    })
    return () => subscription.remove()
  }, [queryClient])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: ['fleet'] }),
        queryClient.refetchQueries({ queryKey: ['instance'] }),
      ])
    } finally {
      setRefreshing(false)
    }
  }, [queryClient])

  const dismiss = useCallback(async (item: InboxItem) => {
    const paired = hosts.find((host) => host.instanceId === item.instanceId)
    if (paired === undefined) throw new Error('This desktop is no longer paired.')
    const updated = await acknowledgeSession(hostClientFor(paired), item.hostId, item.session.id)
    queryClient.setQueryData<FleetSnapshot>(['fleet', item.instanceId], (current) => (
      current === undefined ? current : replaceSession(current, item.hostId, updated)
    ))
  }, [hosts, queryClient])

  const markRead = useCallback((item: InboxItem) => {
    const paired = hosts.find((host) => host.instanceId === item.instanceId)
    if (paired === undefined) return
    queryClient.setQueryData<FleetSnapshot>(['fleet', item.instanceId], (current) => (
      current === undefined ? current : patchSessionUnread(current, item.hostId, item.session.id)
    ))
    void markSessionRead(hostClientFor(paired), item.hostId, item.session.id).catch(() => undefined)
  }, [hosts, queryClient])

  const respondPermission = useCallback(async (
    item: InboxItem,
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
  ) => {
    const paired = hosts.find((host) => host.instanceId === item.instanceId)
    if (paired === undefined) throw new Error('This desktop is no longer paired.')
    await hostClientFor(paired).request<{ ok: boolean }>(
      `/m/v1/hosts/${encodeURIComponent(item.hostId)}/sessions/${encodeURIComponent(item.session.id)}/permissions`,
      { method: 'POST', body: { requestId, decision } },
    )
    setRequests((current) => {
      if (!(item.key in current)) return current
      const next = { ...current }
      delete next[item.key]
      return next
    })
    queryClient.setQueryData<FleetSnapshot>(['fleet', item.instanceId], (current) => (
      current === undefined ? current : patchSessionResolved(current, item.hostId, item.session.id)
    ))
    void queryClient.invalidateQueries({ queryKey: ['fleet', item.instanceId] })
  }, [hosts, queryClient])

  const respondQuestion = useCallback(async (
    item: InboxItem,
    requestId: string,
    answers: string[],
  ) => {
    const paired = hosts.find((host) => host.instanceId === item.instanceId)
    if (paired === undefined) throw new Error('This desktop is no longer paired.')
    await hostClientFor(paired).request<{ ok: boolean }>(
      `/m/v1/hosts/${encodeURIComponent(item.hostId)}/sessions/${encodeURIComponent(item.session.id)}/questions`,
      { method: 'POST', body: { requestId, answers } },
    )
    setRequests((current) => {
      if (!(item.key in current)) return current
      const next = { ...current }
      delete next[item.key]
      return next
    })
    queryClient.setQueryData<FleetSnapshot>(['fleet', item.instanceId], (current) => (
      current === undefined ? current : patchSessionResolved(current, item.hostId, item.session.id)
    ))
    void queryClient.invalidateQueries({ queryKey: ['fleet', item.instanceId] })
  }, [hosts, queryClient])

  const setActiveSession = useCallback((key: string | null) => {
    activeSessionRef.current = key
  }, [])

  const value = useMemo(
    () => ({
      items,
      working,
      fleetHosts,
      hostStatus,
      requests,
      loading,
      refreshing,
      offlineDesktops,
      refresh,
      dismiss,
      markRead,
      hostName,
      setActiveSession,
      respondPermission,
      respondQuestion,
    }),
    [
      items,
      working,
      fleetHosts,
      hostStatus,
      requests,
      loading,
      refreshing,
      offlineDesktops,
      refresh,
      dismiss,
      markRead,
      hostName,
      setActiveSession,
      respondPermission,
      respondQuestion,
    ],
  )
  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>
}
