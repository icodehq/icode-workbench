import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { PairedHost } from '../storage/catalog'
import { loadSecret, deviceTokenSecretName } from '../storage/secure'
import { HostClient, type MeResponse } from '../transport/host-client'
import { nativeTransport } from '../transport/native'
import { loadInstanceTree, type HostNode } from '../transport/tree'

const clientCache = new Map<string, { signature: string; client: HostClient }>()

/** One stable client per paired desktop so the active endpoint is shared. */
export function hostClientFor(host: PairedHost): HostClient {
  const signature = `${host.instanceId}|${host.fingerprint}|${host.endpoints.map((entry) => entry.url).join(',')}`
  const cached = clientCache.get(host.instanceId)
  if (cached !== undefined && cached.signature === signature) return cached.client
  const client = new HostClient(
    host,
    nativeTransport,
    () => loadSecret(deviceTokenSecretName(host.instanceId)),
  )
  clientCache.set(host.instanceId, { signature, client })
  return client
}

export function createHostClient(host: PairedHost): HostClient {
  return hostClientFor(host)
}

export interface HostConnection {
  client: HostClient
  me: MeResponse | undefined
  loading: boolean
  error: unknown
  online: boolean
  revoked: boolean
  refresh: () => void
}

export function useHostConnection(host: PairedHost): HostConnection {
  const client = useMemo(
    () => hostClientFor(host),
    // The instance identity and endpoints define the client; label changes do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [host.instanceId, host.fingerprint, JSON.stringify(host.endpoints)],
  )
  const query = useQuery({
    queryKey: ['instance', host.instanceId, 'me'],
    queryFn: () => client.connect(),
    retry: false,
    refetchInterval: 15000,
  })
  const error = query.error
  const revoked = error instanceof Error && 'code' in error && (error as { code?: string }).code === 'device_revoked'
  return {
    client,
    me: query.data,
    loading: query.isLoading,
    error,
    online: query.isSuccess,
    revoked,
    refresh: () => {
      void query.refetch()
    },
  }
}

export function useInstanceTree(host: PairedHost, client: HostClient, enabled: boolean) {
  return useQuery<HostNode[]>({
    queryKey: ['instance', host.instanceId, 'tree'],
    queryFn: () => loadInstanceTree(client),
    enabled,
    retry: false,
    refetchInterval: enabled ? 12000 : false,
  })
}

export function useInvalidateHosts(): () => void {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['instance'] })
  }
}
