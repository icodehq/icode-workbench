import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  loadCatalog,
  patchPairedHost,
  removePairedHost,
  upsertPairedHost,
  type PairedHost,
} from '../storage/catalog'
import { deleteSecret, deviceTokenSecretName } from '../storage/secure'

interface HostCatalogContextValue {
  hosts: PairedHost[]
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  addHost: (host: PairedHost) => Promise<void>
  removeHost: (instanceId: string) => Promise<void>
  renameHost: (instanceId: string, name: string) => Promise<void>
  markConnected: (instanceId: string) => Promise<void>
}

const HostCatalogContext = createContext<HostCatalogContextValue | null>(null)

export function HostCatalogProvider({ children }: { children: ReactNode }) {
  const [hosts, setHosts] = useState<PairedHost[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const next = await loadCatalog()
      setHosts(next)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load paired hosts.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const addHost = useCallback(async (host: PairedHost) => {
    const next = await upsertPairedHost(host)
    setHosts(next)
  }, [])

  const removeHost = useCallback(async (instanceId: string) => {
    const next = await removePairedHost(instanceId)
    await deleteSecret(deviceTokenSecretName(instanceId))
    setHosts(next)
  }, [])

  const renameHost = useCallback(async (instanceId: string, name: string) => {
    const next = await patchPairedHost(instanceId, { name })
    setHosts(next)
  }, [])

  const markConnected = useCallback(async (instanceId: string) => {
    const next = await patchPairedHost(instanceId, { lastConnectedAt: new Date().toISOString() })
    setHosts(next)
  }, [])

  const value = useMemo(
    () => ({ hosts, loading, error, refresh, addHost, removeHost, renameHost, markConnected }),
    [hosts, loading, error, refresh, addHost, removeHost, renameHost, markConnected],
  )
  return <HostCatalogContext.Provider value={value}>{children}</HostCatalogContext.Provider>
}

export function useHostCatalog(): HostCatalogContextValue {
  const context = useContext(HostCatalogContext)
  if (context === null) throw new Error('useHostCatalog must be used inside HostCatalogProvider')
  return context
}
