export {}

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
      runtime: {
        info: () => Promise<{
          embedded: boolean
          apiOrigin: string | null
          wsOrigin: string | null
        } | null>
      }
      dialog: {
        pickDirectory: (options?: { defaultPath?: string }) => Promise<string | null>
      }
      clipboard: {
        readText: () => Promise<string>
        writeText: (text: string) => Promise<boolean>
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
