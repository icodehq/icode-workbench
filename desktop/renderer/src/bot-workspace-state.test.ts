import { describe, expect, it, vi } from 'vitest'
import {
  BOT_WORKSPACE_STATE_STORAGE_KEY,
  MAX_WORKSPACE_FILE_TABS,
  MAX_WORKSPACE_NAME_LENGTH,
  MAX_WORKSPACE_PATH_LENGTH,
  MAX_WORKSPACE_STATES,
  botWorkspaceStateKey,
  emptyBotWorkspaceState,
  emptyGroupWorkspaceState,
  groupWorkspaceStateKey,
  readBotWorkspaceState,
  readGroupWorkspaceState,
  reconcileGroupFileTabs,
  removeBotWorkspaceState,
  removeGroupWorkspaceState,
  sanitizeBotFileTabs,
  sanitizeGroupFileTabs,
  writeBotWorkspaceState,
  writeGroupWorkspaceState,
  type GroupFileTab,
  type WorkspaceStateStorage,
} from './bot-workspace-state'

function createStorage(initial: Record<string, string> = {}): WorkspaceStateStorage & {
  data: Map<string, string>
} {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    removeItem: (key) => { data.delete(key) },
  }
}

function rawDoc(spaces: unknown): string {
  return JSON.stringify({ version: 1, spaces })
}

function groupTab(path: string): GroupFileTab {
  return { kind: 'group', key: `group:${path}`, path }
}

function memberTab(
  memberId: string,
  path: string,
  overrides: Partial<Extract<GroupFileTab, { kind: 'member' }>> = {},
): Extract<GroupFileTab, { kind: 'member' }> {
  return {
    kind: 'member',
    key: `member:${memberId}:${path}`,
    path,
    memberId,
    memberName: 'Nova',
    hostId: 'hst_local',
    botId: 'bot_nova',
    ...overrides,
  }
}

describe('bot-workspace-state storage roundtrip', () => {
  it('roundtrips group file tabs and the side panel', () => {
    const storage = createStorage()
    const tabs: GroupFileTab[] = [
      groupTab('notes/plan.md'),
      memberTab('gmem_nova', 'notes/plan.md'),
    ]
    writeGroupWorkspaceState('grp_1', {
      fileTabs: { open: tabs, activeKey: tabs[1]!.key },
      sidePanel: 'files',
    }, { storage, now: 1234 })

    expect(readGroupWorkspaceState('grp_1', { storage })).toEqual({
      fileTabs: { open: tabs, activeKey: tabs[1]!.key },
      sidePanel: 'files',
    })
    expect(readGroupWorkspaceState('grp_2', { storage })).toEqual(emptyGroupWorkspaceState())

    const stored = JSON.parse(storage.data.get(BOT_WORKSPACE_STATE_STORAGE_KEY) ?? '{}') as {
      version: number
      spaces: Record<string, { sidePanel: string | null; updatedAt: number; fileTabs: unknown }>
    }
    expect(stored.version).toBe(1)
    expect(stored.spaces[groupWorkspaceStateKey('grp_1')]).toMatchObject({
      sidePanel: 'files',
      updatedAt: 1234,
    })
  })

  it('roundtrips a closed group side panel without falling back to Items', () => {
    const storage = createStorage()
    writeGroupWorkspaceState('grp_1', {
      fileTabs: { open: [], activeKey: null },
      sidePanel: null,
    }, { storage })
    expect(readGroupWorkspaceState('grp_1', { storage }).sidePanel).toBeNull()
    expect(readGroupWorkspaceState('grp_missing', { storage }).sidePanel).toBe('items')
  })

  it('roundtrips bot state and keys ids containing colons and special characters', () => {
    const storage = createStorage()
    const hostId = 'hst:local/with:colon'
    const botId = 'bot:with:colons & spaces'
    writeBotWorkspaceState(hostId, botId, {
      fileTabs: { open: ['src/a:b.ts', 'notes/plan.md'], active: 'notes/plan.md' },
      sidePanel: 'activity',
    }, { storage, now: 55 })
    writeBotWorkspaceState(hostId, 'bot_other', {
      fileTabs: { open: ['other.md'], active: 'other.md' },
      sidePanel: 'files',
    }, { storage, now: 56 })

    expect(readBotWorkspaceState(hostId, botId, { storage })).toEqual({
      fileTabs: { open: ['src/a:b.ts', 'notes/plan.md'], active: 'notes/plan.md' },
      sidePanel: 'activity',
    })
    expect(readBotWorkspaceState(hostId, 'bot_other', { storage })).toEqual({
      fileTabs: { open: ['other.md'], active: 'other.md' },
      sidePanel: 'files',
    })
    expect(readBotWorkspaceState('hst:local/with', 'colon:bot:with:colons & spaces', { storage }))
      .toEqual(emptyBotWorkspaceState())

    const stored = JSON.parse(storage.data.get(BOT_WORKSPACE_STATE_STORAGE_KEY) ?? '{}') as {
      spaces: Record<string, unknown>
    }
    expect(Object.keys(stored.spaces)).toContain(botWorkspaceStateKey(hostId, botId))
  })

  it('keeps group and bot spaces independent', () => {
    const storage = createStorage()
    writeGroupWorkspaceState('shared', {
      fileTabs: { open: [groupTab('room.md')], activeKey: 'group:room.md' },
      sidePanel: 'members',
    }, { storage, now: 1 })
    writeBotWorkspaceState('shared', 'shared', {
      fileTabs: { open: ['bot.md'], active: 'bot.md' },
      sidePanel: null,
    }, { storage, now: 2 })

    expect(readGroupWorkspaceState('shared', { storage }).fileTabs.open.map((tab) => tab.path))
      .toEqual(['room.md'])
    expect(readBotWorkspaceState('shared', 'shared', { storage }).fileTabs.open).toEqual(['bot.md'])
    removeGroupWorkspaceState('shared', { storage })
    expect(readBotWorkspaceState('shared', 'shared', { storage }).fileTabs.open).toEqual(['bot.md'])
  })
})

describe('bot-workspace-state corruption handling', () => {
  const validEntry = {
    fileTabs: { open: [groupTab('notes/plan.md')], activeKey: 'group:notes/plan.md' },
    sidePanel: 'files',
    updatedAt: 10,
  }

  it('returns empty state for bad JSON, missing/unknown versions, and non-objects', () => {
    for (const raw of [
      '{not-json',
      'null',
      '[]',
      '"text"',
      JSON.stringify({ spaces: {} }),
      JSON.stringify({ version: 2, spaces: {} }),
      JSON.stringify({ version: 1, spaces: [] }),
      JSON.stringify({ version: 1, spaces: null }),
    ]) {
      const storage = createStorage({ [BOT_WORKSPACE_STATE_STORAGE_KEY]: raw })
      expect(readGroupWorkspaceState('grp_1', { storage })).toEqual(emptyGroupWorkspaceState())
      expect(readBotWorkspaceState('hst', 'bot', { storage })).toEqual(emptyBotWorkspaceState())
    }
  })

  it('drops only damaged spaces and damaged tab entries', () => {
    const storage = createStorage({
      [BOT_WORKSPACE_STATE_STORAGE_KEY]: rawDoc({
        [groupWorkspaceStateKey('grp_good')]: validEntry,
        [groupWorkspaceStateKey('grp_bad')]: { fileTabs: 'nope', sidePanel: 'files', updatedAt: 1 },
        [groupWorkspaceStateKey('grp_old')]: { fileTabs: { open: [] }, updatedAt: 'yesterday', sidePanel: 'items' },
        [botWorkspaceStateKey('hst', 'bot_mixed')]: {
          fileTabs: {
            open: [
              'ok.md',
              '',
              42,
              'ok.md',
              'x'.repeat(MAX_WORKSPACE_PATH_LENGTH + 1),
            ],
            active: 'missing.md',
          },
          sidePanel: 'bogus',
          updatedAt: 5,
        },
        'other:space': validEntry,
      }),
    })
    expect(readGroupWorkspaceState('grp_good', { storage }).fileTabs.open).toEqual([groupTab('notes/plan.md')])
    expect(readGroupWorkspaceState('grp_bad', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(readGroupWorkspaceState('grp_old', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(readBotWorkspaceState('hst', 'bot_mixed', { storage })).toEqual({
      fileTabs: { open: ['ok.md'], active: null },
      sidePanel: null,
    })
  })

  it('defaults invalid side panel values and keeps valid null', () => {
    const storage = createStorage({
      [BOT_WORKSPACE_STATE_STORAGE_KEY]: rawDoc({
        [groupWorkspaceStateKey('grp_1')]: { ...validEntry, sidePanel: 'activity' },
        [groupWorkspaceStateKey('grp_null')]: { ...validEntry, sidePanel: null },
        [groupWorkspaceStateKey('grp_missing')]: { ...validEntry, sidePanel: undefined },
        [botWorkspaceStateKey('hst', 'bot')]: {
          fileTabs: { open: [], active: null },
          sidePanel: 'members',
          updatedAt: 1,
        },
      }),
    })
    expect(readGroupWorkspaceState('grp_1', { storage }).sidePanel).toBe('items')
    expect(readGroupWorkspaceState('grp_null', { storage }).sidePanel).toBeNull()
    expect(readGroupWorkspaceState('grp_missing', { storage }).sidePanel).toBe('items')
    expect(readBotWorkspaceState('hst', 'bot', { storage }).sidePanel).toBeNull()
  })
})

describe('bot-workspace-state validation limits', () => {
  it('validates group and member tabs, refreshes keys, truncates names and drops overflow', () => {
    const longName = 'N'.repeat(MAX_WORKSPACE_NAME_LENGTH + 20)
    const longPath = 'p'.repeat(MAX_WORKSPACE_PATH_LENGTH + 1)
    const raw = [
      groupTab('notes/plan.md'),
      { ...groupTab('bad-key.md'), key: 'group:wrong.md' },
      { kind: 'member', key: 'member:gmem_a:x', path: 'x', memberId: 'gmem_a', memberName: 'A', hostId: 'h', botId: 'b' },
      memberTab('gmem_b', 'b.md', { memberName: longName }),
      { ...memberTab('gmem_c', 'c.md'), key: 'member:other:c.md' },
      { kind: 'member', key: 'member:gmem_d:d.md', path: 'd.md', memberId: 'gmem_d', hostId: 'h', botId: 'b' },
      { kind: 'member', key: 'member:gmem_e:e.md', path: 'e.md', memberId: 'gmem_e', memberName: 'E', hostId: '', botId: 'b' },
      { kind: 'unknown', key: 'group:x.md', path: 'x.md' },
      null,
      { kind: 'group', key: 'group:', path: '' },
      groupTab('notes/plan.md'),
      groupTab(longPath),
    ]
    const sanitized = sanitizeGroupFileTabs(raw, 'member:gmem_b:b.md')
    expect(sanitized.open).toEqual([
      groupTab('notes/plan.md'),
      memberTab('gmem_a', 'x', { memberName: 'A', hostId: 'h', botId: 'b' }),
      memberTab('gmem_b', 'b.md', { memberName: 'N'.repeat(MAX_WORKSPACE_NAME_LENGTH) }),
    ])
    expect(sanitized.activeKey).toBe('member:gmem_b:b.md')
    expect(sanitizeGroupFileTabs(raw, 'group:wrong.md').activeKey).toBeNull()
    expect(sanitizeGroupFileTabs('not-an-array', 42)).toEqual({ open: [], activeKey: null })

    const many = Array.from({ length: MAX_WORKSPACE_FILE_TABS + 5 }, (_, index) => groupTab(`f${String(index)}.md`))
    const capped = sanitizeGroupFileTabs(many, `group:f${String(MAX_WORKSPACE_FILE_TABS)}.md`)
    expect(capped.open).toHaveLength(MAX_WORKSPACE_FILE_TABS)
    expect(capped.open[0]).toEqual(groupTab('f0.md'))
    expect(capped.open.at(-1)).toEqual(groupTab(`f${String(MAX_WORKSPACE_FILE_TABS - 1)}.md`))
    expect(capped.activeKey).toBeNull()
    expect(sanitizeGroupFileTabs(many, `group:f${String(MAX_WORKSPACE_FILE_TABS - 1)}.md`).activeKey)
      .toBe(`group:f${String(MAX_WORKSPACE_FILE_TABS - 1)}.md`)
  })

  it('validates bot tabs: paths, dedupe, cap and active membership', () => {
    expect(sanitizeBotFileTabs(['a.md', '', 12, 'a.md', 'b.md'], 'a.md')).toEqual({
      open: ['a.md', 'b.md'],
      active: 'a.md',
    })
    expect(sanitizeBotFileTabs(['a.md'], 'missing.md').active).toBeNull()
    expect(sanitizeBotFileTabs(['x'.repeat(MAX_WORKSPACE_PATH_LENGTH + 1)], 'x')).toEqual({
      open: [],
      active: null,
    })
    const many = Array.from({ length: MAX_WORKSPACE_FILE_TABS + 3 }, (_, index) => `${String(index)}.md`)
    const capped = sanitizeBotFileTabs(many, '3.md')
    expect(capped.open).toHaveLength(MAX_WORKSPACE_FILE_TABS)
    expect(capped.active).toBe('3.md')
    expect(sanitizeBotFileTabs(many, `${String(MAX_WORKSPACE_FILE_TABS)}.md`).active).toBeNull()
  })
})

describe('bot-workspace-state LRU and removal', () => {
  it('caps spaces at 50 by updatedAt and refreshes an entry when rewritten', () => {
    const storage = createStorage()
    for (let index = 0; index < MAX_WORKSPACE_STATES + 1; index += 1) {
      writeGroupWorkspaceState(`grp_${String(index)}`, {
        fileTabs: { open: [groupTab(`${String(index)}.md`)], activeKey: null },
        sidePanel: 'items',
      }, { storage, now: 1000 + index })
    }
    expect(readGroupWorkspaceState('grp_0', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(readGroupWorkspaceState('grp_1', { storage }).fileTabs.open).toHaveLength(1)
    expect(readGroupWorkspaceState(`grp_${String(MAX_WORKSPACE_STATES)}`, { storage }).fileTabs.open)
      .toHaveLength(1)
    const stored = JSON.parse(storage.data.get(BOT_WORKSPACE_STATE_STORAGE_KEY) ?? '{}') as {
      spaces: Record<string, unknown>
    }
    expect(Object.keys(stored.spaces)).toHaveLength(MAX_WORKSPACE_STATES)

    // Rewriting the oldest remaining space refreshes its LRU position.
    writeGroupWorkspaceState('grp_1', {
      fileTabs: { open: [], activeKey: null },
      sidePanel: 'files',
    }, { storage, now: 5000 })
    writeGroupWorkspaceState('grp_new', {
      fileTabs: { open: [], activeKey: null },
      sidePanel: 'files',
    }, { storage, now: 5001 })
    expect(readGroupWorkspaceState('grp_1', { storage }).sidePanel).toBe('files')
    expect(readGroupWorkspaceState('grp_2', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(readGroupWorkspaceState('grp_3', { storage }).fileTabs.open).toHaveLength(1)
    expect(readGroupWorkspaceState('grp_new', { storage }).sidePanel).toBe('files')
  })

  it('ignores entries beyond the global cap when reading a hand-written document', () => {
    const spaces: Record<string, unknown> = {}
    for (let index = 0; index < MAX_WORKSPACE_STATES + 10; index += 1) {
      spaces[groupWorkspaceStateKey(`grp_${String(index)}`)] = {
        fileTabs: { open: [groupTab('a.md')], activeKey: null },
        sidePanel: 'items',
        updatedAt: index,
      }
    }
    const storage = createStorage({ [BOT_WORKSPACE_STATE_STORAGE_KEY]: rawDoc(spaces) })
    expect(readGroupWorkspaceState('grp_0', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(readGroupWorkspaceState('grp_9', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(readGroupWorkspaceState('grp_10', { storage }).fileTabs.open).toHaveLength(1)
  })

  it('removes one space without touching others and clears storage when empty', () => {
    const storage = createStorage()
    writeGroupWorkspaceState('grp_1', emptyGroupWorkspaceState(), { storage })
    writeBotWorkspaceState('hst', 'bot', emptyBotWorkspaceState(), { storage })
    removeGroupWorkspaceState('grp_1', { storage })
    expect(readGroupWorkspaceState('grp_1', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(readBotWorkspaceState('hst', 'bot', { storage }).fileTabs).toEqual({ open: [], active: null })
    expect(storage.data.has(BOT_WORKSPACE_STATE_STORAGE_KEY)).toBe(true)

    removeBotWorkspaceState('hst', 'bot', { storage })
    expect(storage.data.has(BOT_WORKSPACE_STATE_STORAGE_KEY)).toBe(false)
    expect(() => removeBotWorkspaceState('hst', 'missing', { storage })).not.toThrow()
  })

  it('clears a corrupt stored document on removal', () => {
    const storage = createStorage({ [BOT_WORKSPACE_STATE_STORAGE_KEY]: '{bad json' })
    removeGroupWorkspaceState('grp_1', { storage })
    expect(storage.data.has(BOT_WORKSPACE_STATE_STORAGE_KEY)).toBe(false)
    expect(readGroupWorkspaceState('grp_1', { storage })).toEqual(emptyGroupWorkspaceState())
  })

  it('supports storages without removeItem', () => {
    const data = new Map<string, string>()
    const storage: WorkspaceStateStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => { data.set(key, value) },
    }
    writeBotWorkspaceState('hst', 'bot', emptyBotWorkspaceState(), { storage })
    removeBotWorkspaceState('hst', 'bot', { storage })
    expect(readBotWorkspaceState('hst', 'bot', { storage })).toEqual(emptyBotWorkspaceState())
    expect(JSON.parse(data.get(BOT_WORKSPACE_STATE_STORAGE_KEY) ?? '{}')).toEqual({
      version: 1,
      spaces: {},
    })
  })
})

describe('bot-workspace-state storage failures', () => {
  it('degrades silently to an in-memory mirror when storage throws', () => {
    const storage: WorkspaceStateStorage = {
      getItem: vi.fn(() => { throw new Error('storage disabled') }),
      setItem: vi.fn(() => { throw new Error('QuotaExceededError') }),
      removeItem: vi.fn(() => { throw new Error('storage disabled') }),
    }
    const state = {
      fileTabs: { open: [groupTab('notes/plan.md')], activeKey: 'group:notes/plan.md' },
      sidePanel: 'files' as const,
    }
    expect(readGroupWorkspaceState('grp_1', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(() => writeGroupWorkspaceState('grp_1', state, { storage, now: 7 })).not.toThrow()
    expect(readGroupWorkspaceState('grp_1', { storage })).toEqual(state)
    expect(readGroupWorkspaceState('grp_2', { storage })).toEqual(emptyGroupWorkspaceState())
    expect(() => removeGroupWorkspaceState('grp_1', { storage })).not.toThrow()
    expect(readGroupWorkspaceState('grp_1', { storage })).toEqual(emptyGroupWorkspaceState())
  })

  it('keeps the newest write in memory when only setItem fails', () => {
    const data = new Map<string, string>()
    let failWrites = false
    const storage: WorkspaceStateStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        if (failWrites) throw new Error('QuotaExceededError')
        data.set(key, value)
      },
      removeItem: (key) => { data.delete(key) },
    }
    writeGroupWorkspaceState('grp_1', {
      fileTabs: { open: [groupTab('old.md')], activeKey: null },
      sidePanel: 'items',
    }, { storage, now: 1 })
    failWrites = true
    const nextState = {
      fileTabs: { open: [groupTab('new.md')], activeKey: 'group:new.md' },
      sidePanel: 'files' as const,
    }
    expect(() => writeGroupWorkspaceState('grp_1', nextState, { storage, now: 2 })).not.toThrow()
    expect(readGroupWorkspaceState('grp_1', { storage })).toEqual(nextState)
    expect(readBotWorkspaceState('hst', 'bot', { storage })).toEqual(emptyBotWorkspaceState())
  })

  it('works without any storage object (memory only)', () => {
    const state = {
      fileTabs: { open: ['notes/plan.md'], active: 'notes/plan.md' },
      sidePanel: 'activity' as const,
    }
    writeBotWorkspaceState('hst_mem', 'bot_mem', state, { storage: null, now: 1 })
    expect(readBotWorkspaceState('hst_mem', 'bot_mem', { storage: null })).toEqual(state)
    removeBotWorkspaceState('hst_mem', 'bot_mem', { storage: null })
    expect(readBotWorkspaceState('hst_mem', 'bot_mem', { storage: null })).toEqual(emptyBotWorkspaceState())
  })
})

describe('reconcileGroupFileTabs', () => {
  const members = [
    { id: 'gmem_nova', name: 'Nova', botHostId: 'hst_local', botId: 'bot_nova' },
    { id: 'gmem_patch', name: 'Patch Renamed', botHostId: 'hst_remote', botId: 'bot_patch' },
  ]

  it('keeps group tabs, drops removed members and refreshes surviving member tabs', () => {
    const tabs: GroupFileTab[] = [
      groupTab('notes/plan.md'),
      memberTab('gmem_nova', 'nova.md', { memberName: 'Old Nova', hostId: 'hst_old', botId: 'bot_old' }),
      memberTab('gmem_gone', 'gone.md'),
      memberTab('gmem_patch', 'patch.md', { memberName: 'Patch' }),
    ]
    const result = reconcileGroupFileTabs(tabs, 'group:notes/plan.md', members)
    expect(result.changed).toBe(true)
    expect(result.open).toEqual([
      groupTab('notes/plan.md'),
      memberTab('gmem_nova', 'nova.md', { memberName: 'Nova', hostId: 'hst_local', botId: 'bot_nova' }),
      memberTab('gmem_patch', 'patch.md', {
        memberName: 'Patch Renamed', hostId: 'hst_remote', botId: 'bot_patch',
      }),
    ])
    expect(result.activeKey).toBe('group:notes/plan.md')
  })

  it('returns changed false when nothing changed', () => {
    const tabs: GroupFileTab[] = [
      groupTab('a.md'),
      memberTab('gmem_nova', 'b.md', {
        memberName: 'Nova', hostId: 'hst_local', botId: 'bot_nova',
      }),
    ]
    const result = reconcileGroupFileTabs(tabs, 'member:gmem_nova:b.md', members)
    expect(result.changed).toBe(false)
    expect(result.open).toEqual(tabs)
    expect(result.open[0]).toBe(tabs[0])
    expect(result.open[1]).toBe(tabs[1])
    expect(result.activeKey).toBe('member:gmem_nova:b.md')
  })

  it('moves a dropped active tab to the next surviving tab, else the previous, else Chat', () => {
    const tabs: GroupFileTab[] = [
      groupTab('a.md'),
      memberTab('gmem_gone_1', 'x.md'),
      groupTab('b.md'),
      memberTab('gmem_gone_2', 'y.md'),
    ]
    expect(reconcileGroupFileTabs(tabs, 'member:gmem_gone_1:x.md', members).activeKey)
      .toBe('group:b.md')
    expect(reconcileGroupFileTabs(tabs, 'member:gmem_gone_2:y.md', members).activeKey)
      .toBe('group:b.md')
    const onlyRemoved = reconcileGroupFileTabs([memberTab('gmem_gone_1', 'x.md')], 'member:gmem_gone_1:x.md', members)
    expect(onlyRemoved.activeKey).toBeNull()
    expect(onlyRemoved.open).toEqual([])
  })

  it('skips consecutive dropped tabs when choosing the replacement', () => {
    const tabs: GroupFileTab[] = [
      groupTab('a.md'),
      memberTab('gmem_gone_1', 'x.md'),
      memberTab('gmem_gone_2', 'y.md'),
      groupTab('b.md'),
    ]
    const result = reconcileGroupFileTabs(tabs, 'member:gmem_gone_1:x.md', members)
    expect(result.activeKey).toBe('group:b.md')
  })

  it('clears an active key that is not present in the tabs', () => {
    const result = reconcileGroupFileTabs([groupTab('a.md')], 'group:missing.md', members)
    expect(result.activeKey).toBeNull()
    expect(result.changed).toBe(true)
    expect(reconcileGroupFileTabs([], null, members)).toEqual({
      open: [],
      activeKey: null,
      changed: false,
    })
  })

  it('clamps refreshed member names', () => {
    const longName = 'N'.repeat(MAX_WORKSPACE_NAME_LENGTH + 5)
    const result = reconcileGroupFileTabs(
      [memberTab('gmem_nova', 'a.md')],
      'member:gmem_nova:a.md',
      [{ id: 'gmem_nova', name: longName, botHostId: 'h', botId: 'b' }],
    )
    expect(result.open[0]).toMatchObject({
      kind: 'member',
      memberName: 'N'.repeat(MAX_WORKSPACE_NAME_LENGTH),
    })
  })
})
