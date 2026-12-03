import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../api/client'
import { listHosts } from '../../api/hosts'
import { listRepos } from '../../api/repos'
import { listWorktrees } from '../../api/worktrees'
import { listSessions } from '../../api/sessions'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import type { Worktree } from '../../types/worktree'
import type { Session } from '../../types/session'
import { Alert, Button, Tree, type TreeNode } from '../ui'
import {
  buildHostRows,
  hostKey,
  parseWorkbenchKey,
  repoKey,
  repoPrimaryLabel,
  resolveSelection,
  worktreeKey,
  worktreePrimaryLabel,
  type WorkbenchData,
  type WorkbenchSelection,
} from './tree-model'
import { buildWorkbenchTreeData } from './tree-view'
import { RefreshIcon, ServerIcon } from './icons'

interface HostTreeProps {
  selectedKey: string | null
  onSelect: (selection: WorkbenchSelection | null) => void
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

export function HostTree({ selectedKey, onSelect }: HostTreeProps) {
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

  useEffect(() => {
    if (!selectedKey || initialLoading) return
    if (!resolveSelection(selectedKey, data)) {
      onSelect(null)
    }
  }, [hosts, initialLoading, onSelect, reposByHost, selectedKey, sessionsByWorktree, truncatedByRepo, truncatedByWorktree, worktreesByRepo])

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
          blockNode
          showIcon
          ariaLabel="Hosts"
        />
      )}
    </section>
  )
}
