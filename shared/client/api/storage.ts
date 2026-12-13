import { request } from './client'
import type {
  StorageCleanupResult,
  StorageInfo,
  StorageMoveResult,
} from '../types/storage'

export function getStorageInfo(hostId: string): Promise<StorageInfo> {
  return request<StorageInfo>(`/v1/hosts/${encodeURIComponent(hostId)}/storage`)
}

export function moveStorage(hostId: string, dataDir: string): Promise<StorageMoveResult> {
  return request<StorageMoveResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/storage/move`,
    { method: 'POST', body: { dataDir } },
  )
}

export function cleanupStorage(hostId: string): Promise<StorageCleanupResult> {
  return request<StorageCleanupResult>(
    `/v1/hosts/${encodeURIComponent(hostId)}/storage/cleanup`,
    { method: 'POST' },
  )
}
