import { useCallback, useEffect, useRef, useState } from 'react'
import { TerminalPane, type TerminalInputHandle } from '@shared/terminal/TerminalPane'
import { ChangesView } from './ChangesView'
import { FilesView } from './FilesView'
import {
  requestShellOpenUrl,
  setShellKeyHandler,
  setShellTabListener,
  type ShellConfig,
  type ShellTab,
} from './bridge'

export function ShellApp({ config }: { config: ShellConfig }) {
  const [tab, setTab] = useState<ShellTab>(config.tab ?? 'terminal')
  const [changesTab, setChangesTab] = useState<'changes' | 'files'>('changes')
  const [changeCount, setChangeCount] = useState<number | null>(null)
  const [fileOpenRequest, setFileOpenRequest] = useState<{ path: string; nonce: number } | null>(null)
  const fileOpenNonce = useRef(0)
  const inputRef = useRef<TerminalInputHandle | null>(null)

  useEffect(() => {
    setShellTabListener((next) => setTab(next))
    return () => setShellTabListener(null)
  }, [])

  useEffect(() => {
    setShellKeyHandler((data) => {
      const handle = inputRef.current
      if (handle === null) return
      handle.send(data)
      handle.focus()
    })
    return () => setShellKeyHandler(null)
  }, [])

  const handleCount = useCallback((count: number) => {
    setChangeCount(count)
  }, [])

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
      <div className={tab === 'terminal' ? 'shell-terminal-dark flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <TerminalPane
          hostId={config.hostId}
          sessionId={config.sessionId}
          title={config.title || 'Session'}
          visible={tab === 'terminal'}
          autoFocus={false}
          mobileInput={config.platform === 'android'}
          forceDark
          socketOrigin="https://icode-shell.local"
          worktreeId={config.worktreeId}
          worktreePath={config.worktreePath}
          sessionCwd={config.sessionCwd}
          onOpenUrl={requestShellOpenUrl}
          onOpenFile={(target) => {
            fileOpenNonce.current += 1
            setFileOpenRequest({ path: target.relativePath, nonce: fileOpenNonce.current })
            setChangesTab('files')
            setTab('changes')
          }}
          onInputReady={(handle) => {
            inputRef.current = handle
          }}
        />
      </div>

      {tab === 'changes' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="shell-tabs" role="tablist" aria-label="Workbench">
            <button
              type="button"
              role="tab"
              aria-selected={changesTab === 'changes'}
              className="shell-tab"
              data-active={changesTab === 'changes'}
              onClick={() => setChangesTab('changes')}
            >
              Changes
              {changeCount !== null ? <span className="shell-count">{changeCount}</span> : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={changesTab === 'files'}
              className="shell-tab"
              data-active={changesTab === 'files'}
              onClick={() => setChangesTab('files')}
            >
              Files
            </button>
          </div>
          <div className={changesTab === 'changes' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
            <ChangesView
              hostId={config.hostId}
              worktreeId={config.worktreeId}
              repoName={config.repoName}
              branch={config.branch}
              onCountChange={handleCount}
            />
          </div>
          {changesTab === 'files' ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <FilesView
                hostId={config.hostId}
                worktreeId={config.worktreeId}
                branch={config.branch}
                openFileRequest={fileOpenRequest}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
