import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { MenuAnchor } from '@shared/ui'
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileCode,
  Folder,
  MessageSquare,
  Search,
  Shield,
  Users,
  type LucideIcon,
} from '@shared/ui/icons'
import { useT } from './i18n'
import {
  folderSlot,
  type BotFolder,
  type FolderAggregate,
  type RowDropBand,
} from './bot-folders'
import type { BotFolderDrag } from './use-bot-folder-drag'

export const FOLDER_EMOJI_CHOICES = ['📁', '🚀', '⭐', '💬', '🔧', '🧪', '🎯', '🛠️'] as const

export const FOLDER_BUILTIN_CHOICES: readonly { value: string; label: string; icon: LucideIcon }[] = [
  { value: 'icon:users', label: 'Users', icon: Users },
  { value: 'icon:chat', label: 'Chat', icon: MessageSquare },
  { value: 'icon:code', label: 'Code', icon: FileCode },
  { value: 'icon:shield', label: 'Shield', icon: Shield },
  { value: 'icon:search', label: 'Search', icon: Search },
]

export function FolderIconGlyph({ icon, className = 'h-4 w-4' }: { icon?: string; className?: string }) {
  if (icon !== undefined && icon.startsWith('icon:')) {
    const match = FOLDER_BUILTIN_CHOICES.find((choice) => choice.value === icon)
    const Icon = match?.icon ?? Folder
    return <Icon className={className} aria-hidden="true" />
  }
  if (icon !== undefined && icon !== '') {
    return <span className="text-[15px] leading-none" aria-hidden="true">{icon}</span>
  }
  return <Folder className={className} aria-hidden="true" />
}

export function dropHintStyle(hint: RowDropBand | null, into = false): CSSProperties | undefined {
  if (into) {
    return {
      backgroundColor: 'color-mix(in srgb, var(--ic-accent) 14%, transparent)',
      boxShadow: 'inset 0 0 0 1px var(--ic-accent)',
    }
  }
  if (hint === null) return undefined
  return { boxShadow: `inset 0 ${hint === 'after' ? '-2px' : '2px'} 0 var(--ic-accent)` }
}

export interface BotFolderRowProps {
  folder: BotFolder
  aggregate: FolderAggregate | null
  drag: BotFolderDrag
  onToggle: () => void
  onOpenMenu: (anchor: MenuAnchor) => void
}

export function BotFolderRow({ folder, aggregate, drag, onToggle, onOpenMenu }: BotFolderRowProps) {
  const t = useT()
  const dropHint = drag.folderDropHint(folder.id)
  const dragging = drag.isDraggingRow(folderSlot(folder.id))
  const aggregateLabel = folder.folded && aggregate !== null
    ? aggregate.dotTone === 'warning'
      ? t('{count} needs you', { count: aggregate.count })
      : t('{count} working', { count: aggregate.count })
    : null
  const label = aggregateLabel === null
    ? t('{name}, folder', { name: folder.name })
    : t('{name}, folder, {status}', { name: folder.name, status: aggregateLabel })

  function openMenuFrom(target: HTMLElement): void {
    const rect = target.getBoundingClientRect()
    onOpenMenu({ x: rect.right, y: rect.bottom, element: target })
  }

  function handleContextMenu(event: ReactMouseEvent<HTMLDivElement>): void {
    event.preventDefault()
    onOpenMenu({ x: event.clientX, y: event.clientY, element: event.currentTarget })
  }

  function handleToggleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    const row = event.currentTarget.closest<HTMLElement>('[data-folder-row]')
    openMenuFrom(row ?? event.currentTarget)
  }

  return (
    <div
      className={`bot-row bot-folder-row ${dragging ? 'opacity-50' : ''}`}
      data-folder-row={folder.id}
      data-row-key={folderSlot(folder.id)}
      data-drop-hint={dropHint.hint ?? undefined}
      data-drop-into={dropHint.into ? 'true' : undefined}
      draggable
      style={dropHintStyle(dropHint.hint, dropHint.into)}
      onDragStart={(event) => drag.beginDrag(event, { kind: 'folder', folderId: folder.id })}
      onDragEnd={drag.endDrag}
      onDragOver={(event) => drag.folderDragOver(event, folder.id)}
      onDragLeave={drag.folderDragLeave}
      onDrop={(event) => drag.folderDrop(event, folder.id)}
      onContextMenu={handleContextMenu}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded bg-transparent p-0 text-left text-inherit outline-none focus-visible:ring-1 focus-visible:ring-accent"
        aria-expanded={!folder.folded}
        aria-label={label}
        title={folder.name}
        onClick={onToggle}
        onKeyDown={handleToggleKeyDown}
      >
        <span className="grid h-4 w-4 shrink-0 place-items-center text-muted" aria-hidden="true">
          {folder.folded
            ? <ChevronRight className="h-3.5 w-3.5" />
            : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
        <span
          className="grid h-7 w-7 shrink-0 place-items-center rounded bg-panel-raised text-ink"
          aria-hidden="true"
        >
          <FolderIconGlyph icon={folder.icon} />
        </span>
        <span className="bot-row-name">{folder.name}</span>
        {folder.folded && aggregate !== null ? (
          <span
            className="bot-state-row"
            data-activity={aggregate.dotTone === 'warning' ? 'needs' : 'working'}
            data-folder-aggregate={aggregate.dotTone}
            title={aggregateLabel ?? undefined}
          >
            <span className="bot-dot" data-tone={aggregate.dotTone} aria-hidden="true" />
            <span className="tabular-nums">{aggregate.count}</span>
          </span>
        ) : null}
      </button>
      <button
        type="button"
        className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        aria-label={t('{name} folder actions', { name: folder.name })}
        title={t('{name} folder actions', { name: folder.name })}
        onClick={(event) => openMenuFrom(event.currentTarget)}
      >
        <Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}
