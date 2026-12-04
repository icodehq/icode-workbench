import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../api/client'
import { listHosts } from '../../api/hosts'
import { listRepos } from '../../api/repos'
import { listWorktrees } from '../../api/worktrees'
import {
  listSessions,
  removeSession,
  restartSession,
  resumeSession,
  stopSession,
} from '../../api/sessions'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Worktree } from '../../types/worktree'
import type { Session } from '../../types/session'
import {
  Alert,
  Button,
  Menu,
  Tree,
  type MenuAnchor,
  type MenuItem,
  type TreeNode,
} from '../ui'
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
import { buildWorkbenchTreeData } from './tree-view'
import {
  menuItemsForSelection,
  type NodeMenuAction,
} from './node-menu'
import {
  addRepoToList,
  addSessionToMap,
  addWorktreeToList,
  removeSessionFromMap,
  removeWorktreeFromList,
  renameHostInList,
  renameRepoInList,
  replaceSessionInMap,
} from './tree-mutations'
import { WorkbenchDialogs } from './actions/WorkbenchDialogs'
import type { WorkbenchDialog } from './actions/dialog-types'
import { RefreshIcon, ServerIcon } from './icons'

interface HostTreeProps {
  selectedKey: string | null
  isAdmin: boolean
  onSelect: (selection: WorkbenchSelection | null) => void
  onSessionAction?: (
    action: SessionActionKind | 'rename',
    selection: SessionSelection,
  ) => void
  onWorktreeRemoved?: (host: Host, repo: Repo, worktree: Worktree) => void
  onRepositoryRemoved?: (host: Host, repo: Repo) => void
  onHostRevoked?: (host: Host) => void
}

interface TreeMenuState {
  key: string
  anchor: MenuAnchor
  selection: WorkbenchSelection
}

function describeLoadError(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.code === 'host_offline') return 'Host is offline or unavailable.'
    if (cause.code === 'host_timeout') return 'Host request timed out.'
    if (cause.code === 'repo_not_found') return 'Repository no longer exists.'
    if (cause.code === 'host_busy') return 'Host is busy. Try again.'
    return cause.message
  }
  return cause instanceof Error ? cause.message : 'Unable to load data.'
}

function pruneByHost<T>(current: Record<string, T>, activeHosts: Set<string>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(current).filter(([key]) => {
      const parsed = parseWorkbenchKey(key)
      return parsed !== null && 'hostId' in parsed && activeHosts.has(parsed.hostId)
    }),
  )
}

export function HostTree({
  selectedKey,
  isAdmin,
  onSelect,
  onSessionAction,
  onWorktreeRemoved,
  onRepositoryRemoved,
  onHostRevoked,
}: HostTreeProps) {
  const [hosts, setHosts] = useState<Host[]>([])
  const [reposByHost, setReposByHost] = useState<Record<string, Repo[]>>({})
  const [worktreesByRepo, setWorktreesByRepo] = useState<Record<string, Worktree[]>>({})
  const [truncatedByRepo, setTruncatedByRepo] = useState<Record<string, boolean>>({})
  const [sessionsByWorktree, setSessionsByWorktree] = useState<Record<string, Session[]>>({})
  const [truncatedByWorktree, setTruncatedByWorktree] = useState<Record<string, boolean>>({})
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [hostError, setHostError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<{ key: string; message: string } | null>(null)
  const [menu, setMenu] = useState<TreeMenuState | null>(null)
  const [pendingAction, setPendingAction] = useState<SessionActionKind | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [removal, setRemoval] = useState<SessionSelection | null>(null)
  const [removing, setRemoving] = useState(false)
  const [dialog, setDialog] = useState<WorkbenchDialog | null>(null)
  const hostRequest = useRef(0)

  const loadHosts = useCallback(async (initial: boolean) => {
    const request = ++hostRequest.current
    if (initial) setInitialLoading(true)
    else setRefreshing(true)
    try {
      const result = await listHosts()
      if (request !== hostRequest.current) return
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
      setHostError(cause instanceof Error ? cause.message : 'Unable to load hosts.')
    } finally {
      if (request === hostRequest.current) {
        setInitialLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadHosts(true)
  }, [loadHosts])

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

  function describeSessionActionError(
    action: SessionActionKind,
    session: Session,
    cause: unknown,
  ): string {
    const verb = action === 'stop' ? 'Stop' : action === 'resume' ? 'Resume' : action === 'restart' ? 'Restart' : 'Remove'
    const title = sessionPrimaryLabel(session)
    if (cause instanceof ApiError) {
      switch (cause.code) {
        case 'session_live':
          return `${verb} “${title}” failed. This session is already running.`
        case 'session_starting':
          return `${verb} “${title}” failed. This session is starting. Try again shortly.`
        case 'session_not_live':
          return `${verb} “${title}” failed. This session is not running.`
        case 'session_not_found':
          return `${verb} “${title}” failed. This session no longer exists.`
        case 'forbidden':
          return `${verb} “${title}” failed. Only admins can resume or restart sessions without prompts.`
        case 'host_offline':
          return `${verb} “${title}” failed. The host is offline or unavailable.`
        case 'host_timeout':
          return `${verb} “${title}” failed. The host request timed out.`
        case 'host_busy':
          return `${verb} “${title}” failed. The host is busy. Try again.`
        default:
          return `${verb} “${title}” failed. ${cause.message}`
      }
    }
    return `${verb} “${title}” failed. ${cause instanceof Error ? cause.message : 'Unable to reach the host.'}`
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
      await loadHosts(false)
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
      setActionError('Could not copy to the clipboard.')
    }
  }

  function handleMenuAction(action: NodeMenuAction): void {
    setMenu(null)
    switch (action.kind) {
      case 'open-session':
      case 'open-worktree':
        onSelect(action.selection)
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
        ? 'Repository added. Preparing the first commit…'
        : 'Repository added.',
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
    setActionNotice('Worktree created.')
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
    setActionNotice('Repository removed. Files on disk were kept.')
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
        ? `Worktree removed, but the branch could not be deleted: ${branchDeleteError}`
        : 'Worktree removed.',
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

  const menuItems: MenuItem[] = menu === null
    ? []
    : menuItemsForSelection(menu.selection, {
        isAdmin,
        pending: pendingAction !== null || removing,
        ...(knownSessionCount !== undefined ? { knownSessionCount } : {}),
        onAction: handleMenuAction,
      })

  useEffect(() => {
    if (!selectedKey || initialLoading) return
    if (!resolveSelection(selectedKey, data)) {
      onSelect(null)
    }
  }, [hosts, initialLoading, onSelect, reposByHost, selectedKey, sessionsByWorktree, truncatedByRepo, truncatedByWorktree, worktreesByRepo])

  useEffect(() => {
    const preparing = hosts.filter((host) => (
      (reposByHost[host.id] ?? []).some((repo) => repo.preparation?.state === 'preparing')
    ))
    if (preparing.length === 0) return
    let cancelled = false
    const timer = window.setInterval(() => {
      for (const host of preparing) {
        void listRepos(host.id)
          .then((result) => {
            if (cancelled) return
            setReposByHost((current) => ({ ...current, [host.id]: result.repositories }))
          })
          .catch(() => undefined)
      }
    }, 3000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [hosts, reposByHost])

  const treeData = buildWorkbenchTreeData(buildHostRows(data))

  function retryLoad() {
    if (!loadError) return
    void loadNodeKey(loadError.key).catch(() => {})
  }

  return (
    <section className="flex min-h-0 flex-col">
      <div className="sticky top-0 z-10 flex h-10 shrink-0 items-center justify-between bg-panel pl-2 pr-1 sm:h-8">
        <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">Hosts</span>
        <span className="flex items-center gap-1 text-[10px] text-muted">
          {hosts.length}
          <Button
            type="text"
            size="small"
            icon={<RefreshIcon />}
            loading={initialLoading || refreshing}
            aria-label="Refresh hosts"
            onClick={() => void loadHosts(false)}
          />
        </span>
      </div>
      {hostError ? (
        <Alert
          type="error"
          showIcon
          message={hostError}
          action={(
            <Button size="small" type="text" onClick={() => void loadHosts(hosts.length === 0)}>
              Retry
            </Button>
          )}
        />
      ) : null}
      {loadError ? (
        <Alert
          type="error"
          showIcon
          message={loadError.message}
          action={<Button size="small" type="text" onClick={retryLoad}>Retry</Button>}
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
          message={`Remove “${sessionPrimaryLabel(removal.session)}”?`}
          description="The session is deleted. Its worktree and files are kept."
          action={(
            <div className="flex items-center gap-1">
              <Button
                size="small"
                type="text"
                disabled={removing}
                onClick={() => setRemoval(null)}
              >
                Cancel
              </Button>
              <Button
                size="small"
                danger
                loading={removing}
                onClick={() => void confirmRemove()}
              >
                Remove
              </Button>
            </div>
          )}
        />
      ) : null}
      {initialLoading ? (
        <div className="space-y-1 px-1 py-1" aria-label="Loading hosts">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-11 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none sm:h-9" />
          ))}
        </div>
      ) : hosts.length === 0 ? (
        <div className="mx-1 mt-2 rounded-md border border-dashed border-line px-3 py-4 text-center">
          <span className="mx-auto flex h-7 w-7 items-center justify-center rounded-md bg-panel-raised text-muted">
            <ServerIcon />
          </span>
          <p className="mt-2 text-[10px] font-medium text-ink">No hosts enrolled</p>
          <p className="mt-1 text-[9px] leading-relaxed text-muted">Enroll an icodelet host to start.</p>
        </div>
      ) : (
        <Tree
          treeData={treeData}
          selectedKeys={selectedKey ? [selectedKey] : []}
          onSelect={(_keys, info) => {
            const selection = resolveSelection(String(info.node.key), data)
            onSelect(info.selected ? selection : null)
          }}
          loadData={loadData}
          onNodeMenu={openNodeMenu}
          activeMenuKey={menu?.key ?? null}
          blockNode
          showIcon
          ariaLabel="Hosts"
        />
      )}
      <Menu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        items={menuItems}
        onClose={() => setMenu(null)}
        ariaLabel={menu ? `Actions for ${nodeMenuLabel(menu.selection)}` : 'Actions'}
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
