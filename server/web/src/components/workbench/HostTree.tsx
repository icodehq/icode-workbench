import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../api/client'
import { listHosts } from '../../api/hosts'
import { listRepos } from '../../api/repos'
import type { Host } from '../../types/host'
import type { Repo } from '../../types/repo'
import { Alert, Badge, Button, Tree, type TreeNode } from '../ui'
import {
  buildHostRows,
  emptyHostKey,
  parseWorkbenchKey,
  resolveSelection,
  type WorkbenchSelection,
} from './tree-model'
import { BranchIcon, RefreshIcon, ServerIcon } from './icons'

interface HostTreeProps {
  selectedKey: string | null
  onSelect: (selection: WorkbenchSelection | null) => void
}

function describeRepoError(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.code === 'host_offline') return 'Host is offline or unavailable.'
    if (cause.code === 'host_timeout') return 'Host request timed out.'
    return cause.message
  }
  return cause instanceof Error ? cause.message : 'Unable to load repositories.'
}

export function HostTree({ selectedKey, onSelect }: HostTreeProps) {
  const [hosts, setHosts] = useState<Host[]>([])
  const [reposByHost, setReposByHost] = useState<Record<string, Repo[]>>({})
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [hostError, setHostError] = useState<string | null>(null)
  const [repoError, setRepoError] = useState<{ hostId: string; message: string } | null>(null)
  const hostRequest = useRef(0)

  const loadHosts = useCallback(async (initial: boolean) => {
    const request = ++hostRequest.current
    if (initial) setInitialLoading(true)
    else setRefreshing(true)
    try {
      const result = await listHosts()
      if (request !== hostRequest.current) return
      setHosts(result.hosts)
      setReposByHost((current) => {
        const activeHosts = new Set(result.hosts.map((host) => host.id))
        return Object.fromEntries(
          Object.entries(current).filter(([hostId]) => activeHosts.has(hostId)),
        )
      })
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
      setRepoError((current) => (current?.hostId === host.id ? null : current))
    } catch (cause) {
      setRepoError({
        hostId: host.id,
        message: `Could not load repositories for ${host.name}. ${describeRepoError(cause)}`,
      })
      throw cause
    }
  }, [reposByHost])

  const loadData = useCallback(async (node: TreeNode) => {
    const parsed = parseWorkbenchKey(String(node.key))
    if (!parsed || parsed.kind !== 'host') return
    const host = hosts.find((entry) => entry.id === parsed.hostId)
    if (!host) return
    await loadRepos(host)
  }, [hosts, loadRepos])

  useEffect(() => {
    if (repoError && !hosts.some((host) => host.id === repoError.hostId)) {
      setRepoError(null)
    }
  }, [hosts, repoError])

  useEffect(() => {
    if (!selectedKey || initialLoading) return
    if (!resolveSelection(selectedKey, hosts, reposByHost)) {
      onSelect(null)
    }
  }, [hosts, initialLoading, onSelect, reposByHost, selectedKey])

  const rows = buildHostRows(hosts, reposByHost)
  const treeData: TreeNode[] = rows.map((row) => {
    const children = row.repos === null
      ? undefined
      : row.repos.length === 0
        ? [{
            key: emptyHostKey(row.host.id),
            title: <span className="text-[10.5px] text-muted">No repositories</span>,
            isLeaf: true,
            selectable: false,
          }]
        : row.repos.map((repoRow) => ({
            key: repoRow.key,
            isLeaf: true,
            icon: <BranchIcon />,
            title: (
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate">{repoRow.primary}</span>
                {repoRow.secondary ? (
                  <span className="min-w-0 truncate text-[11px] text-muted">{repoRow.secondary}</span>
                ) : null}
                {!repoRow.repo.available ? <Badge status="warning" text="Unavailable" /> : null}
              </span>
            ),
          }))
    return {
      key: row.key,
      isLeaf: false,
      icon: <ServerIcon />,
      title: (
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{row.host.name}</span>
          <Badge
            status={row.host.online ? 'success' : 'default'}
            text={row.host.online ? 'Online' : 'Offline'}
          />
        </span>
      ),
      children,
    }
  })

  function retryRepos() {
    if (!repoError) return
    const host = hosts.find((entry) => entry.id === repoError.hostId)
    if (!host) return
    void loadRepos(host).catch(() => {})
  }

  return (
    <section className="flex min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between pl-2 pr-1 sm:h-8">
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
      {repoError ? (
        <Alert
          type="error"
          showIcon
          message={repoError.message}
          action={<Button size="small" type="text" onClick={retryRepos}>Retry</Button>}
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
            const selection = resolveSelection(String(info.node.key), hosts, reposByHost)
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
