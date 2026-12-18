import AsyncStorage from '@react-native-async-storage/async-storage'

const CATALOG_KEY = 'icode.mobile.hosts.v1'

export interface PairedEndpoint {
  name: string
  url: string
}

export interface PairedHost {
  instanceId: string
  name: string
  endpoints: PairedEndpoint[]
  fingerprint: string
  deviceId: string
  addedAt: string
  lastConnectedAt: string | null
}

function isEndpoint(value: unknown): value is PairedEndpoint {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.name === 'string' && typeof record.url === 'string'
}

function isPairedHost(value: unknown): value is PairedHost {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.instanceId === 'string'
    && record.instanceId !== ''
    && typeof record.name === 'string'
    && typeof record.fingerprint === 'string'
    && typeof record.deviceId === 'string'
    && Array.isArray(record.endpoints)
    && record.endpoints.length > 0
    && record.endpoints.every(isEndpoint)
    && typeof record.addedAt === 'string'
    && (record.lastConnectedAt === null || typeof record.lastConnectedAt === 'string')
}

export async function loadCatalog(): Promise<PairedHost[]> {
  try {
    const raw = await AsyncStorage.getItem(CATALOG_KEY)
    if (raw === null) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isPairedHost)
  } catch {
    return []
  }
}

async function persist(hosts: PairedHost[]): Promise<void> {
  await AsyncStorage.setItem(CATALOG_KEY, JSON.stringify(hosts))
}

export async function saveCatalog(hosts: PairedHost[]): Promise<void> {
  await persist(hosts)
}

export async function upsertPairedHost(host: PairedHost): Promise<PairedHost[]> {
  const current = await loadCatalog()
  const next = [host, ...current.filter((entry) => entry.instanceId !== host.instanceId)]
  await persist(next)
  return next
}

export async function removePairedHost(instanceId: string): Promise<PairedHost[]> {
  const current = await loadCatalog()
  const next = current.filter((entry) => entry.instanceId !== instanceId)
  await persist(next)
  return next
}

export async function patchPairedHost(
  instanceId: string,
  patch: Partial<Pick<PairedHost, 'name' | 'lastConnectedAt'>>,
): Promise<PairedHost[]> {
  const current = await loadCatalog()
  const next = current.map((entry) => (entry.instanceId === instanceId ? { ...entry, ...patch } : entry))
  await persist(next)
  return next
}
