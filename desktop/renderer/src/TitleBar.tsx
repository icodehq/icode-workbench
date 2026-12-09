import { useEffect, useState, type ReactNode } from 'react'

function MinimizeIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2 5h6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

function MaximizeIcon({ restored }: { restored: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
      {restored ? (
        <>
          <rect x="2.2" y="3.2" width="4.8" height="4.8" rx="0.7" />
          <path d="M3.8 3.2V2.1c0-.4.3-.7.7-.7h3.4c.4 0 .7.3.7.7v3.4c0 .4-.3.7-.7.7H6.9" />
        </>
      ) : (
        <rect x="2.2" y="2.2" width="5.6" height="5.6" rx="0.8" />
      )}
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2.2 2.2l5.6 5.6M7.8 2.2L2.2 7.8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

function BrandMark() {
  return (
    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] bg-brand/10">
      <svg
        width="16"
        height="16"
        viewBox="0 0 128 128"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M34 30 L70 64 L34 98 L46 108 L94 64 L46 20 Z" fill="var(--ic-green)" />
        <rect x="74" y="86" width="34" height="14" rx="7" fill="var(--ic-muted)" />
      </svg>
    </span>
  )
}

export function TitleBar({
  brandAction,
  action,
  panelActions,
}: {
  brandAction?: ReactNode
  action?: ReactNode
  panelActions?: ReactNode
}) {
  const shell = typeof window !== 'undefined' ? window.icodeShell : undefined
  const isMac = shell?.platform === 'darwin'
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    document.documentElement.dataset.windowMaximized = maximized ? 'true' : 'false'
  }, [maximized])

  useEffect(() => {
    if (!shell) return
    let alive = true
    void shell.window.isMaximized().then((value) => {
      if (alive) setMaximized(value)
    })
    const off = shell.window.onMaximizedChange(setMaximized)
    return () => {
      alive = false
      off()
    }
  }, [shell])

  return (
    <header
      className="drag-region flex h-11 shrink-0 select-none items-center gap-2 bg-canvas pl-4 pr-2 text-ink"
      style={isMac ? { paddingLeft: 80 } : undefined}
      onDoubleClick={shell && !isMac ? () => shell.window.toggleMaximize() : undefined}
    >
      <span className="wordmark flex shrink-0 items-center gap-3 text-[17px] font-semibold tracking-[-0.035em]">
        <BrandMark />
        <span><span className="text-brand">i</span>Code Workbench</span>
      </span>
      {brandAction ? <span className="no-drag flex items-center">{brandAction}</span> : null}
      {action ? <span className="no-drag ml-auto flex items-center">{action}</span> : <span className="ml-auto" />}
      {panelActions ? (
        <>
          <span className="no-drag flex items-center gap-0.5">{panelActions}</span>
          {shell && !isMac
            ? <span aria-hidden="true" className="mx-1 h-4 w-px bg-line/70" />
            : null}
        </>
      ) : null}

      {shell && !isMac ? (
        <div className="no-drag -mr-2 flex h-full items-stretch">
          <button
            type="button"
            className="grid w-10 place-items-center text-muted hover:bg-panel-raised hover:text-ink"
            aria-label="Minimize"
            title="Minimize"
            onClick={() => shell.window.minimize()}
          >
            <MinimizeIcon />
          </button>
          <button
            type="button"
            className="grid w-10 place-items-center text-muted hover:bg-panel-raised hover:text-ink"
            aria-label={maximized ? 'Restore' : 'Maximize'}
            title={maximized ? 'Restore' : 'Maximize'}
            onClick={() => shell.window.toggleMaximize()}
          >
            <MaximizeIcon restored={maximized} />
          </button>
          <button
            type="button"
            className="grid w-10 place-items-center text-muted hover:bg-[#c42b1c] hover:text-white"
            aria-label="Close"
            title="Close"
            onClick={() => shell.window.close()}
          >
            <CloseIcon />
          </button>
        </div>
      ) : null}
    </header>
  )
}
