import { useCallback, useEffect, useRef, useState } from 'react'
import { TerminalPane, type TerminalInputHandle } from '@shared/terminal/TerminalPane'
import { ChangesView } from './ChangesView'
import { FilesView } from './FilesView'
import {
  setShellKeyHandler,
  setShellTabListener,
  type ShellConfig,
  type ShellTab,
} from './bridge'

export function ShellApp({ config }: { config: ShellConfig }) {
  const [tab, setTab] = useState<ShellTab>(config.tab ?? 'terminal')
  const [changesTab, setChangesTab] = useState<'changes' | 'files'>('changes')
  const [changeCount, setChangeCount] = useState<number | null>(null)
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
          forceDark
          socketOrigin="https://icode-shell.local"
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
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
