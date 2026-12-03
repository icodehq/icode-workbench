import { useCallback, useEffect, useState } from 'react'
import { listHosts } from '../../api/hosts'
import type { Host } from '../../types/host'
import { Alert, Badge, Button, Tree, type TreeNode } from '../ui'
import { RefreshIcon, ServerIcon } from './icons'

interface HostTreeProps {
  selectedHostId: string | null
  onSelectHost: (host: Host | null) => void
}

export function HostTree({ selectedHostId, onSelectHost }: HostTreeProps) {
  const [hosts, setHosts] = useState<Host[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await listHosts()
      setHosts(result.hosts)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load hosts.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!selectedHostId) return
    const host = hosts.find((entry) => entry.id === selectedHostId)
    if (host) {
      onSelectHost(host)
    } else if (!loading) {
      onSelectHost(null)
    }
  }, [hosts, loading, onSelectHost, selectedHostId])

  const treeData: TreeNode[] = hosts.map((host) => ({
    key: host.id,
    isLeaf: true,
    icon: <ServerIcon />,
    title: (
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate">{host.name}</span>
        <Badge status={host.online ? 'success' : 'default'} text={host.online ? 'Online' : 'Offline'} />
      </span>
    ),
  }))

  return (
    <section className="flex min-h-0 flex-col">
      <div className="flex h-8 shrink-0 items-center justify-between pl-2 pr-1">
        <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-muted">Hosts</span>
        <span className="flex items-center gap-1 text-[9px] text-muted">
          {hosts.length}
          <Button type="text" size="small" icon={<RefreshIcon />} aria-label="Refresh hosts" onClick={() => void load()} />
        </span>
      </div>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      {loading ? (
        <div className="space-y-1 px-1 py-1" aria-label="Loading hosts">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-8 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" />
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
          selectedKeys={selectedHostId ? [selectedHostId] : []}
          onSelect={(_keys, info) => {
            const host = hosts.find((entry) => entry.id === info.node.key) ?? null
            onSelectHost(info.selected ? host : null)
          }}
          blockNode
          showIcon
          ariaLabel="Hosts"
        />
      )}
    </section>
  )
}
