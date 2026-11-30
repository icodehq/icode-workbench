import { describe, expect, it } from 'vitest'
import {
  defaultCheckoutMenuEntries,
  newMenuEntries,
  projectMenuEntries,
  worktreeMenuEntries,
  type SidebarMenuEntry
} from './sidebar-menu'

function ids<Id extends string>(entries: SidebarMenuEntry<Id>[]): Id[] {
  return entries.map((entry) => entry.id)
}

function separators<Id extends string>(entries: SidebarMenuEntry<Id>[]): Id[] {
  return entries.filter((entry) => entry.separatorBefore).map((entry) => entry.id)
}

function byId<Id extends string>(
  entries: SidebarMenuEntry<Id>[],
  id: Id
): SidebarMenuEntry<Id> {
  const entry = entries.find((candidate) => candidate.id === id)
  if (entry === undefined) throw new Error(`Missing ${id}`)
  return entry
}

describe('project menu plan', () => {
  it('offers the management actions in order with the destructive action last', () => {
    const entries = projectMenuEntries({
      preparation: null,
      hostUnreachable: false,
      hostUnreachableReason: 'host down'
    })
    expect(ids(entries)).toEqual([
      'new-session',
      'new-default-session',
      'queue-task',
      'pin',
      'copy-path',
      'repository-settings',
      'maintenance',
      'remove'
    ])
    expect(separators(entries)).toEqual(['pin', 'remove'])
    expect(entries.every((entry) => !entry.disabled)).toBe(true)
  })

  it('leads with retry and blocks creation while a failed preparation is visible', () => {
    const entries = projectMenuEntries({
      preparation: { kind: 'failed', label: 'Preparation failed' },
      hostUnreachable: false,
      hostUnreachableReason: 'host down'
    })
    expect(ids(entries)[0]).toBe('retry')
    expect(byId(entries, 'new-session')).toMatchObject({
      disabled: true,
      reason: 'Preparation failed'
    })
    expect(byId(entries, 'queue-task')).toMatchObject({
      disabled: true,
      reason: 'Preparation failed'
    })
  })

  it('shows the preparing state as disabled without a retry entry', () => {
    const entries = projectMenuEntries({
      preparation: { kind: 'preparing', label: 'Preparing' },
      hostUnreachable: false,
      hostUnreachableReason: 'host down'
    })
    expect(ids(entries)).not.toContain('retry')
    expect(byId(entries, 'new-session').reason).toBe('Preparing')
  })

  it('prefers the host reason when the host is unreachable', () => {
    const entries = projectMenuEntries({
      preparation: { kind: 'preparing', label: 'Preparing' },
      hostUnreachable: true,
      hostUnreachableReason: 'Host unreachable'
    })
    expect(byId(entries, 'new-session')).toMatchObject({
      disabled: true,
      reason: 'Host unreachable'
    })
  })
})

describe('worktree menu plan', () => {
  const reachable = {
    creatingReason: 'Still creating',
    hostUnreachable: false,
    hostUnreachableReason: 'Host unreachable'
  }

  it('offers a session in a checkout that can host one', () => {
    const entries = worktreeMenuEntries({
      status: 'ready-to-start',
      unavailableReason: 'Checkout unavailable',
      ...reachable
    })
    expect(ids(entries)).toEqual(['new-session', 'copy-path', 'toggle', 'remove'])
    expect(separators(entries)).toEqual(['toggle', 'remove'])
    expect(byId(entries, 'new-session').disabled).toBe(false)
    expect(byId(entries, 'remove').disabled).toBe(false)
  })

  it('disables a session for a status Git cannot hand to a PTY', () => {
    for (const status of ['missing', 'inconsistent', 'creating'] as const) {
      const entries = worktreeMenuEntries({
        status,
        unavailableReason: 'Checkout unavailable',
        ...reachable
      })
      expect(byId(entries, 'new-session')).toMatchObject({
        disabled: true,
        reason: 'Checkout unavailable'
      })
    }
  })

  it('leaves recovery to the automatic repair path', () => {
    const entries = worktreeMenuEntries({
      status: 'missing',
      unavailableReason: 'Checkout unavailable',
      ...reachable
    })
    expect(ids(entries)).toEqual(['new-session', 'copy-path', 'toggle', 'remove'])
    expect(ids(entries)).not.toContain('recover')
  })

  it('blocks removal while the checkout is still being created', () => {
    const entries = worktreeMenuEntries({
      status: 'creating',
      unavailableReason: 'Checkout unavailable',
      ...reachable
    })
    expect(byId(entries, 'remove')).toMatchObject({
      disabled: true,
      reason: 'Still creating'
    })
  })

  it('blocks removal while the host is unreachable', () => {
    const entries = worktreeMenuEntries({
      status: 'ready-to-start',
      unavailableReason: 'Checkout unavailable',
      ...reachable,
      hostUnreachable: true
    })
    expect(byId(entries, 'remove')).toMatchObject({
      disabled: true,
      reason: 'Host unreachable'
    })
  })
})

describe('default checkout menu plan', () => {
  it('offers the same actions as a worktree row that can host a session', () => {
    const entries = defaultCheckoutMenuEntries({
      canStart: true,
      unavailableReason: 'Checkout unavailable'
    })
    expect(ids(entries)).toEqual(['new-session', 'copy-path', 'toggle'])
    expect(separators(entries)).toEqual(['toggle'])
    expect(entries.every((entry) => !entry.disabled)).toBe(true)
  })

  it('disables a session when the checkout cannot start one', () => {
    const entries = defaultCheckoutMenuEntries({
      canStart: false,
      unavailableReason: 'Checkout unavailable'
    })
    expect(byId(entries, 'new-session')).toMatchObject({
      disabled: true,
      reason: 'Checkout unavailable'
    })
  })

  it('cannot drift from the shared worktree row actions', () => {
    const checkout = defaultCheckoutMenuEntries({
      canStart: true,
      unavailableReason: 'Checkout unavailable'
    })
    const worktree = worktreeMenuEntries({
      status: 'ready-to-start',
      unavailableReason: 'Checkout unavailable',
      creatingReason: 'Still creating',
      hostUnreachable: false,
      hostUnreachableReason: 'Host unreachable'
    })
    // The primary checkout is Git-owned; Remove belongs only to a linked worktree.
    expect(worktree.slice(0, checkout.length)).toEqual(checkout)
    expect(ids(checkout)).not.toContain('remove')
  })
})

describe('new-work menu plan', () => {
  it('orders creation, project, and schedules with one separator', () => {
    const entries = newMenuEntries({
      hostUnreachable: false,
      hostUnreachableReason: 'Host unreachable'
    })
    expect(ids(entries)).toEqual([
      'new-session',
      'queue-task',
      'open-project',
      'clone-project',
      'schedules'
    ])
    expect(separators(entries)).toEqual(['open-project'])
    expect(entries.every((entry) => !entry.disabled)).toBe(true)
  })

  it('disables a new session while the host is unreachable', () => {
    const entries = newMenuEntries({
      hostUnreachable: true,
      hostUnreachableReason: 'Host unreachable'
    })
    expect(byId(entries, 'new-session')).toMatchObject({
      disabled: true,
      reason: 'Host unreachable'
    })
  })
})
