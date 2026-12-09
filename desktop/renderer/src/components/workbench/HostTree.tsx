import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { ApiError } from '@shared/client/api/client'
import { listHosts } from '@shared/client/api/hosts'
import { listRepos } from '@shared/client/api/repos'
import { getWorktree, listWorktrees } from '@shared/client/api/worktrees'
import {
  acknowledgeSession,
  listHostSessions,
  listSessions,
  markSessionRead,
  removeSession,
  restartSession,
  resumeSession,
  stopSession,
} from '@shared/client/api/sessions'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Worktree } from '@shared/client/types/worktree'
import type { Session } from '@shared/client/types/session'
import {
  Alert,
  Button,
  Menu,
  Tree,
  type MenuAnchor,
  type MenuItem,
  type TreeNode,
  type TreeReorder,
} from '../ui'
import { moveId } from '@shared/workbench/sidebar-order'
import {
  buildHostRows,
  hostKey,
  parseWorkbenchKey,
  repoKey,
  repoPrimaryLabel,
  resolveSelection,
  sessionPrimaryLabel,
  worktreeKey,
  worktreePrimaryLabel,
  type HostSelection,
  type RepoSelection,
  type SessionActionKind,
  type SessionSelection,
  type WorkbenchData,
  type WorkbenchSelection,
  type WorktreeSelection,
} from './tree-model'
import { translate as tr, useT } from '../../i18n'
import { buildWorkbenchTreeData } from './tree-view'
import {
  menuItemsForSelection,
  type NodeMenuAction,
} from './node-menu'
import {
  addRepoToList,
  addSessionToMap,
  addWorktreeToList,
  removeFleetSession,
  removeSessionFromMap,
  removeWorktreeFromList,
  removeWorktreeSnapshot,
  renameHostInList,
  renameRepoInList,
  replaceSessionInMap,
  upsertFleetSession,
  upsertRepoSnapshot,
  upsertSessionSnapshot,
  upsertWorktreeSnapshot,
} from './tree-mutations'
import { HostEventsController, type HostEvent } from './host-events-controller'
import {
  buildAttentionItems,
  relativeAge,
  type AttentionItem,
  type AttentionTone,
} from './attention'
import { WorkbenchDialogs } from './actions/WorkbenchDialogs'
import type { WorkbenchDialog } from './actions/dialog-types'
import { PlusIcon, ServerIcon } from './icons'

export interface HostTreeApi {
  openAddProject: () => void
  refresh: () => void
}

interface HostTreeProps {
  selectedKey: string | null
  activeSessionId?: string | null
  isAdmin: boolean
  onSelect: (selection: WorkbenchSelection | null) => void
  onSessionAction?: (
    action: SessionActionKind | 'rename',
    selection: SessionSelection,
  ) => void
  onWorktreeRemoved?: (host: Host, repo: Repo, worktree: Worktree) => void
  onRepositoryRemoved?: (host: Host, repo: Repo) => void
  onHostRevoked?: (host: Host) => void
  onOpenFiles?: (selection: WorktreeSelection) => void
  /** Emits the full active selection for the right inspector. */
  onSelectionChange?: (selection: WorkbenchSelection | null) => void
  /** Lets the shell trigger rail actions from the brand row and command palette. */
  apiRef?: MutableRefObject<HostTreeApi | null>
}

const ATTENTION_LIMIT = 5

interface TreeMenuState {
  key: string
  anchor: MenuAnchor
  selection: WorkbenchSelection
}

interface SidebarPrefs {
  pins: string[]
  orders: Record<string, string[]>
}

const SIDEBAR_PREFS_KEY = 'icode.desktop.sidebar-prefs'

function loadSidebarPrefs(): SidebarPrefs {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_PREFS_KEY)
    if (raw === null) return { pins: [], orders: {} }
    const parsed = JSON.parse(raw) as { pins?: unknown; orders?: unknown }
    const pins = Array.isArray(parsed.pins)
      ? parsed.pins.filter((entry): entry is string => typeof entry === 'string')
      : []
    const orders: Record<string, string[]> = {}
    if (parsed.orders !== null && typeof parsed.orders === 'object') {
      for (const [parent, value] of Object.entries(parsed.orders as Record<string, unknown>)) {
        if (Array.isArray(value)) {
          orders[parent] = value.filter((entry): entry is string => typeof entry === 'string')
        }
      }
    }
    return { pins, orders }
  } catch {
    return { pins: [], orders: {} }
  }
}

function sortTreeSiblings(nodes: TreeNode[], prefs: SidebarPrefs): TreeNode[] {
  const pinned = new Map(prefs.pins.map((key, index) => [key, index]))
  return [...nodes].sort((left, right) => {
    const leftKey = String(left.key)
    const rightKey = String(right.key)
    const leftPinned = pinned.get(leftKey)
    const rightPinned = pinned.get(rightKey)
    if (leftPinned !== undefined || rightPinned !== undefined) {
      if (leftPinned === undefined) return 1
      if (rightPinned === undefined) return -1
      return leftPinned - rightPinned
    }
    return 0
  })
}

function applySidebarPrefs(
  nodes: TreeNode[],
  parentKey: string,
  prefs: SidebarPrefs,
  isFixed: (key: string) => boolean,
): TreeNode[] {
  const order = prefs.orders[parentKey]
  const byOrder = order === undefined
    ? nodes
    : [...nodes].sort((left, right) => {
        const leftIndex = order.indexOf(String(left.key))
        const rightIndex = order.indexOf(String(right.key))
        if (leftIndex === -1 && rightIndex === -1) return 0
        if (leftIndex === -1) return 1
        if (rightIndex === -1) return -1
        return leftIndex - rightIndex
      })
  const ranked = sortTreeSiblings(byOrder, prefs)
  // Fixed rows (the primary worktree) stay ahead of pins and manual order.
  const fixed: TreeNode[] = []
  const movable: TreeNode[] = []
  for (const node of ranked) {
    if (isFixed(String(node.key))) fixed.push(node)
    else movable.push(node)
  }
  return [...fixed, ...movable].map((node) => (
    node.children === undefined
      ? node
      : { ...node, children: applySidebarPrefs(node.children, String(node.key), prefs, isFixed) }
  ))
}

function findSiblingGroup(
  nodes: TreeNode[],
  key: string,
  parentKey = 'root',
): { parentKey: string; siblings: TreeNode[]; index: number } | null {
  const index = nodes.findIndex((node) => String(node.key) === key)
  if (index >= 0) return { parentKey, siblings: nodes, index }
  for (const node of nodes) {
    if (node.children === undefined) continue
    const found = findSiblingGroup(node.children, key, String(node.key))
    if (found !== null) return found
  }
  return null
}

function describeLoadError(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.code === 'host_offline') return tr('Host is offline or unavailable.')
    if (cause.code === 'host_timeout') return tr('Host request timed out.')
    if (cause.code === 'repo_not_found') return tr('Repository no longer exists.')
    if (cause.code === 'host_busy') return tr('Host is busy. Try again.')
    return cause.message
  }
  return cause instanceof Error ? cause.message : tr('Unable to load data.')
}

function hostListSignature(hosts: Host[]): string {
  return hosts
    .map((host) => [
      host.id,
      host.name,
      host.online ? '1' : '0',
      host.revoked ? '1' : '0',
      host.platform,
      host.arch,
      host.version,
    ].join('\u0001'))
    .join('\u0002')
}

function pruneByHost<T>(current: Record<string, T>, activeHosts: Set<string>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(current).filter(([key]) => {
      const parsed = parseWorkbenchKey(key)
      return parsed !== null && 'hostId' in parsed && activeHosts.has(parsed.hostId)
    }),
  )
}

function findCachedWorktree(
  worktreesByRepo: Record<string, Worktree[]>,
  worktreeId: string,
): Worktree | null {
  for (const worktrees of Object.values(worktreesByRepo)) {
    const found = worktrees.find((entry) => entry.id === worktreeId)
    if (found !== undefined) return found
  }
  return null
}

function attentionDotClass(tone: AttentionTone): string {
  if (tone === 'danger') return 'bg-danger'
  if (tone === 'warning') return 'bg-warning'
  return 'bg-success'
}

function attentionTextClass(tone: AttentionTone): string {
  if (tone === 'danger') return 'text-danger'
  if (tone === 'warning') return 'text-warning'
  return 'text-success'
}

export function HostTree({
  selectedKey,
  activeSessionId = null,
  isAdmin,
  onSelect,
  onSessionAction,
  onWorktreeRemoved,
  onRepositoryRemoved,
  onHostRevoked,
  onOpenFiles,
  onSelectionChange,
  apiRef,
}: HostTreeProps) {
  const t = useT()
  const [hosts, setHosts] = useState<Host[]>([])
  const [reposByHost, setReposByHost] = useState<Record<string, Repo[]>>({})
  const [worktreesByRepo, setWorktreesByRepo] = useState<Record<string, Worktree[]>>({})
  const [truncatedByRepo, setTruncatedByRepo] = useState<Record<string, boolean>>({})
  const [sessionsByWorktree, setSessionsByWorktree] = useState<Record<string, Session[]>>({})
  const [truncatedByWorktree, setTruncatedByWorktree] = useState<Record<string, boolean>>({})
  const [fleetSessions, setFleetSessions] = useState<Record<string, Session[]>>({})
  const [initialLoading, setInitialLoading] = useState(true)
  const [hostError, setHostError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<{ key: string; message: string } | null>(null)
  const [menu, setMenu] = useState<TreeMenuState | null>(null)
  const [pendingAction, setPendingAction] = useState<SessionActionKind | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [removal, setRemoval] = useState<SessionSelection | null>(null)
  const [removing, setRemoving] = useState(false)
  const [dialog, setDialog] = useState<WorkbenchDialog | null>(null)
  const [openingAttention, setOpeningAttention] = useState<string | null>(null)
  const [showAllAttention, setShowAllAttention] = useState(false)
  const [projectsMenu, setProjectsMenu] = useState<MenuAnchor | null>(null)
  const [expandedKeys, setExpandedKeys] = useState<string[]>([])
  const [attentionNow, setAttentionNow] = useState(() => Date.now())
  const [sidebarPrefs, setSidebarPrefs] = useState<SidebarPrefs>(loadSidebarPrefs)
  const hostRequest = useRef(0)
  const fleetRequest = useRef(0)
  const hostSignatureRef = useRef('')
  const addProjectButtonRef = useRef<HTMLButtonElement | null>(null)
  const autoExpanded = useRef(false)
  const autoSelected = useRef(false)
  const eventsControllers = useRef<Map<string, HostEventsController>>(new Map())
  const dataRef = useRef<WorkbenchData | null>(null)
  const onSelectionChangeRef = useRef(onSelectionChange)
  onSelectionChangeRef.current = onSelectionChange
  const callbacksRef = useRef({
    onSessionAction,
    onWorktreeRemoved,
    onRepositoryRemoved,
  })
  callbacksRef.current = { onSessionAction, onWorktreeRemoved, onRepositoryRemoved }

  const loadHosts = useCallback(async (initial: boolean, force = false) => {
    const request = ++hostRequest.current
    if (initial) setInitialLoading(true)
    try {
      const result = await listHosts()
      if (request !== hostRequest.current) return
      const signature = hostListSignature(result.hosts)
      const unchanged = signature === hostSignatureRef.current
      hostSignatureRef.current = signature
      if (!initial && !force && unchanged) {
        setHostError(null)
        return
      }
      const activeHosts = new Set(result.hosts.map((host) => host.id))
      setHosts(result.hosts)
      setReposByHost((current) => {
        return Object.fromEntries(
          Object.entries(current).filter(([hostId]) => activeHosts.has(hostId)),
        )
      })
      setWorktreesByRepo((current) => pruneByHost(current, activeHosts))
      setTruncatedByRepo((current) => pruneByHost(current, activeHosts))
      setSessionsByWorktree((current) => pruneByHost(current, activeHosts))
      setTruncatedByWorktree((current) => pruneByHost(current, activeHosts))
      setHostError(null)
    } catch (cause) {
      if (request !== hostRequest.current) return
      setHostError(cause instanceof Error ? cause.message : tr('Unable to load hosts.'))
    } finally {
      if (request === hostRequest.current) {
        setInitialLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadHosts(true)
  }, [loadHosts])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadHosts(false)
    }, 5_000)
    return () => window.clearInterval(timer)
  }, [loadHosts])

  const openAddProject = useCallback((): void => {
    const anchor = addProjectButtonRef.current
    if (anchor === null) return
    const rect = anchor.getBoundingClientRect()
    setProjectsMenu({ x: rect.left, y: rect.bottom + 4, element: anchor })
  }, [])

  useEffect(() => {
    if (apiRef === undefined) return
    apiRef.current = {
      openAddProject,
      refresh: () => {
        void loadHosts(false, true)
      },
    }
    return () => {
      apiRef.current = null
    }
  }, [apiRef, loadHosts, openAddProject])

  const loadFleet = useCallback(async (hostList: Host[]): Promise<void> => {
    const request = ++fleetRequest.current
    const online = hostList.filter((host) => host.online)
    const results = await Promise.all(online.map(async (host) => {
      try {
        const result = await listHostSessions(host.id)
        return [host.id, result.sessions] as const
      } catch {
        return [host.id, null] as const
      }
    }))
    if (request !== fleetRequest.current) return
    setFleetSessions((current) => {
      const next = { ...current }
      for (const [hostId, sessions] of results) {
        if (sessions !== null) next[hostId] = sessions
      }
      return next
    })
  }, [])

  const applyHostEvent = useCallback((hostId: string, event: HostEvent): void => {
    switch (event.kind) {
      case 'repo.changed': {
        const repo = event.repo
        if (repo === null) return
        setReposByHost((current) => upsertRepoSnapshot(current, hostId, repo))
        return
      }
      case 'repo.removed': {
        const removedId = event.removedId
        if (removedId === null) return
        const snapshot = dataRef.current
        const host = snapshot?.hosts.find((entry) => entry.id === hostId)
        const repo = snapshot?.reposByHost[hostId]?.find((entry) => entry.id === removedId)
        setReposByHost((current) => {
          const existing = current[hostId]
          return existing === undefined
            ? current
            : { ...current, [hostId]: existing.filter((entry) => entry.id !== removedId) }
        })
        const repoKeyValue = repoKey(hostId, removedId)
        setWorktreesByRepo((current) => {
          const next = { ...current }
          delete next[repoKeyValue]
          return next
        })
        setTruncatedByRepo((current) => {
          const next = { ...current }
          delete next[repoKeyValue]
          return next
        })
        const prefix = `worktree:${hostId}:${removedId}:`
        setSessionsByWorktree((current) => Object.fromEntries(
          Object.entries(current).filter(([key]) => !key.startsWith(prefix)),
        ))
        setTruncatedByWorktree((current) => Object.fromEntries(
          Object.entries(current).filter(([key]) => !key.startsWith(prefix)),
        ))
        if (host !== undefined && repo !== undefined) {
          callbacksRef.current.onRepositoryRemoved?.(host, repo)
        }
        return
      }
      case 'worktree.changed': {
        const worktree = event.worktree
        if (worktree === null) return
        setWorktreesByRepo((current) => upsertWorktreeSnapshot(current, hostId, worktree))
        return
      }
      case 'worktree.removed': {
        const removedId = event.removedId
        if (removedId === null) return
        setWorktreesByRepo((current) => removeWorktreeSnapshot(current, removedId))
        setSessionsByWorktree((current) => Object.fromEntries(
          Object.entries(current).filter(([key]) => !key.endsWith(`:${removedId}`)),
        ))
        setTruncatedByWorktree((current) => Object.fromEntries(
          Object.entries(current).filter(([key]) => !key.endsWith(`:${removedId}`)),
        ))
        setFleetSessions((current) => Object.fromEntries(
          Object.entries(current).map(([id, sessions]) => [
            id,
            sessions.filter((session) => session.worktreeId !== removedId),
          ]),
        ))
        const snapshot = dataRef.current
        const host = snapshot?.hosts.find((entry) => entry.id === hostId)
        const worktree = snapshot === null
          ? null
          : findCachedWorktree(snapshot.worktreesByRepo, removedId)
        const repo = host !== undefined && worktree !== null
          ? snapshot?.reposByHost[hostId]?.find((entry) => entry.id === worktree.repoId)
          : undefined
        if (host !== undefined && worktree !== null && repo !== undefined) {
          callbacksRef.current.onWorktreeRemoved?.(host, repo, worktree)
        }
        return
      }
      case 'session.changed':
      case 'session.activity': {
        const session = event.session
        if (session === null) return
        setSessionsByWorktree((current) => upsertSessionSnapshot(current, session))
        setFleetSessions((current) => upsertFleetSession(current, hostId, session))
        return
      }
      case 'session.removed': {
        const removedId = event.removedId
        if (removedId === null) return
        setSessionsByWorktree((current) => removeSessionFromMap(current, removedId))
        setFleetSessions((current) => removeFleetSession(current, removedId))
        const snapshot = dataRef.current
        if (snapshot === null) return
        const host = snapshot.hosts.find((entry) => entry.id === hostId)
        if (host === undefined) return
        for (const [key, sessions] of Object.entries(snapshot.sessionsByWorktree)) {
          const parsed = parseWorkbenchKey(key)
          if (!parsed || parsed.kind !== 'worktree' || parsed.hostId !== hostId) continue
          const session = sessions.find((entry) => entry.id === removedId)
          if (session === undefined) continue
          const repo = snapshot.reposByHost[hostId]?.find((entry) => entry.id === parsed.repoId)
          const worktree = snapshot.worktreesByRepo[
            repoKey(hostId, parsed.repoId)
          ]?.find((entry) => entry.id === parsed.worktreeId)
          if (repo !== undefined && worktree !== undefined) {
            callbacksRef.current.onSessionAction?.('remove', {
              kind: 'session',
              host,
              repo,
              worktree,
              session,
            })
          }
          return
        }
        return
      }
      default:
        return
    }
  }, [])

  const resyncHost = useCallback(async (hostId: string): Promise<void> => {
    const snapshot = dataRef.current
    const host = snapshot?.hosts.find((entry) => entry.id === hostId)
    if (snapshot === null || host === undefined || !host.online) return
    const tasks: Promise<void>[] = []
    tasks.push(listHostSessions(hostId)
      .then((result) => {
        setFleetSessions((current) => ({ ...current, [hostId]: result.sessions }))
      })
      .catch(() => undefined))
    if (snapshot.reposByHost[hostId] !== undefined) {
      tasks.push(listRepos(hostId)
        .then((result) => {
          setReposByHost((current) => ({ ...current, [hostId]: result.repositories }))
        })
        .catch(() => undefined))
    }
    for (const key of Object.keys(snapshot.worktreesByRepo)) {
      const parsed = parseWorkbenchKey(key)
      if (!parsed || !('repoId' in parsed) || parsed.hostId !== hostId) continue
      tasks.push(listWorktrees(hostId, parsed.repoId)
        .then((result) => {
          setWorktreesByRepo((current) => ({ ...current, [key]: result.worktrees }))
          setTruncatedByRepo((current) => ({ ...current, [key]: result.truncated }))
        })
        .catch(() => undefined))
    }
    for (const key of Object.keys(snapshot.sessionsByWorktree)) {
      const parsed = parseWorkbenchKey(key)
      if (!parsed || parsed.kind !== 'worktree' || parsed.hostId !== hostId) continue
      tasks.push(listSessions(hostId, parsed.worktreeId)
        .then((result) => {
          setSessionsByWorktree((current) => ({ ...current, [key]: result.sessions }))
          setTruncatedByWorktree((current) => ({ ...current, [key]: result.truncated }))
        })
        .catch(() => undefined))
    }
    await Promise.all(tasks)
  }, [])

  useEffect(() => {
    if (initialLoading) return
    void loadFleet(hosts)
  }, [hosts, initialLoading, loadFleet])

  useEffect(() => {
    const controllers = eventsControllers.current
    const online = new Set(hosts.filter((host) => host.online).map((host) => host.id))
    for (const [hostId, controller] of controllers) {
      if (online.has(hostId)) continue
      controller.dispose()
      controllers.delete(hostId)
    }
    for (const host of hosts) {
      if (!host.online || controllers.has(host.id)) continue
      const controller = new HostEventsController({
        hostId: host.id,
        onEvent: (event) => applyHostEvent(host.id, event),
        onSync: () => {
          void resyncHost(host.id)
        },
      })
      controllers.set(host.id, controller)
      controller.start()
    }
  }, [hosts, applyHostEvent, resyncHost])

  useEffect(() => () => {
    for (const controller of eventsControllers.current.values()) controller.dispose()
    eventsControllers.current.clear()
  }, [])

  useEffect(() => {
    if (activeSessionId === null) return
    for (const [hostId, sessions] of Object.entries(fleetSessions)) {
      const session = sessions.find((entry) => entry.id === activeSessionId)
      if (session?.activity?.unread === true) {
        void markSessionRead(hostId, session.id).catch(() => undefined)
      }
    }
  }, [activeSessionId, fleetSessions])

  const loadRepos = useCallback(async (host: Host) => {
    if (reposByHost[host.id] !== undefined) return
    try {
      const result = await listRepos(host.id)
      setReposByHost((current) => ({ ...current, [host.id]: result.repositories }))
      setLoadError((current) => (current?.key === hostKey(host.id) ? null : current))
    } catch (cause) {
      setLoadError({
        key: hostKey(host.id),
        message: `Could not load repositories for ${host.name}. ${describeLoadError(cause)}`,
      })
      throw cause
    }
  }, [reposByHost])

  // The desktop rail hides the host group for a single local host, so the
  // host row never expands. Load its repositories eagerly instead.
  useEffect(() => {
    if (hosts.length !== 1) return
    const host = hosts[0]
    if (host === undefined || !host.online || reposByHost[host.id] !== undefined) return
    void loadRepos(host).catch(() => undefined)
  }, [hosts, loadRepos, reposByHost])

  const loadWorktrees = useCallback(async (host: Host, repo: Repo) => {
    const key = repoKey(host.id, repo.id)
    if (worktreesByRepo[key] !== undefined) return
    try {
      const result = await listWorktrees(host.id, repo.id)
      setWorktreesByRepo((current) => ({ ...current, [key]: result.worktrees }))
      setTruncatedByRepo((current) => ({ ...current, [key]: result.truncated }))
      setLoadError((current) => (current?.key === key ? null : current))
    } catch (cause) {
      setLoadError({
        key,
        message: `Could not load worktrees for ${repo.name || repoPrimaryLabel(repo)}. ${describeLoadError(cause)}`,
      })
      throw cause
    }
  }, [worktreesByRepo])

  const loadSessions = useCallback(async (host: Host, repo: Repo, worktree: Worktree) => {
    const key = worktreeKey(host.id, repo.id, worktree.id)
    if (sessionsByWorktree[key] !== undefined) return
    try {
      const result = await listSessions(host.id, worktree.id)
      setSessionsByWorktree((current) => ({ ...current, [key]: result.sessions }))
      setTruncatedByWorktree((current) => ({ ...current, [key]: result.truncated }))
      setLoadError((current) => (current?.key === key ? null : current))
    } catch (cause) {
      setLoadError({
        key,
        message: `Could not load sessions for ${worktreePrimaryLabel(worktree)}. ${describeLoadError(cause)}`,
      })
      throw cause
    }
  }, [sessionsByWorktree])

  // On the single-host desktop rail, open the first project and worktree once
  // so the tree reads like the workbench baseline instead of a collapsed list.
  useEffect(() => {
    if (autoExpanded.current || initialLoading || hosts.length !== 1) return
    const host = hosts[0]
    if (host === undefined || !host.online) return
    const repos = reposByHost[host.id]
    if (repos === undefined) return
    const repo = repos[0]
    if (repo === undefined) {
      autoExpanded.current = true
      return
    }
    const repoKeyValue = repoKey(host.id, repo.id)
    const worktrees = worktreesByRepo[repoKeyValue]
    if (worktrees === undefined) {
      void loadWorktrees(host, repo).catch(() => undefined)
      return
    }
    const worktree = worktrees.find((entry) => entry.kind === 'primary') ?? worktrees[0]
    if (worktree === undefined) {
      setExpandedKeys([repoKeyValue])
      autoExpanded.current = true
      return
    }
    const sessionsKey = worktreeKey(host.id, repo.id, worktree.id)
    setExpandedKeys([repoKeyValue, sessionsKey])
    autoExpanded.current = true
    if (!autoSelected.current && selectedKey === null) {
      autoSelected.current = true
      onSelect({ kind: 'worktree', host, repo, worktree })
    }
    if (sessionsByWorktree[sessionsKey] === undefined) {
      void loadSessions(host, repo, worktree).catch(() => undefined)
    }
  }, [hosts, initialLoading, loadSessions, loadWorktrees, onSelect, reposByHost, selectedKey, sessionsByWorktree, worktreesByRepo])

  // Once more than one host is present, the rail no longer flattens the host
  // group. Expand online hosts so the selected project/worktree stays visible.
  useEffect(() => {
    if (hosts.length <= 1) return
    setExpandedKeys((current) => {
      const keys = new Set(current)
      let changed = false
      for (const host of hosts) {
        if (!host.online) continue
        const key = hostKey(host.id)
        if (!keys.has(key)) {
          keys.add(key)
          changed = true
        }
      }
      return changed ? [...keys] : current
    })
    for (const host of hosts) {
      if (host.online) void loadRepos(host).catch(() => undefined)
    }
  }, [hosts, loadRepos])

  const loadNodeKey = useCallback(async (key: string) => {
    const parsed = parseWorkbenchKey(key)
    if (!parsed) return
    if (parsed.kind === 'host') {
      const host = hosts.find((entry) => entry.id === parsed.hostId)
      if (host) await loadRepos(host)
      return
    }
    if (
      parsed.kind === 'empty-host' ||
      parsed.kind === 'empty-worktrees' ||
      parsed.kind === 'empty-sessions'
    ) return
    const host = hosts.find((entry) => entry.id === parsed.hostId)
    if (!host) return
    const repo = reposByHost[parsed.hostId]?.find((entry) => entry.id === parsed.repoId)
    if (!repo) return
    if (parsed.kind === 'repo') {
      await loadWorktrees(host, repo)
      return
    }
    if (parsed.kind !== 'worktree') return
    const repoKeyValue = repoKey(host.id, repo.id)
    const worktree = worktreesByRepo[repoKeyValue]?.find((entry) => entry.id === parsed.worktreeId)
    if (worktree) await loadSessions(host, repo, worktree)
  }, [hosts, loadRepos, loadSessions, loadWorktrees, reposByHost, worktreesByRepo])

  const loadData = useCallback(async (node: TreeNode) => {
    await loadNodeKey(String(node.key))
  }, [loadNodeKey])

  useEffect(() => {
    if (!loadError) return
    const parsed = parseWorkbenchKey(loadError.key)
    if (!parsed || !hosts.some((host) => host.id === parsed.hostId)) {
      setLoadError(null)
    }
  }, [hosts, loadError])

  const data: WorkbenchData = {
    hosts,
    reposByHost,
    worktreesByRepo,
    truncatedByRepo,
    sessionsByWorktree,
    truncatedByWorktree,
  }
  dataRef.current = data

  function isFixedSidebarKey(key: string): boolean {
    const parsed = parseWorkbenchKey(key)
    if (parsed?.kind !== 'worktree') return false
    return (worktreesByRepo[repoKey(parsed.hostId, parsed.repoId)] ?? [])
      .some((worktree) => worktree.id === parsed.worktreeId && worktree.kind === 'primary')
  }

  const attentionItems = useMemo(
    () => buildAttentionItems(hosts, fleetSessions),
    [fleetSessions, hosts],
  )

  useEffect(() => {
    if (attentionItems.length === 0) return
    const timer = window.setInterval(() => setAttentionNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [attentionItems.length])

  function describeSessionActionError(
    action: SessionActionKind,
    session: Session,
    cause: unknown,
  ): string {
    const verb = action === 'stop' ? tr('Stop') : action === 'resume' ? tr('Resume') : action === 'restart' ? tr('Restart') : tr('Remove…')
    const title = sessionPrimaryLabel(session)
    if (cause instanceof ApiError) {
      switch (cause.code) {
        case 'session_live':
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: tr('This session is already running.') })
        case 'session_starting':
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: tr('This session is starting. Try again shortly.') })
        case 'session_not_live':
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: tr('This session is not running.') })
        case 'session_not_found':
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: tr('This session no longer exists.') })
        case 'forbidden':
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: tr('Only admins can resume or restart sessions without prompts.') })
        case 'host_offline':
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: tr('The host is offline or unavailable.') })
        case 'host_timeout':
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: tr('The host request timed out.') })
        case 'host_busy':
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: tr('The host is busy. Try again.') })
        default:
          return tr('{verb} “{title}” failed. {reason}', { verb, title, reason: cause.message })
      }
    }
    return `${verb} “${title}” failed. ${cause instanceof Error ? cause.message : tr('Unable to reach the host.')}`
  }

  async function runSessionAction(
    action: Exclude<SessionActionKind, 'remove'>,
    selection: SessionSelection,
  ): Promise<void> {
    setPendingAction(action)
    setActionError(null)
    setActionNotice(null)
    try {
      let updated: Session
      let warnings: string[] | null = null
      if (action === 'stop') {
        updated = (await stopSession(selection.host.id, selection.session.id)).session
      } else if (action === 'resume') {
        const result = await resumeSession(selection.host.id, selection.session.id)
        updated = result.session
        warnings = result.warnings
      } else {
        const result = await restartSession(selection.host.id, selection.session.id)
        updated = result.session
        warnings = result.warnings
      }
      setSessionsByWorktree((current) => replaceSessionInMap(current, updated))
      if (warnings !== null && warnings.length > 0) {
        setActionNotice(warnings.join(' · '))
      }
      onSessionAction?.(action, { ...selection, session: updated })
    } catch (cause) {
      setActionError(describeSessionActionError(action, selection.session, cause))
    } finally {
      setPendingAction(null)
    }
  }

  async function confirmRemove(): Promise<void> {
    if (removal === null || removing) return
    const target = removal
    setRemoving(true)
    setActionError(null)
    setActionNotice(null)
    try {
      await removeSession(target.host.id, target.session.id)
      setSessionsByWorktree((current) => removeSessionFromMap(current, target.session.id))
      onSessionAction?.('remove', target)
      setRemoval(null)
    } catch (cause) {
      setActionError(describeSessionActionError('remove', target.session, cause))
      setRemoval(null)
    } finally {
      setRemoving(false)
    }
  }

  async function refreshHost(selection: HostSelection): Promise<void> {
    setActionError(null)
    try {
      await loadHosts(false, true)
      const result = await listRepos(selection.host.id)
      setReposByHost((current) => ({ ...current, [selection.host.id]: result.repositories }))
    } catch (cause) {
      setActionError(`Could not refresh ${selection.host.name}. ${describeLoadError(cause)}`)
    }
  }

  async function refreshRepo(selection: RepoSelection): Promise<void> {
    setActionError(null)
    try {
      const result = await listWorktrees(selection.host.id, selection.repo.id)
      const key = repoKey(selection.host.id, selection.repo.id)
      setWorktreesByRepo((current) => ({ ...current, [key]: result.worktrees }))
      setTruncatedByRepo((current) => ({ ...current, [key]: result.truncated }))
    } catch (cause) {
      setActionError(
        `Could not refresh ${selection.repo.name || selection.repo.path}. ${describeLoadError(cause)}`,
      )
    }
  }

  async function refreshWorktree(selection: WorktreeSelection): Promise<void> {
    setActionError(null)
    try {
      const result = await listSessions(selection.host.id, selection.worktree.id)
      const key = worktreeKey(selection.host.id, selection.repo.id, selection.worktree.id)
      setSessionsByWorktree((current) => ({ ...current, [key]: result.sessions }))
      setTruncatedByWorktree((current) => ({ ...current, [key]: result.truncated }))
    } catch (cause) {
      setActionError(
        `Could not refresh ${worktreePrimaryLabel(selection.worktree)}. ${describeLoadError(cause)}`,
      )
    }
  }

  async function copyText(text: string, notice: string): Promise<void> {
    setActionError(null)
    try {
      await navigator.clipboard.writeText(text)
      setActionNotice(notice)
    } catch {
      setActionError(tr('Could not copy to the clipboard.'))
    }
  }

  async function openAttention(item: AttentionItem): Promise<void> {
    if (openingAttention !== null) return
    setOpeningAttention(item.session.id)
    setActionError(null)
    try {
      const host = item.host
      let worktree = findCachedWorktree(worktreesByRepo, item.session.worktreeId)
      if (worktree === null) {
        worktree = (await getWorktree(host.id, item.session.worktreeId)).worktree
      }
      const target = worktree
      let repos = reposByHost[host.id]
      let repo = repos?.find((entry) => entry.id === target.repoId) ?? null
      if (repo === null) {
        const result = await listRepos(host.id)
        repos = result.repositories
        setReposByHost((current) => ({ ...current, [host.id]: result.repositories }))
        repo = repos.find((entry) => entry.id === target.repoId) ?? null
      }
      if (repo === null) throw new Error(tr('The repository no longer exists.'))
      const repoKeyValue = repoKey(host.id, repo.id)
      let worktrees = worktreesByRepo[repoKeyValue]
      if (worktrees === undefined) {
        const result = await listWorktrees(host.id, repo.id)
        worktrees = result.worktrees
        setWorktreesByRepo((current) => ({ ...current, [repoKeyValue]: result.worktrees }))
        setTruncatedByRepo((current) => ({ ...current, [repoKeyValue]: result.truncated }))
      }
      const listed = worktrees.find((entry) => entry.id === target.id)
      if (listed === undefined) {
        setWorktreesByRepo((current) => upsertWorktreeSnapshot(current, host.id, target))
      }
      const sessionWorktree = listed ?? target
      const sessionsKey = worktreeKey(host.id, repo.id, sessionWorktree.id)
      let sessions = sessionsByWorktree[sessionsKey]
      if (sessions === undefined) {
        const result = await listSessions(host.id, sessionWorktree.id)
        sessions = result.sessions
        setSessionsByWorktree((current) => ({ ...current, [sessionsKey]: result.sessions }))
        setTruncatedByWorktree((current) => ({ ...current, [sessionsKey]: result.truncated }))
      }
      const session = sessions.find((entry) => entry.id === item.session.id) ?? item.session
      setSessionsByWorktree((current) => upsertSessionSnapshot(current, session))
      void markSessionRead(host.id, session.id).catch(() => undefined)
      if (item.dismissible) {
        void acknowledgeSession(host.id, session.id)
          .then((result) => {
            setSessionsByWorktree((current) => replaceSessionInMap(current, result.session))
            setFleetSessions((current) => upsertFleetSession(current, host.id, result.session))
          })
          .catch(() => undefined)
      }
      onSelect({ kind: 'session', host, repo, worktree: sessionWorktree, session })
    } catch (cause) {
      setActionError(
        `Could not open “${sessionPrimaryLabel(item.session)}”. ${describeLoadError(cause)}`,
      )
    } finally {
      setOpeningAttention(null)
    }
  }

  async function dismissAttention(item: AttentionItem): Promise<void> {
    setActionError(null)
    try {
      const result = await acknowledgeSession(item.host.id, item.session.id)
      setSessionsByWorktree((current) => replaceSessionInMap(current, result.session))
      setFleetSessions((current) => upsertFleetSession(current, item.host.id, result.session))
    } catch (cause) {
      setActionError(
        `Could not dismiss “${sessionPrimaryLabel(item.session)}”. ${describeLoadError(cause)}`,
      )
    }
  }

  function handleMenuAction(action: NodeMenuAction): void {
    setMenu(null)
    switch (action.kind) {
      case 'open-session':
        onSelect(action.selection)
        void markSessionRead(action.selection.host.id, action.selection.session.id)
          .catch(() => undefined)
        return
      case 'open-worktree':
        onSelect(action.selection)
        return
      case 'open-files':
        onOpenFiles?.(action.selection)
        return
      case 'refresh-host':
        void refreshHost(action.selection)
        return
      case 'refresh-repo':
        void refreshRepo(action.selection)
        return
      case 'refresh-worktree':
        void refreshWorktree(action.selection)
        return
      case 'copy':
        void copyText(action.text, action.notice)
        return
      case 'open-folder':
        setDialog({ kind: 'open-folder', host: action.selection.host })
        return
      case 'clone-repository':
        setDialog({ kind: 'clone-repository', host: action.selection.host })
        return
      case 'retry-preparation':
        setDialog({
          kind: 'retry-preparation',
          host: action.selection.host,
          repo: action.selection.repo,
        })
        return
      case 'remove-repository':
        setDialog({
          kind: 'remove-repository',
          host: action.selection.host,
          repo: action.selection.repo,
        })
        return
      case 'rename-host':
        setDialog({ kind: 'rename-host', host: action.selection.host })
        return
      case 'revoke-host':
        setDialog({ kind: 'revoke-host', host: action.selection.host })
        return
      case 'new-worktree':
        setDialog({
          kind: 'new-worktree',
          host: action.selection.host,
          repo: action.selection.repo,
        })
        return
      case 'rename-repo':
        setDialog({
          kind: 'rename-repo',
          host: action.selection.host,
          repo: action.selection.repo,
        })
        return
      case 'new-session':
        setDialog({
          kind: 'new-session',
          host: action.selection.host,
          repo: action.selection.repo,
          worktree: action.selection.worktree,
        })
        return
      case 'remove-worktree':
        setDialog({
          kind: 'remove-worktree',
          host: action.selection.host,
          repo: action.selection.repo,
          worktree: action.selection.worktree,
        })
        return
      case 'rename-session':
        setDialog({
          kind: 'rename-session',
          host: action.selection.host,
          repo: action.selection.repo,
          worktree: action.selection.worktree,
          session: action.selection.session,
        })
        return
      case 'session':
        if (action.action === 'remove') {
          setActionError(null)
          setActionNotice(null)
          setRemoval(action.selection)
          return
        }
        void runSessionAction(action.action, action.selection)
        return
    }
  }

  function openNodeMenu(node: TreeNode, anchor: MenuAnchor): void {
    const selection = resolveSelection(String(node.key), data)
    if (selection === null) return
    setMenu({ key: String(node.key), anchor, selection })
  }

  function handleRepositoryUpserted(host: Host, repo: Repo): void {
    const key = repoKey(host.id, repo.id)
    setReposByHost((current) => {
      const existing = current[host.id]
      return existing === undefined
        ? current
        : { ...current, [host.id]: addRepoToList(existing, repo) }
    })
    setWorktreesByRepo((current) => (
      current[key] === undefined ? current : { ...current, [key]: [] }
    ))
    setTruncatedByRepo((current) => ({ ...current, [key]: false }))
    if (reposByHost[host.id] === undefined) {
      void listRepos(host.id)
        .then((result) => setReposByHost((current) => ({ ...current, [host.id]: result.repositories })))
        .catch(() => undefined)
    }
    setActionNotice(
      repo.preparation?.state === 'preparing'
        ? tr('Repository added. Preparing the first commit…')
        : tr('Repository added.'),
    )
  }

  function handleWorktreeCreated(host: Host, repo: Repo, worktree: Worktree): void {
    const key = repoKey(host.id, repo.id)
    const sessionsKey = worktreeKey(host.id, repo.id, worktree.id)
    setWorktreesByRepo((current) => {
      const existing = current[key]
      return existing === undefined
        ? current
        : { ...current, [key]: addWorktreeToList(existing, worktree) }
    })
    setSessionsByWorktree((current) => (
      current[sessionsKey] === undefined
        ? current
        : { ...current, [sessionsKey]: [] }
    ))
    setTruncatedByWorktree((current) => ({ ...current, [sessionsKey]: false }))
    if (worktreesByRepo[key] === undefined) {
      void listWorktrees(host.id, repo.id)
        .then((result) => setWorktreesByRepo((current) => ({ ...current, [key]: result.worktrees })))
        .catch(() => undefined)
    }
    setActionNotice(tr('Worktree created.'))
  }

  function handleSessionCreated(
    selection: SessionSelection,
    warnings: string[] | null,
  ): void {
    const key = worktreeKey(
      selection.host.id,
      selection.repo.id,
      selection.worktree.id,
    )
    setSessionsByWorktree((current) => addSessionToMap(current, key, selection.session))
    if (warnings !== null && warnings.length > 0) {
      setActionNotice(warnings.join(' · '))
    }
    if (sessionsByWorktree[key] === undefined) {
      void listSessions(selection.host.id, selection.worktree.id)
        .then((result) => setSessionsByWorktree((current) => ({ ...current, [key]: result.sessions })))
        .catch(() => undefined)
    }
    onSelect(selection)
  }

  function handleRepositoryRemoved(host: Host, repo: Repo): void {
    const repoKeyValue = repoKey(host.id, repo.id)
    setReposByHost((current) => {
      const existing = current[host.id]
      return existing === undefined
        ? current
        : { ...current, [host.id]: existing.filter((entry) => entry.id !== repo.id) }
    })
    setWorktreesByRepo((current) => {
      const next = { ...current }
      delete next[repoKeyValue]
      return next
    })
    setTruncatedByRepo((current) => {
      const next = { ...current }
      delete next[repoKeyValue]
      return next
    })
    const belongsToRepo = (key: string): boolean => {
      const parsed = parseWorkbenchKey(key)
      return parsed !== null && 'repoId' in parsed
        && parsed.hostId === host.id && parsed.repoId === repo.id
    }
    setSessionsByWorktree((current) => Object.fromEntries(
      Object.entries(current).filter(([key]) => !belongsToRepo(key)),
    ))
    setTruncatedByWorktree((current) => Object.fromEntries(
      Object.entries(current).filter(([key]) => !belongsToRepo(key)),
    ))
    setActionNotice(tr('Repository removed. Files on disk were kept.'))
    onRepositoryRemoved?.(host, repo)
  }

  function handleHostRenamed(host: Host): void {
    setHosts((current) => renameHostInList(current, host))
  }

  function handleRepoRenamed(host: Host, repo: Repo): void {
    setReposByHost((current) => {
      const existing = current[host.id]
      return existing === undefined
        ? current
        : { ...current, [host.id]: renameRepoInList(existing, repo) }
    })
  }

  function handleSessionRenamed(selection: SessionSelection): void {
    setSessionsByWorktree((current) => replaceSessionInMap(current, selection.session))
    onSessionAction?.('rename', selection)
  }

  function handleWorktreeRemoved(
    host: Host,
    repo: Repo,
    worktree: Worktree,
    branchDeleteError?: string,
  ): void {
    const repoKeyValue = repoKey(host.id, repo.id)
    const sessionsKey = worktreeKey(host.id, repo.id, worktree.id)
    setWorktreesByRepo((current) => {
      const existing = current[repoKeyValue]
      return existing === undefined
        ? current
        : { ...current, [repoKeyValue]: removeWorktreeFromList(existing, worktree.id) }
    })
    setSessionsByWorktree((current) => {
      const next = { ...current }
      delete next[sessionsKey]
      return next
    })
    setTruncatedByWorktree((current) => {
      const next = { ...current }
      delete next[sessionsKey]
      return next
    })
    setActionNotice(
      branchDeleteError !== undefined && branchDeleteError.length > 0
        ? tr('Worktree removed, but the branch could not be deleted: {error}', { error: branchDeleteError })
        : tr('Worktree removed.'),
    )
    onWorktreeRemoved?.(host, repo, worktree)
  }

  function handleHostRevoked(host: Host): void {
    setHosts((current) => current.filter((entry) => entry.id !== host.id))
    setReposByHost((current) => {
      const next = { ...current }
      delete next[host.id]
      return next
    })
    const pruneHost = <T,>(current: Record<string, T>): Record<string, T> => (
      Object.fromEntries(
        Object.entries(current).filter(([key]) => {
          const parsed = parseWorkbenchKey(key)
          return parsed === null || !('hostId' in parsed) || parsed.hostId !== host.id
        }),
      )
    )
    setWorktreesByRepo(pruneHost)
    setSessionsByWorktree(pruneHost)
    setTruncatedByRepo(pruneHost)
    setTruncatedByWorktree(pruneHost)
    setActionNotice(`${host.name} revoked.`)
    onHostRevoked?.(host)
  }

  const knownSessionCount = menu?.selection.kind === 'worktree'
    ? sessionsByWorktree[
        worktreeKey(
          menu.selection.host.id,
          menu.selection.repo.id,
          menu.selection.worktree.id,
        )
      ]?.length
    : undefined

  const fullTreeData = buildWorkbenchTreeData(buildHostRows(data))
  const treeData = applySidebarPrefs(
    hosts.length === 1 && fullTreeData.length === 1
      ? fullTreeData[0]?.children ?? []
      : fullTreeData,
    'root',
    sidebarPrefs,
    isFixedSidebarKey,
  )

  function projectMenuItems(): MenuItem[] {
    const online = hosts.filter((host) => host.online)
    if (online.length === 0) return []
    if (online.length === 1) {
      const host = online[0]
      if (host === undefined) return []
      return [
        {
          key: 'open-folder',
          label: t('Open folder…'),
          onSelect: () => setDialog({ kind: 'open-folder', host }),
        },
        {
          key: 'clone-repository',
          label: t('Clone repository…'),
          onSelect: () => setDialog({ kind: 'clone-repository', host }),
        },
      ]
    }
    return online.flatMap((host) => [
      {
        key: `open-folder:${host.id}`,
        label: t('Open folder on {host}…', { host: host.name }),
        onSelect: () => setDialog({ kind: 'open-folder', host }),
      },
      {
        key: `clone-repository:${host.id}`,
        label: t('Clone repository on {host}…', { host: host.name }),
        onSelect: () => setDialog({ kind: 'clone-repository', host }),
      },
    ])
  }

  function toggleSidebarPin(key: string): void {
    setSidebarPrefs((current) => ({
      ...current,
      pins: current.pins.includes(key)
        ? current.pins.filter((entry) => entry !== key)
        : [...current.pins, key],
    }))
  }

  function moveSidebarNode(key: string, delta: number): void {
    if (isFixedSidebarKey(key)) return
    const group = findSiblingGroup(treeData, key)
    if (group === null) return
    const keys = group.siblings.map((node) => String(node.key))
    const order = (sidebarPrefs.orders[group.parentKey] ?? []).filter((entry) => keys.includes(entry))
    for (const sibling of keys) {
      if (!order.includes(sibling)) order.push(sibling)
    }
    const index = order.indexOf(key)
    const target = index + delta
    if (index < 0 || target < 0 || target >= order.length) return
    const current = order[index]
    const swap = order[target]
    if (current === undefined || swap === undefined) return
    order[index] = swap
    order[target] = current
    setSidebarPrefs((current) => ({
      ...current,
      orders: { ...current.orders, [group.parentKey]: order },
    }))
  }

  const reorderMeta = (() => {
    const parentOf = new Map<string, string>()
    const draggable = new Set<string>()
    const walk = (nodes: TreeNode[], parentKey: string): void => {
      for (const node of nodes) {
        const key = String(node.key)
        parentOf.set(key, parentKey)
        if (node.menu === true && !isFixedSidebarKey(key)) draggable.add(key)
        if (node.children !== undefined) walk(node.children, key)
      }
    }
    walk(treeData, 'root')
    return { parentOf, draggable }
  })()

  function canReorderKey(key: string): boolean {
    return reorderMeta.draggable.has(key)
  }

  function reorderKeys(sourceKey: string, targetKey: string, after: boolean): void {
    if (isFixedSidebarKey(sourceKey) || isFixedSidebarKey(targetKey)) return
    const group = findSiblingGroup(treeData, targetKey)
    if (group === null) return
    const keys = group.siblings.map((node) => String(node.key))
    if (!keys.includes(sourceKey)) return
    const next = moveId(keys, sourceKey, targetKey, after)
    setSidebarPrefs((current) => ({
      ...current,
      orders: { ...current.orders, [group.parentKey]: next },
    }))
  }

  const treeReorder: TreeReorder = {
    canDrag: (node) => canReorderKey(String(node.key)),
    canDrop: (source, target) => {
      const sourceKey = String(source.key)
      const targetKey = String(target.key)
      return reorderMeta.draggable.has(sourceKey)
        && reorderMeta.draggable.has(targetKey)
        && reorderMeta.parentOf.get(sourceKey) === reorderMeta.parentOf.get(targetKey)
    },
    onDrop: (source, target, after) => {
      reorderKeys(String(source.key), String(target.key), after)
    },
  }

  const baseMenuItems: MenuItem[] = menu === null
    ? []
    : menuItemsForSelection(menu.selection, {
        isAdmin,
        pending: pendingAction !== null || removing,
        ...(knownSessionCount !== undefined ? { knownSessionCount } : {}),
        onAction: handleMenuAction,
      })
  const menuSibling = menu === null ? null : findSiblingGroup(treeData, menu.key)
  const menuFixed = menu !== null && isFixedSidebarKey(menu.key)
  const menuItems: MenuItem[] = menu === null
    ? []
    : [
        ...baseMenuItems,
        {
          key: 'sidebar-pin',
          label: sidebarPrefs.pins.includes(menu.key)
            ? t('Unpin from sidebar')
            : t('Pin to sidebar'),
          separatorBefore: true,
          onSelect: () => toggleSidebarPin(menu.key),
        },
        {
          key: 'sidebar-move-up',
          label: t('Move up'),
          disabled: menuFixed || menuSibling === null || menuSibling.index === 0,
          onSelect: () => moveSidebarNode(menu.key, -1),
        },
        {
          key: 'sidebar-move-down',
          label: t('Move down'),
          disabled: menuFixed || menuSibling === null || menuSibling.index === menuSibling.siblings.length - 1,
          onSelect: () => moveSidebarNode(menu.key, 1),
        },
      ]

  useEffect(() => {
    if (!selectedKey || initialLoading) return
    if (!resolveSelection(selectedKey, data)) {
      onSelect(null)
    }
  }, [hosts, initialLoading, onSelect, reposByHost, selectedKey, sessionsByWorktree, truncatedByRepo, truncatedByWorktree, worktreesByRepo])

  useEffect(() => {
    if (initialLoading) return
    const snapshot = dataRef.current
    onSelectionChangeRef.current?.(
      selectedKey === null || snapshot === null
        ? null
        : resolveSelection(selectedKey, snapshot),
    )
  }, [hosts, initialLoading, reposByHost, selectedKey, sessionsByWorktree, truncatedByRepo, truncatedByWorktree, worktreesByRepo])

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_PREFS_KEY, JSON.stringify(sidebarPrefs))
    } catch {
      // Per-window preference only.
    }
  }, [sidebarPrefs])
  const visibleAttention = showAllAttention
    ? attentionItems
    : attentionItems.slice(0, ATTENTION_LIMIT)
  const attentionHostCount = new Set(attentionItems.map((item) => item.host.id)).size

  function retryLoad() {
    if (!loadError) return
    void loadNodeKey(loadError.key).catch(() => {})
  }

  return (
    <section className="flex min-h-0 flex-col">
      {attentionItems.length > 0 ? (
        <section className="mb-1" aria-label={t('Needs attention')}>
          <div className="flex h-8 items-center justify-between pl-2 pr-1">
            <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
              {t('Attention')}
            </span>
            <span
              aria-live="polite"
              aria-atomic="true"
              className="inline-flex min-w-4 items-center justify-center rounded-full border border-line/80 bg-panel-raised px-1.5 py-0.5 text-[9.5px] font-medium tabular-nums text-ink"
            >
              {attentionItems.length}
            </span>
          </div>
          <ul>
            {visibleAttention.map((item) => {
              const opening = openingAttention === item.session.id
              return (
                <li
                  key={item.key}
                  className="attention-row flex min-h-11 items-start rounded-[3px] transition-colors duration-150 ease-out hover:bg-panel-raised/70 sm:min-h-9"
                >
                  <button
                    type="button"
                    disabled={openingAttention !== null && !opening}
                    aria-busy={opening || undefined}
                    title={`${sessionPrimaryLabel(item.session)} — ${item.label} · ${item.host.name}`}
                    onClick={() => void openAttention(item)}
                    className="flex min-w-0 flex-1 items-start gap-2 rounded-[3px] px-2 py-1.5 text-left transition-[background-color,transform] duration-150 ease-out focus-visible:bg-panel-raised focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-[0.995] active:bg-panel-raised active:duration-75 disabled:cursor-default disabled:opacity-60 motion-reduce:transition-none motion-reduce:active:scale-100 sm:min-h-9"
                  >
                    <span
                      aria-hidden="true"
                      className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full ${attentionDotClass(item.tone)} ${opening ? 'animate-pulse motion-reduce:animate-none' : ''}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">
                          {sessionPrimaryLabel(item.session)}
                        </span>
                        <span className="shrink-0 text-[10px] tabular-nums text-muted">
                          {opening ? '' : relativeAge(item.at, attentionNow)}
                        </span>
                      </span>
                      <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[10.5px] leading-snug">
                        <span className={`shrink-0 font-medium ${attentionTextClass(item.tone)}`}>
                          {opening ? t('Opening…') : item.label}
                        </span>
                        {attentionHostCount > 1 ? (
                          <span className="truncate text-muted">· {item.host.name}</span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                  {item.dismissible ? (
                    <button
                      type="button"
                      aria-label={t('Dismiss')}
                      title={t('Dismiss')}
                      onClick={() => void dismissAttention(item)}
                      className="mr-1 mt-1 grid h-7 w-6 shrink-0 place-items-center rounded-[3px] text-[13px] leading-none text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  ) : null}
                </li>
              )
            })}
          </ul>
          {attentionItems.length > ATTENTION_LIMIT ? (
            <button
              type="button"
              className="mt-0.5 rounded-[3px] px-2 py-1 text-[10px] font-medium text-muted transition-colors duration-150 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:text-ink"
              onClick={() => setShowAllAttention((current) => !current)}
            >
              {showAllAttention
                ? t('Show less')
                : t('Show {count} more', { count: attentionItems.length - ATTENTION_LIMIT })}
            </button>
          ) : null}
          <div className="mx-2 mt-2 border-t border-line" />
        </section>
      ) : null}
      <div className="workbench-sticky sticky top-0 z-10 flex h-8 shrink-0 items-center justify-between px-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">{t('Projects')}</span>
        <button
          ref={addProjectButtonRef}
          type="button"
          aria-label={t('Add project')}
          title={t('Add project')}
          onClick={openAddProject}
          className="grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <PlusIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      {hostError ? (
        <Alert
          type="error"
          showIcon
          message={hostError}
          action={(
            <Button size="small" type="text" onClick={() => void loadHosts(hosts.length === 0, true)}>
              {t('Retry')}
            </Button>
          )}
        />
      ) : null}
      {loadError ? (
        <Alert
          type="error"
          showIcon
          message={loadError.message}
          action={<Button size="small" type="text" onClick={retryLoad}>{t('Retry')}</Button>}
        />
      ) : null}
      {actionError ? (
        <Alert
          key={actionError}
          type="error"
          showIcon
          closable
          message={actionError}
          onClose={() => setActionError(null)}
        />
      ) : null}
      {actionNotice ? (
        <Alert
          key={actionNotice}
          type="info"
          showIcon
          closable
          message={actionNotice}
          onClose={() => setActionNotice(null)}
        />
      ) : null}
      {removal ? (
        <Alert
          type="warning"
          showIcon
          message={t('Remove “{title}”?', { title: sessionPrimaryLabel(removal.session) })}
          description={t('The session is deleted. Its worktree and files are kept.')}
          action={(
            <div className="flex items-center gap-1">
              <Button
                size="small"
                type="text"
                disabled={removing}
                onClick={() => setRemoval(null)}
              >
                {t('Cancel')}
              </Button>
              <Button
                size="small"
                danger
                loading={removing}
                onClick={() => void confirmRemove()}
              >
                {t('Remove…')}
              </Button>
            </div>
          )}
        />
      ) : null}
      {initialLoading ? (
        <div className="space-y-1 px-1 py-1" aria-label={t('Loading hosts')}>
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-11 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none sm:h-9" />
          ))}
        </div>
      ) : hosts.length === 0 ? (
        <div className="mx-1 mt-2 rounded-md border border-dashed border-line px-3 py-4 text-center">
          <span className="mx-auto flex h-7 w-7 items-center justify-center rounded-md bg-panel-raised text-muted">
            <ServerIcon />
          </span>
          <p className="mt-2 text-[10px] font-medium text-ink">{t('No hosts enrolled')}</p>
          <p className="mt-1 text-[9px] leading-relaxed text-muted">{t('Enroll an icodelet host to start.')}</p>
        </div>
      ) : (
        <Tree
          treeData={treeData}
          expandedKeys={expandedKeys}
          onExpand={(keys) => setExpandedKeys(keys.map(String))}
          selectedKeys={selectedKey ? [selectedKey] : []}
          onSelect={(_keys, info) => {
            const selection = resolveSelection(String(info.node.key), data)
            // Clicking a branch row toggles it; keep the branch selected instead
            // of clearing the workspace when it was already active.
            const next = info.selected || info.node.isLeaf !== true ? selection : null
            onSelect(next)
            if (next !== null && next.kind === 'session') {
              void markSessionRead(next.host.id, next.session.id).catch(() => undefined)
            }
          }}
          loadData={loadData}
          onNodeMenu={openNodeMenu}
          activeMenuKey={menu?.key ?? null}
          reorder={treeReorder}
          toggleOnRowClick
          blockNode
          showIcon
          ariaLabel={t('Projects')}
          className="desktop-tree"
        />
      )}
      <Menu
        open={projectsMenu !== null}
        anchor={projectsMenu}
        items={projectMenuItems()}
        onClose={() => setProjectsMenu(null)}
        ariaLabel={t('Add project')}
      />
      <Menu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        items={menuItems}
        onClose={() => setMenu(null)}
        ariaLabel={menu ? t('Actions for {label}', { label: nodeMenuLabel(menu.selection) }) : t('Actions')}
      />
      <WorkbenchDialogs
        dialog={dialog}
        isAdmin={isAdmin}
        callbacks={{
          onClose: () => setDialog(null),
          onOpenFolder: (host, path) => setDialog({
            kind: 'open-folder', host, ...(path !== undefined ? { initialPath: path } : {}),
          }),
          onRepositoryUpserted: handleRepositoryUpserted,
          onRepositoryRemoved: handleRepositoryRemoved,
          onWorktreeCreated: handleWorktreeCreated,
          onSessionCreated: handleSessionCreated,
          onHostRenamed: handleHostRenamed,
          onRepoRenamed: handleRepoRenamed,
          onSessionRenamed: handleSessionRenamed,
          onWorktreeRemoved: handleWorktreeRemoved,
          onHostRevoked: handleHostRevoked,
        }}
      />
    </section>
  )
}

function nodeMenuLabel(selection: WorkbenchSelection): string {
  if (selection.kind === 'host') return selection.host.name
  if (selection.kind === 'repo') return repoPrimaryLabel(selection.repo)
  if (selection.kind === 'worktree') return worktreePrimaryLabel(selection.worktree)
  return sessionPrimaryLabel(selection.session)
}
