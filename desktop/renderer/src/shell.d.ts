import type { VoiceBridge } from '@shared/voice/types'

export {}

export type WslBridgeState = 'starting' | 'running' | 'retrying' | 'error' | 'stopped'

export interface WslDistro {
  name: string
  state: string
  version: number
  default: boolean
}

export interface WslHostStatus {
  distro: string
  name: string
  hostId: string | null
  online: boolean
  bridge: WslBridgeState
  error: string | null
  autoAdded: boolean
}

export interface WslSnapshot {
  supported: boolean
  guestAvailable: boolean
  error: string | null
  distros: WslDistro[]
  hosts: WslHostStatus[]
}

export type UpdateStatus =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'not-available'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface RuntimeStatus {
  version?: string
  managerPid?: number
  apiHealthy?: boolean
  hostOnline?: boolean
  runningSessions?: number
  loginStart?: boolean
  desiredStopped?: boolean
  current?: {
    apiVersion?: string
    hostVersion?: string
    daemonVersion?: string
    supervisorVersion?: string
  } | null
  endpoint?: { apiUrl?: string } | null
  update?: {
    targetVersion?: string
    mandatory?: boolean
    deadline?: string
    restricted?: boolean
    blockNewSessions?: boolean
    blockNewTurns?: boolean
    reason?: string
  } | null
}

export interface UpdateState {
  status: UpdateStatus
  autoCheck: boolean
  supported: boolean
  currentVersion: string
  version?: string
  percent?: number
  message?: string
  checkedAt?: number | null
}

declare global {
  interface Window {
    icodeShell?: {
      platform: string
      versions: {
        electron: string
        chrome: string
        node: string
      }
      appVersion: () => Promise<string>
      voice?: VoiceBridge
      openExternalUrl: (url: string) => Promise<{ ok: boolean; reason?: string }>
      updates: {
        state: () => Promise<UpdateState | null>
        check: () => Promise<UpdateState | null>
        download: () => Promise<UpdateState | null>
        install: () => Promise<boolean>
        setAutoCheck: (enabled: boolean) => Promise<UpdateState | null>
        onState: (callback: (state: UpdateState) => void) => () => void
      }
      runtime: {
        info: () => Promise<{
          embedded: boolean
          apiOrigin: string | null
          wsOrigin: string | null
          localHostId?: string | null
          runtimeRoot?: string | null
        } | null>
        status: () => Promise<RuntimeStatus | null>
        loginStart: (enabled: boolean) => Promise<{ loginStart: boolean; error?: string } | null>
        handoverHost: () => Promise<RuntimeStatus | null>
        stopAll: () => Promise<boolean>
        stopAndQuit: () => Promise<boolean>
      }
      wsl: {
        snapshot: () => Promise<WslSnapshot | null>
        refresh: () => Promise<WslSnapshot | null>
        add: (distro: string) => Promise<WslSnapshot | null>
        remove: (distro: string) => Promise<WslSnapshot | null>
        retry: (distro: string) => Promise<WslSnapshot | null>
        removeByHostId: (hostId: string) => Promise<boolean>
        onChanged: (callback: (snapshot: WslSnapshot) => void) => () => void
      }
      dialog: {
        pickDirectory: (options?: {
          defaultPath?: string
          title?: string
          buttonLabel?: string
        }) => Promise<string | null>
      }
      clipboard: {
        readText: () => Promise<string>
        writeText: (text: string) => Promise<boolean>
        readCopiedFiles: () => Promise<Array<{
          name: string
          mime: string
          size: number
          dataBase64?: string
          error?: 'too-large' | 'unreadable'
        }>>
        readFileListSignature: () => Promise<string | null>
        readFileImportSnapshot: () => Promise<
          | {
              ok: true
              snapshot: {
                sessionId: string
                operation: 'copy' | 'cut'
                signature: string
                entries: Array<{
                  id: string
                  parentId: string | null
                  name: string
                  kind: 'file' | 'directory'
                  size: number
                }>
                problems: string[]
              } | null
            }
          | { ok: false; error: string }
        >
        readFileImportChunk: (request: {
          sessionId: string
          entryId: string
          offset: number
          length: number
        }) => Promise<Uint8Array>
        releaseFileImport: (sessionId: string) => Promise<boolean>
        writeFiles: (request: {
          paths: string[]
        }) => Promise<{ ok: boolean; reason?: string; signature?: string }>
      }
      files: {
        openExternal: (request: {
          hostId: string
          worktreeId: string
          path: string
          fileName?: string
        }) => Promise<{ ok: boolean; reason?: string }>
        saveCopy: (request: {
          hostId: string
          worktreeId: string
          path: string
          fileName?: string
        }) => Promise<{ ok: boolean; reason?: string }>
        openPath: (absolutePath: string) => Promise<{ ok: boolean; reason?: string }>
        revealInOs: (absolutePath: string) => Promise<{ ok: boolean; reason?: string }>
      }
      preview: {
        enabled: boolean
        partition: string
        bind: (originKey: string, grantUrl: string) => Promise<{
          url?: string
          bindingId?: string
          error?: string
        } | null>
        unbind: (originKey: string, bindingId: string) => void
      }
      window: {
        minimize: () => void
        toggleMaximize: () => void
        close: () => void
        isMaximized: () => Promise<boolean>
        onMaximizedChange: (callback: (value: boolean) => void) => () => void
      }
    }
  }
}
