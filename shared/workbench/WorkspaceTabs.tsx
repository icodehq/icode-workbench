import { useEffect, useRef, useState } from 'react'
import { Badge, type MenuAnchor } from '@shared/ui'
import { CloseIcon, FileIcon, ReviewIcon } from '@shared/workbench/icons'
import { sessionStateLabel, sessionStateTone } from './tree-model'
import type { SessionWorkspaceTab, WorkspaceTab } from './workspace-tabs'
import { useT } from '@shared/i18n'

export interface WorkspaceTabsProps {
  tabs: WorkspaceTab[]
  activeKey: string | null
  dirtyKeys?: ReadonlySet<string>
  onActivate: (key: string) => void
  onReorder?: (key: string, toIndex: number) => void
  onClose: (key: string) => void
  onPin?: (key: string) => void
  onSaveAll?: () => void
  onTabContextMenu?: (tab: SessionWorkspaceTab, anchor: MenuAnchor) => void
}

interface TabDragState {
  key: string
  fromIndex: number
  targetIndex: number
  dx: number
  indicatorLeft: number | null
}

interface TabDragSession {
  key: string
  fromIndex: number
  targetIndex: number
  startX: number
  startY: number
  pointerId: number
  dragging: boolean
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
  dirtyKeys,
  onActivate,
  onReorder,
  onClose,
  onPin,
  onSaveAll,
  onTabContextMenu,
}: WorkspaceTabsProps) {
  const t = useT()
  const tabRefs = useRef(new Map<string, HTMLDivElement>())
  const tablistRef = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef(false)
  const dragSession = useRef<TabDragSession | null>(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<TabDragState | null>(null)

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

  function targetIndexFor(clientX: number): number {
    let target = 0
    for (let index = 0; index < tabs.length; index += 1) {
      const element = tabRefs.current.get(tabs[index]?.key ?? '')
      if (!element) continue
      const rect = element.getBoundingClientRect()
      if (clientX >= rect.left + rect.width / 2) target = index + 1
    }
    return Math.max(0, Math.min(target, tabs.length - 1))
  }

  function indicatorLeftFor(targetIndex: number, fromIndex: number): number | null {
    if (targetIndex === fromIndex) return null
    const list = tablistRef.current
    const element = tabRefs.current.get(tabs[targetIndex]?.key ?? '')
    if (!list || !element) return null
    const listRect = list.getBoundingClientRect()
    const rect = element.getBoundingClientRect()
    const edge = targetIndex > fromIndex ? rect.right : rect.left
    return edge - listRect.left + list.scrollLeft
  }

  function startTabDrag(
    event: React.PointerEvent<HTMLDivElement>,
    tab: WorkspaceTab,
    index: number,
  ): void {
    if (onReorder === undefined || event.button !== 0 || event.pointerType === 'touch') return
    if ((event.target as HTMLElement).closest('button')) return
    dragSession.current = {
      key: tab.key,
      fromIndex: index,
      targetIndex: index,
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
      dragging: false,
    }
  }

  function moveTabDrag(event: React.PointerEvent<HTMLDivElement>, tab: WorkspaceTab): void {
    const session = dragSession.current
    if (!session || session.key !== tab.key || session.pointerId !== event.pointerId) return
    const dx = event.clientX - session.startX
    const dy = event.clientY - session.startY
    if (!session.dragging) {
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
        dragSession.current = null
        return
      }
      if (Math.abs(dx) < 6) return
      session.dragging = true
      suppressClick.current = true
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // Pointer capture is best-effort on synthetic events.
      }
    }
    event.preventDefault()
    const targetIndex = targetIndexFor(event.clientX)
    session.targetIndex = targetIndex
    setDrag({
      key: session.key,
      fromIndex: session.fromIndex,
      targetIndex,
      dx,
      indicatorLeft: indicatorLeftFor(targetIndex, session.fromIndex),
    })
  }

  function finishTabDrag(event: React.PointerEvent<HTMLDivElement>, tab: WorkspaceTab): void {
    const session = dragSession.current
    if (!session || session.key !== tab.key) return
    if (session.dragging) {
      if (session.targetIndex !== session.fromIndex) {
        onReorder?.(tab.key, session.targetIndex)
      }
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        // The pointer may already be gone.
      }
      window.setTimeout(() => {
        suppressClick.current = false
      }, 0)
    }
    dragSession.current = null
    setDrag(null)
  }

  function cancelTabDrag(): void {
    if (dragSession.current?.dragging === true) {
      window.setTimeout(() => {
        suppressClick.current = false
      }, 0)
    }
    dragSession.current = null
    setDrag(null)
  }

  function onTabKeyDown(
    event: React.KeyboardEvent<HTMLDivElement>,
    tab: WorkspaceTab,
    index: number,
  ): void {
    if (
      tab.kind === 'session'
      && onTabContextMenu !== undefined
      && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
    ) {
      event.preventDefault()
      const element = tabRefs.current.get(tab.key) ?? null
      const rect = element?.getBoundingClientRect()
      onTabContextMenu(tab, {
        x: rect?.left ?? 0,
        y: rect?.bottom ?? 0,
        element,
      })
      return
    }
    if (
      event.altKey &&
      onReorder !== undefined &&
      (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
    ) {
      event.preventDefault()
      const toIndex = index + (event.key === 'ArrowRight' ? 1 : -1)
      if (toIndex >= 0 && toIndex < tabs.length) onReorder(tab.key, toIndex)
      return
    }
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
    <div className="flex h-10 shrink-0 items-center border-b border-line bg-panel">
      <div
        ref={tablistRef}
        role="tablist"
        aria-label={t('Workspace tabs')}
        tabIndex={-1}
        className="workspace-tabs-scroll relative flex min-w-0 flex-1 items-center gap-5 overflow-x-auto px-4 outline-none"
      >
        {drag !== null && drag.indicatorLeft !== null ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2 top-2 z-10 w-0.5 rounded-full bg-accent shadow-[0_0_0_2px_var(--color-canvas)] transition-[left] duration-100 ease-out motion-reduce:transition-none"
            style={{ left: drag.indicatorLeft }}
          />
        ) : null}
        {tabs.map((tab, index) => {
          const active = tab.key === activeKey
          const dirty = tab.kind === 'file' && dirtyKeys?.has(tab.key) === true
          const preview = tab.kind === 'file' && tab.preview
          const stateLabel = tab.kind === 'session' ? sessionStateLabel(tab.state) : null
          const title = tab.kind === 'review' ? t('All changes') : tab.title
          const accessibleLabel = stateLabel !== null
            ? t('{title}, {state}', { title, state: stateLabel })
            : dirty ? t('{title}, unsaved', { title }) : preview ? t('{title}, preview', { title }) : title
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
              aria-label={accessibleLabel}
              tabIndex={active ? 0 : -1}
              title={title}
              className={`group inline-flex h-10 shrink-0 cursor-pointer select-none items-center gap-1.5 border-b-2 px-0 text-[13px] outline-none transition-colors duration-150 ease-out focus-visible:ring-1 focus-visible:ring-accent ${
                drag?.key === tab.key
                  ? 'relative z-10 cursor-grabbing opacity-95'
                  : ''
              } ${
                active
                  ? 'border-ink text-ink'
                  : 'border-transparent text-muted hover:text-ink'
              }`}
              style={drag?.key === tab.key
                ? { transform: `translateX(${String(drag.dx)}px) scale(1.02)`, transition: 'none' }
                : undefined}
              onPointerDown={(event) => startTabDrag(event, tab, index)}
              onPointerMove={(event) => moveTabDrag(event, tab)}
              onPointerUp={(event) => finishTabDrag(event, tab)}
              onPointerCancel={cancelTabDrag}
              onLostPointerCapture={cancelTabDrag}
              onClick={() => {
                if (suppressClick.current) {
                  suppressClick.current = false
                  return
                }
                onActivate(tab.key)
              }}
              onDoubleClick={() => {
                if (suppressClick.current) return
                if (preview) onPin?.(tab.key)
              }}
              onContextMenu={(event) => {
                if (tab.kind !== 'session' || onTabContextMenu === undefined) return
                event.preventDefault()
                onTabContextMenu(tab, {
                  x: event.clientX,
                  y: event.clientY,
                  element: event.currentTarget,
                })
              }}
              onKeyDown={(event) => onTabKeyDown(event, tab, index)}
            >
              {tab.kind === 'session' ? (
                <Badge status={sessionStateTone(tab.state)} title={stateLabel ?? ''} />
              ) : tab.kind === 'diff' ? (
                <span
                  aria-hidden="true"
                  className={`shrink-0 font-mono text-[10px] ${active ? 'text-accent' : 'text-muted'}`}
                >
                  ±
                </span>
              ) : tab.kind === 'review' ? (
                <ReviewIcon className={`h-3 w-3 shrink-0 ${active ? 'text-accent' : 'text-muted'}`} />
              ) : (
                <FileIcon className={`h-3 w-3 shrink-0 ${active ? 'text-accent' : 'text-muted'}`} />
              )}
              <span className={`max-w-[180px] truncate ${preview ? 'italic' : ''}`}>{title}</span>
              {dirty ? (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
                  title={t('Unsaved changes')}
                />
              ) : null}
              <button
                type="button"
                tabIndex={active ? 0 : -1}
                aria-label={t('Close {title}', { title })}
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
      {dirtyKeys !== undefined && dirtyKeys.size > 0 && onSaveAll !== undefined ? (
        <div className="flex shrink-0 items-center border-l border-line px-1.5">
          <button
            type="button"
            onClick={onSaveAll}
            className="inline-flex h-7 items-center gap-1 rounded px-2 text-[10.5px] text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            {t('Save all')}
            <span className="tabular-nums text-warning">{dirtyKeys.size}</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
