import { memo, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react'
import type { FileEntry } from '@shared/client/types/files'
import { useT } from '@shared/i18n'
import type { FileDecoration } from './file-decorations'
import { FileTypeIcon } from './FileTypeIcon'
import type { TreeRow } from './tree-selection'

export interface FileTreeRowProps {
  row: TreeRow
  rowHeight: number
  selected: boolean
  focused: boolean
  open: boolean
  active: boolean
  loading: boolean
  folderDecorated: boolean
  decoration: FileDecoration | undefined
  dropTarget: boolean
  cut: boolean
  ignored: boolean
  onRowClick: (event: ReactMouseEvent<HTMLDivElement>, row: TreeRow) => void
  onRowDoubleClick: (entry: FileEntry) => void
  onRowContextMenu: (event: ReactMouseEvent<HTMLDivElement>, entry: FileEntry) => void
  onRowDragStart: (event: DragEvent<HTMLDivElement>, row: TreeRow) => void
  onRowDragEnd: () => void
  onRowDragOver: (event: DragEvent<HTMLDivElement>, entry: FileEntry) => void
  onRowDrop: (event: DragEvent<HTMLDivElement>, entry: FileEntry) => void
  onToggleDirectory: (path: string) => void
}

/**
 * One memoized file-tree row. All inputs are primitives or stable references
 * (row objects come from the memoized projection, callbacks are stable), so
 * scrolling, selection changes and hover/drag targets only re-render the rows
 * whose own state changed.
 */
export const FileTreeRow = memo(function FileTreeRow({
  row,
  rowHeight,
  selected,
  focused,
  open,
  active,
  loading,
  folderDecorated,
  decoration,
  dropTarget,
  cut,
  ignored,
  onRowClick,
  onRowDoubleClick,
  onRowContextMenu,
  onRowDragStart,
  onRowDragEnd,
  onRowDragOver,
  onRowDrop,
  onToggleDirectory,
}: FileTreeRowProps) {
  const t = useT()
  const { entry } = row
  const classes = [
    'ic-file-row group flex cursor-default items-center gap-1 rounded-md px-1.5 outline-none',
    selected ? 'ic-file-row-selected' : '',
    active ? 'ic-file-row-active' : '',
    dropTarget ? 'ic-file-row-drop' : '',
    focused ? 'ic-file-row-focused' : '',
    isCutClass(cut, ignored),
  ].filter(Boolean).join(' ')

  return (
    <div
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={entry.kind === 'directory' ? open : undefined}
      aria-selected={selected}
      aria-current={active || undefined}
      data-file-row={entry.path}
      data-ignored={ignored ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-focused={focused ? 'true' : undefined}
      data-open={open ? 'true' : undefined}
      draggable
      tabIndex={-1}
      title={ignored ? `${entry.path} · ${t('Ignored')}` : entry.path}
      className={classes}
      style={{ paddingLeft: `${String(row.depth * 12 + 4)}px`, height: `${String(rowHeight)}px` }}
      onClick={(event) => onRowClick(event, row)}
      onDoubleClick={() => onRowDoubleClick(entry)}
      onContextMenu={(event) => onRowContextMenu(event, entry)}
      onDragStart={(event) => onRowDragStart(event, row)}
      onDragEnd={onRowDragEnd}
      onDragOver={(event) => onRowDragOver(event, entry)}
      onDrop={(event) => onRowDrop(event, entry)}
    >
      <span className="flex w-3 shrink-0 items-center justify-center text-[9px]">
        {entry.kind === 'directory' ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={open
              ? t('Collapse {name}', { name: row.displayName })
              : t('Expand {name}', { name: row.displayName })}
            className="ic-file-row-chevron rounded leading-none text-muted hover:text-ink"
            onClick={(event) => {
              event.stopPropagation()
              onToggleDirectory(entry.path)
            }}
          >
            <span
              aria-hidden="true"
              className={`inline-block transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
            >
              ▸
            </span>
          </button>
        ) : null}
      </span>
      <FileTypeIcon path={entry.path} kind={entry.kind} open={open} className="h-3.5 w-3.5 shrink-0 ic-file-icon" />
      <span className="ic-file-row-name min-w-0 flex-1 truncate">{row.displayName}</span>
      {loading ? <span className="shrink-0 text-[9px]">…</span> : null}
      {folderDecorated ? (
        <span
          aria-label={t('Contains changes')}
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
        />
      ) : null}
      {decoration !== undefined ? (
        <span
          aria-label={decoration.title}
          title={decoration.title}
          className={`ic-file-decoration shrink-0 font-mono text-[10px] ${decoration.tone}`}
        >
          {decoration.letter}
        </span>
      ) : null}
    </div>
  )
})

function isCutClass(cut: boolean, ignored: boolean): string {
  if (cut) return 'ic-file-row-cut opacity-45'
  if (ignored) return 'ic-file-row-ignored opacity-55'
  return ''
}
