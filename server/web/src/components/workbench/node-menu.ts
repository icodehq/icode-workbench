import { createElement } from 'react'
import type { MenuItem } from '../ui'
import {
  CloneIcon,
  CopyIcon,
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


export type NodeMenuAction =
  | { kind: 'open-session'; selection: SessionSelection }
  | { kind: 'open-worktree'; selection: WorktreeSelection }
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
  | {
      kind: 'session'
      action: SessionActionKind
      selection: SessionSelection
    }

export interface NodeMenuOptions {
  isAdmin: boolean
  pending: boolean
  /** Loaded session count, when the worktree's sessions cache is known. */
  knownSessionCount?: number
  onAction: (action: NodeMenuAction) => void
}

function item(
  key: string,
  label: string,
  action: NodeMenuAction,
  options: NodeMenuOptions,
  extra: Partial<Pick<MenuItem, 'danger' | 'separatorBefore' | 'icon'>> = {},
): MenuItem {
  return {
    key,
    label,
    ...extra,
    disabled: options.pending,
    onSelect: () => options.onAction(action),
  }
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
      item('refresh', 'Refresh', { kind: 'refresh-host', selection }, options, {
        icon: createElement(RefreshIcon),
      }),
      item(
        'copy-id',
        'Copy host ID',
        { kind: 'copy', text: selection.host.id, notice: 'Host ID copied.' },
        options,
        { icon: createElement(CopyIcon) },
      ),
    ]
    if (selection.host.online) {
      items.push(
        item(
          'open-folder',
          'Open folder…',
          { kind: 'open-folder', selection },
          options,
          { icon: createElement(PlusIcon), separatorBefore: true },
        ),
        item(
          'clone-repository',
          'Clone repository…',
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
          'Rename host…',
          { kind: 'rename-host', selection },
          options,
          { icon: createElement(PencilIcon) },
        ),
        item(
          'revoke-host',
          'Revoke host…',
          { kind: 'revoke-host', selection },
          options,
          { icon: createElement(RemoveIcon), danger: true, separatorBefore: true },
        ),
      )
    }
    return items
  }

  if (selection.kind === 'repo') {
    const items = [
      item('refresh', 'Refresh', { kind: 'refresh-repo', selection }, options, {
        icon: createElement(RefreshIcon),
      }),
      item(
        'copy-path',
        'Copy path',
        { kind: 'copy', text: selection.repo.path, notice: 'Repository path copied.' },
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
          'New worktree…',
          { kind: 'new-worktree', selection },
          options,
          { icon: createElement(PlusIcon), separatorBefore: true },
        ),
      )
    }
    items.push(
      item(
        'rename-repo',
        'Rename repository…',
        { kind: 'rename-repo', selection },
        options,
        { icon: createElement(PencilIcon) },
      ),
    )
    if (selection.repo.preparation?.state === 'failed') {
      items.push(
        item(
          'retry-preparation',
          'Retry preparation…',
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
          'Remove repository…',
          { kind: 'remove-repository', selection },
          options,
          { icon: createElement(RemoveIcon), danger: true, separatorBefore: true },
        ),
      )
    }
    return items
  }

  if (selection.kind === 'worktree') {
    const worktree = selection.worktree
    const items = [
      item(
        'open',
        'Open workspace',
        { kind: 'open-worktree', selection },
        options,
      ),
      item('refresh', 'Refresh', { kind: 'refresh-worktree', selection }, options, {
        icon: createElement(RefreshIcon),
      }),
      item(
        'copy-path',
        'Copy path',
        { kind: 'copy', text: worktree.path, notice: 'Worktree path copied.' },
        options,
        { icon: createElement(CopyIcon) },
      ),
    ]
    if (worktree.state === 'ready') {
      items.push(
        item(
          'new-session',
          'New session…',
          { kind: 'new-session', selection },
          options,
          { icon: createElement(PlusIcon), separatorBefore: true },
        ),
      )
    }
    const hasKnownSessions = options.knownSessionCount !== undefined && options.knownSessionCount > 0
    if (worktree.kind === 'managed' && worktree.state === 'ready' && !hasKnownSessions) {
      items.push(
        item(
          'remove-worktree',
          'Remove worktree…',
          { kind: 'remove-worktree', selection },
          options,
          { icon: createElement(RemoveIcon), danger: true, separatorBefore: true },
        ),
      )
    }
    return items
  }

  const availability = sessionActionAvailability(selection.session, {
    isAdmin: options.isAdmin,
  })
  const items: MenuItem[] = [
    item(
      'open',
      'Open',
      { kind: 'open-session', selection },
      options,
    ),
  ]
  if (availability.stop) {
    items.push(
      item(
        'stop',
        'Stop',
        { kind: 'session', action: 'stop', selection },
        options,
        { icon: createElement(StopIcon) },
      ),
    )
  }
  if (availability.resume) {
    items.push(
      item(
        'resume',
        'Resume',
        { kind: 'session', action: 'resume', selection },
        options,
        { icon: createElement(ResumeIcon) },
      ),
    )
  }
  if (availability.restart) {
    items.push(
      item(
        'restart',
        'Restart',
        { kind: 'session', action: 'restart', selection },
        options,
        { icon: createElement(RestartIcon) },
      ),
    )
  }
  items.push(
    item(
      'rename',
      'Rename…',
      { kind: 'rename-session', selection },
      options,
      { icon: createElement(PencilIcon), separatorBefore: true },
    ),
  )
  if (availability.remove) {
    items.push(
      item(
        'remove',
        'Remove…',
        { kind: 'session', action: 'remove', selection },
        options,
        { icon: createElement(RemoveIcon), danger: true, separatorBefore: true },
      ),
    )
  }
  return items
}
