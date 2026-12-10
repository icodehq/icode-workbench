import { createElement } from 'react'
import type { MenuItem } from '../ui'
import {
  CloneIcon,
  CopyIcon,
  FilesIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  RemoveIcon,
  RestartIcon,
  ResumeIcon,
  StopIcon,
} from './icons'
import {
  sessionActionAvailability,
  type HostSelection,
  type RepoSelection,
  type SessionActionKind,
  type SessionSelection,
  type WorkbenchSelection,
  type WorktreeSelection,
} from './tree-model'
import { translate as tr } from '../../i18n'


export type NodeMenuAction =
  | { kind: 'open-session'; selection: SessionSelection }
  | { kind: 'open-worktree'; selection: WorktreeSelection }
  | { kind: 'open-files'; selection: WorktreeSelection }
  | { kind: 'refresh-host'; selection: HostSelection }
  | { kind: 'refresh-repo'; selection: RepoSelection }
  | { kind: 'refresh-worktree'; selection: WorktreeSelection }
  | { kind: 'copy'; text: string; notice: string }
  | { kind: 'open-folder'; selection: HostSelection }
  | { kind: 'clone-repository'; selection: HostSelection }
  | { kind: 'rename-host'; selection: HostSelection }
  | { kind: 'revoke-host'; selection: HostSelection }
  | { kind: 'new-worktree'; selection: RepoSelection }
  | { kind: 'rename-repo'; selection: RepoSelection }
  | { kind: 'retry-preparation'; selection: RepoSelection }
  | { kind: 'remove-repository'; selection: RepoSelection }
  | { kind: 'new-session'; selection: WorktreeSelection }
  | { kind: 'remove-worktree'; selection: WorktreeSelection }
  | { kind: 'rename-session'; selection: SessionSelection }
  | { kind: 'reorder'; direction: 'up' | 'down' }
  | {
      kind: 'session'
      action: SessionActionKind
      selection: SessionSelection
    }

export interface NodeMenuOptions {
  isAdmin: boolean
  /** A session action (or removal) is in flight. */
  pending: boolean
  /** The session that owns the in-flight action, when known. */
  pendingSessionId?: string | null
  /**
   * Present when the row can be reordered among its siblings. Fixed rows such
   * as the primary worktree omit it.
   */
  reorder?: { canMoveUp: boolean; canMoveDown: boolean }
  onAction: (action: NodeMenuAction) => void
}

function item(
  key: string,
  label: string,
  action: NodeMenuAction,
  options: NodeMenuOptions,
  extra: Partial<Pick<MenuItem, 'danger' | 'separatorBefore' | 'icon' | 'disabled'>> = {},
): MenuItem {
  const { disabled, ...rest } = extra
  return {
    key,
    label,
    ...rest,
    disabled: disabled ?? options.pending,
    onSelect: () => options.onAction(action),
  }
}

/**
 * Drag and drop is the primary way to reorder; the menu mirrors it for
 * keyboard and touch. Edge moves stay visible but disabled.
 */
function withReorder(items: MenuItem[], options: NodeMenuOptions): MenuItem[] {
  const reorder = options.reorder
  if (reorder === undefined) return items
  return [
    ...items,
    {
      key: 'move-up',
      label: tr('Move up'),
      separatorBefore: true,
      disabled: options.pending || !reorder.canMoveUp,
      onSelect: () => options.onAction({ kind: 'reorder', direction: 'up' }),
    },
    {
      key: 'move-down',
      label: tr('Move down'),
      disabled: options.pending || !reorder.canMoveDown,
      onSelect: () => options.onAction({ kind: 'reorder', direction: 'down' }),
    },
  ]
}

/**
 * Build the visible menu for one tree selection. Inapplicable actions are
 * omitted; only an in-flight action disables the remaining items.
 */
export function menuItemsForSelection(
  selection: WorkbenchSelection,
  options: NodeMenuOptions,
): MenuItem[] {
  if (selection.kind === 'host') {
    const items = [
      item('refresh', tr('Refresh'), { kind: 'refresh-host', selection }, options, {
        icon: createElement(RefreshIcon),
      }),
      item(
        'copy-id',
        tr('Copy host ID'),
        { kind: 'copy', text: selection.host.id, notice: tr('Host ID copied.') },
        options,
        { icon: createElement(CopyIcon) },
      ),
    ]
    if (selection.host.online) {
      items.push(
        item(
          'open-folder',
          tr('Open folder…'),
          { kind: 'open-folder', selection },
          options,
          { icon: createElement(PlusIcon), separatorBefore: true },
        ),
        item(
          'clone-repository',
          tr('Clone repository…'),
          { kind: 'clone-repository', selection },
          options,
          { icon: createElement(CloneIcon) },
        ),
      )
    }
    if (options.isAdmin) {
      items.push(
        item(
          'rename-host',
          tr('Rename host…'),
          { kind: 'rename-host', selection },
          options,
          { icon: createElement(PencilIcon) },
        ),
        item(
          'revoke-host',
          tr('Revoke host…'),
          { kind: 'revoke-host', selection },
          options,
          { icon: createElement(RemoveIcon), danger: true, separatorBefore: true },
        ),
      )
    }
    return withReorder(items, options)
  }

  if (selection.kind === 'repo') {
    const items = [
      item('refresh', tr('Refresh'), { kind: 'refresh-repo', selection }, options, {
        icon: createElement(RefreshIcon),
      }),
      item(
        'copy-path',
        tr('Copy path'),
        { kind: 'copy', text: selection.repo.path, notice: tr('Repository path copied.') },
        options,
        { icon: createElement(CopyIcon) },
      ),
    ]
    const repoReady = selection.repo.preparation === undefined
      || selection.repo.preparation.state === 'ready'
    if (selection.repo.available && repoReady) {
      items.push(
        item(
          'new-worktree',
          tr('New worktree…'),
          { kind: 'new-worktree', selection },
          options,
          { icon: createElement(PlusIcon), separatorBefore: true },
        ),
      )
    }
    items.push(
      item(
        'rename-repo',
        tr('Rename repository…'),
        { kind: 'rename-repo', selection },
        options,
        { icon: createElement(PencilIcon) },
      ),
    )
    if (selection.repo.preparation?.state === 'failed') {
      items.push(
        item(
          'retry-preparation',
          tr('Retry preparation…'),
          { kind: 'retry-preparation', selection },
          options,
          { icon: createElement(RestartIcon), separatorBefore: true },
        ),
      )
    }
    if (selection.repo.preparation?.state !== 'preparing') {
      items.push(
        item(
          'remove-repository',
          tr('Remove repository…'),
          { kind: 'remove-repository', selection },
          options,
          { icon: createElement(RemoveIcon), danger: true, separatorBefore: true },
        ),
      )
    }
    return withReorder(items, options)
  }

  if (selection.kind === 'worktree') {
    const worktree = selection.worktree
    const items = [
      item(
        'open',
        tr('Open workspace'),
        { kind: 'open-worktree', selection },
        options,
      ),
      item('refresh', tr('Refresh'), { kind: 'refresh-worktree', selection }, options, {
        icon: createElement(RefreshIcon),
      }),
      item(
        'copy-path',
        tr('Copy path'),
        { kind: 'copy', text: worktree.path, notice: tr('Worktree path copied.') },
        options,
        { icon: createElement(CopyIcon) },
      ),
    ]
    if (worktree.state === 'ready') {
      items.push(
        item(
          'files',
          tr('Browse files…'),
          { kind: 'open-files', selection },
          options,
          { icon: createElement(FilesIcon), separatorBefore: true },
        ),
        item(
          'new-session',
          tr('New session…'),
          { kind: 'new-session', selection },
          options,
          { icon: createElement(PlusIcon) },
        ),
      )
    }
    if (worktree.kind === 'managed' && worktree.state === 'ready') {
      items.push(
        item(
          'remove-worktree',
          tr('Remove worktree…'),
          { kind: 'remove-worktree', selection },
          options,
          { icon: createElement(RemoveIcon), danger: true, separatorBefore: true },
        ),
      )
    }
    return withReorder(items, options)
  }

  const availability = sessionActionAvailability(selection.session, {
    isAdmin: options.isAdmin,
  })
  const busy = options.pending
    && (options.pendingSessionId === undefined
      || options.pendingSessionId === null
      || options.pendingSessionId === selection.session.id)
  const items: MenuItem[] = [
    item(
      'open',
      tr('Open'),
      { kind: 'open-session', selection },
      options,
      { disabled: false },
    ),
  ]
  if (availability.stop) {
    items.push(
      item(
        'stop',
        tr('Stop'),
        { kind: 'session', action: 'stop', selection },
        options,
        { icon: createElement(StopIcon), disabled: busy },
      ),
    )
  }
  if (availability.resume) {
    items.push(
      item(
        'resume',
        tr('Resume'),
        { kind: 'session', action: 'resume', selection },
        options,
        { icon: createElement(ResumeIcon), disabled: busy },
      ),
    )
  }
  if (availability.restart) {
    items.push(
      item(
        'restart',
        tr('Restart'),
        { kind: 'session', action: 'restart', selection },
        options,
        { icon: createElement(RestartIcon), disabled: busy },
      ),
    )
  }
  items.push(
    item(
      'rename',
      tr('Rename…'),
      { kind: 'rename-session', selection },
      options,
      { icon: createElement(PencilIcon), separatorBefore: true, disabled: busy },
    ),
  )
  if (availability.remove) {
    items.push(
      item(
        'remove',
        tr('Remove…'),
        { kind: 'session', action: 'remove', selection },
        options,
        { icon: createElement(RemoveIcon), danger: true, separatorBefore: true, disabled: busy },
      ),
    )
  }
  return withReorder(items, options)
}
