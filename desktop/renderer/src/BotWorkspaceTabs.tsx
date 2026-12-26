import { useT } from './i18n'
import { Badge, type BadgeStatus } from '@shared/ui'
import { CloseIcon, FileIcon } from '@shared/workbench/icons'
import { basenameOf } from '@shared/workbench/files/file-paths'

export interface BotWorkspaceFileTab {
  /** Stable tab identity (defaults to the workspace-relative path). */
  key: string
  label: string
  title?: string
}

export interface BotWorkspaceTabsProps {
  /** Workspace-relative files opened as tabs, in the order they were opened. */
  openFiles?: readonly string[]
  /** The file tab in front, or null when the Bot chat is in front. */
  activeFile?: string | null
  chatStatusTone: BadgeStatus
  chatStatusLabel: string
  onSelectChat: () => void
  onSelectFile?: (path: string) => void
  onCloseFile?: (path: string) => void
  /** Pinned chat tab label; defaults to the single-Bot Home Chat. */
  chatLabel?: string
  /** Accessible name for the tab strip. */
  ariaLabel?: string
  /** Explicit file tabs (used by group rooms where keys may differ from paths). */
  fileTabs?: readonly BotWorkspaceFileTab[]
  activeTabKey?: string | null
  onSelectTab?: (key: string) => void
  onCloseTab?: (key: string) => void
}

/**
 * Bot workspace tab strip: a pinned Home Chat tab plus one tab per opened Bot
 * workspace file. It only mounts while at least one file tab is open.
 */
export function BotWorkspaceTabs({
  openFiles = [],
  activeFile = null,
  chatStatusTone,
  chatStatusLabel,
  onSelectChat,
  onSelectFile,
  onCloseFile,
  chatLabel,
  ariaLabel,
  fileTabs,
  activeTabKey = null,
  onSelectTab,
  onCloseTab,
}: BotWorkspaceTabsProps) {
  const t = useT()
  const resolvedTabs: readonly BotWorkspaceFileTab[] = fileTabs ?? openFiles.map((path) => ({
    key: path,
    label: basenameOf(path),
    title: path,
  }))
  const resolvedActiveKey = fileTabs === undefined ? activeFile : activeTabKey
  const selectTab = (key: string): void => {
    if (fileTabs !== undefined) onSelectTab?.(key)
    else onSelectFile?.(key)
  }
  const closeTab = (key: string): void => {
    if (fileTabs !== undefined) onCloseTab?.(key)
    else onCloseFile?.(key)
  }
  const tabClass = (active: boolean): string => [
    'group inline-flex h-10 shrink-0 cursor-pointer select-none items-center gap-1.5 border-b-2 px-0 text-[13px] outline-none',
    'transition-colors duration-150 ease-out focus-visible:ring-1 focus-visible:ring-accent',
    active ? 'border-ink text-ink' : 'border-transparent text-muted hover:text-ink',
  ].join(' ')

  return (
    <div className="flex h-10 shrink-0 items-center border-b border-line bg-panel">
      <div
        role="tablist"
        aria-label={ariaLabel ?? t('Bot workspace tabs')}
        className="workspace-tabs-scroll relative flex min-w-0 flex-1 items-center gap-5 overflow-x-auto px-4 outline-none"
      >
        <button
          type="button"
          role="tab"
          aria-selected={resolvedActiveKey === null}
          tabIndex={resolvedActiveKey === null ? 0 : -1}
          className={tabClass(resolvedActiveKey === null)}
          onClick={onSelectChat}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onSelectChat()
            }
          }}
        >
          <Badge status={chatStatusTone} title={chatStatusLabel} />
          <span>{chatLabel ?? t('Home Chat')}</span>
        </button>
        {resolvedTabs.map((tab) => {
          const active = tab.key === resolvedActiveKey
          const title = tab.label
          return (
            <div
              key={tab.key}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              title={tab.title ?? tab.key}
              className={tabClass(active)}
              onClick={() => selectTab(tab.key)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  selectTab(tab.key)
                }
              }}
            >
              <FileIcon className="h-3 w-3 shrink-0" />
              <span className="max-w-[180px] truncate">{title}</span>
              <button
                type="button"
                aria-label={t('Close {name}', { name: title })}
                title={t('Close {name}', { name: title })}
                onClick={(event) => {
                  event.stopPropagation()
                  closeTab(tab.key)
                }}
                className={`ml-0.5 grid h-5 w-5 shrink-0 place-items-center rounded text-muted transition-[opacity,background-color,color] duration-150 hover:bg-panel-raised hover:text-ink focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-accent ${
                  active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                }`}
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
