export {}

export type UpdateStatus =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'not-available'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error'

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
        } | null>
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
