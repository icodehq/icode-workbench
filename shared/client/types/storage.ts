export interface StorageUsage {
  totalBytes: number
  hostBytes: number
  worktreeBytes: number
}

export interface StorageVolume {
  path: string
  label?: string
  freeBytes: number
  totalBytes?: number
}

export interface StorageOld {
  dataDir: string
  worktreeRoot: string
  sizeBytes: number
}

export interface StorageInfo {
  dataDir: string
  worktreeRoot: string
  platform: string
  usage: StorageUsage
  freeBytes: number
  old?: StorageOld
  activeSessions: number
  canMove: boolean
  volumes?: StorageVolume[]
}

export interface StorageMoveResult {
  dataDir: string
  worktreeRoot: string
  restarting: boolean
}

export interface StorageCleanupResult {
  freedBytes: number
}
