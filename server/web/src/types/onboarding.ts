export interface BrowseEntry {
  name: string
  path: string
  hasGit: boolean
}

export interface BrowseResult {
  path: string
  parent: string
  home: string
  entries: BrowseEntry[]
  truncated: boolean
}

export type RepoInspectionKind = 'repository' | 'unborn' | 'gitless' | 'parent'

export interface RepoIdentityState {
  configured: boolean
  name: string
  email: string
}

export interface RepoPathCandidate {
  path: string
  displayName: string
}

export interface RepoInspection {
  kind: RepoInspectionKind
  path: string
  root: string
  currentBranch: string
  hasCommit: boolean
  detached: boolean
  repositories?: RepoPathCandidate[]
  identity: RepoIdentityState
  canInitialize: boolean
  blockedReason?: string
}

export interface SSHKeyInfo {
  path: string
  type: string
  fingerprint: string
  publicKey: string
}

export interface SSHStatus {
  sshAvailable: boolean
  keygenAvailable: boolean
  keyscanAvailable: boolean
  agentAvailable: boolean
  agentIdentities: number | null
  home: string
  keyPath: string
  knownHostsPath: string
  keyExists: boolean
  keys: SSHKeyInfo[]
  sshPath: string
  keygenPath: string
  keyscanPath: string
}

export interface SSHGenerateResult {
  status: 'created' | 'exists'
  keyPath: string
  publicKey: string
}

export interface SSHFingerprint {
  type: string
  fingerprint: string
}

export interface SSHTestResult {
  status: 'ok' | 'host_key_unknown' | 'auth_failed' | 'ssh_unavailable' | 'network'
  host?: string
  port?: number
  fingerprints?: SSHFingerprint[]
  reason?: string
  detail?: string
}

export interface SSHTrustResult {
  status: 'trusted' | 'already-trusted'
}
