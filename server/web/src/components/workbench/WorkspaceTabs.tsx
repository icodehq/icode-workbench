import { useEffect, useRef } from 'react'
import { Badge } from '../ui'
import { CloseIcon } from './icons'
import { sessionStateLabel, sessionStateTone } from './tree-model'
import type { WorkspaceTab } from './workspace-tabs'

export interface WorkspaceTabsProps {
  tabs: WorkspaceTab[]
  activeKey: string | null
  onActivate: (key: string) => void
  onClose: (key: string) => void
}

export function workspaceTabDomId(tabKey: string): string {
  return `workspace-tab-${tabKey}`
}

export function workspacePanelDomId(tabKey: string): string {
  return `workspace-panel-${tabKey}`
}

export function WorkspaceTabs({
  tabs,
  activeKey,
  onActivate,
  onClose,
}: WorkspaceTabsProps) {
  const tabRefs = useRef(new Map<string, HTMLDivElement>())
  const tablistRef = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef(false)

  useEffect(() => {
    if (activeKey === null) {
      if (restoreFocus.current) {
        restoreFocus.current = false
        tablistRef.current?.focus()
      }
      return
    }
    const tab = tabRefs.current.get(activeKey)
    if (tab && typeof tab.scrollIntoView === 'function') {
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    if (restoreFocus.current) {
      restoreFocus.current = false
      tab?.focus()
    }
  }, [activeKey])

  if (tabs.length === 0) return null

  function focusTab(index: number): void {
    const tab = tabs[index]
    if (!tab) return
    onActivate(tab.key)
    tabRefs.current.get(tab.key)?.focus()
  }

  function requestClose(tabKey: string): void {
    if (tabKey === activeKey) restoreFocus.current = true
    onClose(tabKey)
  }

  function onTabKeyDown(
    event: React.KeyboardEvent<HTMLDivElement>,
    tab: WorkspaceTab,
    index: number,
  ): void {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      const delta = event.key === 'ArrowRight' ? 1 : -1
      focusTab((index + delta + tabs.length) % tabs.length)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusTab(event.key === 'Home' ? 0 : tabs.length - 1)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onActivate(tab.key)
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      requestClose(tab.key)
    }
  }

  return (
    <div className="flex h-11 shrink-0 items-stretch border-b border-line bg-canvas sm:h-10">
      <div
        ref={tablistRef}
        role="tablist"
        aria-label="Session tabs"
        tabIndex={-1}
        className="workspace-tabs-scroll flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto px-1 outline-none"
      >
        {tabs.map((tab, index) => {
          const active = tab.key === activeKey
          const stateLabel = sessionStateLabel(tab.state)
          return (
            <div
              key={tab.key}
              id={workspaceTabDomId(tab.key)}
              ref={(element) => {
                if (element) tabRefs.current.set(tab.key, element)
                else tabRefs.current.delete(tab.key)
              }}
              role="tab"
              aria-selected={active}
              aria-controls={workspacePanelDomId(tab.key)}
              aria-label={`${tab.title}, ${stateLabel}`}
              tabIndex={active ? 0 : -1}
              title={tab.title}
              className={`group inline-flex h-11 shrink-0 select-none items-center gap-1.5 border-b-2 px-3 text-[12px] outline-none transition-colors active:bg-panel-raised/60 focus-visible:ring-1 focus-visible:ring-accent sm:h-10 ${
                active
                  ? 'border-accent text-ink'
                  : 'border-transparent text-muted hover:text-ink'
              }`}
              onClick={() => onActivate(tab.key)}
              onKeyDown={(event) => onTabKeyDown(event, tab, index)}
            >
              <Badge status={sessionStateTone(tab.state)} title={stateLabel} />
              <span className="max-w-[180px] truncate">{tab.title}</span>
              <button
                type="button"
                tabIndex={active ? 0 : -1}
                aria-label={`Close ${tab.title}`}
                className={`-mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-[opacity,background-color,color,transform] duration-150 active:scale-90 hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent motion-reduce:active:scale-100 sm:h-5 sm:w-5 ${
                  active
                    ? 'opacity-100'
                    : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus:pointer-events-auto focus:opacity-100'
                }`}
                onClick={(event) => {
                  event.stopPropagation()
                  requestClose(tab.key)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.stopPropagation()
                  }
                }}
              >
                <CloseIcon className="h-2.5 w-2.5" />
              </button>
            </div>
          )
        })}
      </div>
      <span
        className="flex shrink-0 items-center px-3 text-[10px] uppercase tracking-[0.08em] text-muted"
        title="Terminal input is not enabled yet."
      >
        View only
      </span>
    </div>
  )
}
