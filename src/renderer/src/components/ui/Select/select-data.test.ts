import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import {
  filterSelectEntries,
  firstEnabledIndex,
  flattenRenderEntries,
  flattenSelectEntries,
  lastEnabledIndex,
  nextEnabledIndex,
  parseSelectChildren,
  toRenderEntries
} from './select-data'

function option(
  value: string,
  label: string,
  extra: Record<string, unknown> = {}
): React.ReactElement {
  return createElement('option', { value, ...extra }, label)
}

describe('parseSelectChildren', () => {
  it('reads options, labels, disabled state and data attributes', () => {
    const entries = parseSelectChildren([
      option('claude', 'Claude Code', { 'data-harness-state': 'available' }),
      option('shell', 'Shell', { disabled: true })
    ])
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({
      value: 'claude',
      text: 'Claude Code',
      disabled: false,
      data: { 'data-harness-state': 'available' }
    })
    expect(entries[1]).toMatchObject({ value: 'shell', disabled: true, data: {} })
  })

  it('falls back to the value when an option has no text', () => {
    const [entry] = parseSelectChildren([option('codex', '')])
    expect(entry).toMatchObject({ value: 'codex', text: 'codex' })
  })

  it('reads optgroups as groups of options', () => {
    const entries = parseSelectChildren([
      createElement(
        'optgroup',
        { label: 'Remote branches' },
        option('refs/remotes/origin/main', 'origin/main')
      ),
      option('refs/heads/main', 'main')
    ])
    expect(entries).toHaveLength(2)
    const group = entries[0]
    expect(group !== undefined && 'options' in group).toBe(true)
    expect(group).toMatchObject({ text: 'Remote branches' })
    if (group !== undefined && 'options' in group) {
      expect(group.options[0]).toMatchObject({ value: 'refs/remotes/origin/main' })
    }
  })
})

describe('filterSelectEntries', () => {
  const entries = parseSelectChildren([
    createElement('optgroup', { label: 'Local' }, option('main', 'main'), option('dev', 'dev')),
    createElement(
      'optgroup',
      { label: 'Remote' },
      option('origin/main', 'origin/main'),
      option('origin/release', 'origin/release')
    ),
    option('shell', 'Shell')
  ])

  it('keeps everything for an empty query', () => {
    expect(filterSelectEntries(entries, '   ')).toBe(entries)
  })

  it('matches text and value, case-insensitively', () => {
    const filtered = filterSelectEntries(entries, 'SHELL')
    expect(flattenSelectEntries(filtered).map((entry) => entry.value)).toEqual(['shell'])
  })

  it('filters within groups and drops empty groups', () => {
    const filtered = filterSelectEntries(entries, 'origin')
    expect(filtered).toHaveLength(1)
    const [group] = filtered
    if (group !== undefined && 'options' in group) {
      expect(group.options.map((entry) => entry.value)).toEqual([
        'origin/main',
        'origin/release'
      ])
    }
  })

  it('keeps every option when the group heading matches', () => {
    const filtered = filterSelectEntries(entries, 'remote')
    expect(filtered).toHaveLength(1)
    const [group] = filtered
    if (group !== undefined && 'options' in group) {
      expect(group.options).toHaveLength(2)
    }
  })
})

describe('render entries and keyboard order', () => {
  const entries = parseSelectChildren([
    option('first', 'First'),
    createElement('optgroup', { label: 'Group' }, option('second', 'Second'), option('third', 'Third'))
  ])

  it('numbers options across groups in display order', () => {
    const rendered = toRenderEntries(entries)
    expect(rendered.map((entry) => entry.kind)).toEqual(['option', 'group'])
    const flat = flattenRenderEntries(rendered)
    expect(flat.map((entry) => entry.value)).toEqual(['first', 'second', 'third'])
    const group = rendered[1]
    if (group !== undefined && group.kind === 'group') {
      expect(group.options.map(({ index }) => index)).toEqual([1, 2])
    }
  })

  it('skips disabled options and clamps at the ends', () => {
    const options = flattenSelectEntries(
      parseSelectChildren([
        option('a', 'A'),
        option('b', 'B', { disabled: true }),
        option('c', 'C')
      ])
    )
    expect(firstEnabledIndex(options)).toBe(0)
    expect(lastEnabledIndex(options)).toBe(2)
    expect(nextEnabledIndex(options, 0, 1)).toBe(2)
    expect(nextEnabledIndex(options, 2, 1)).toBe(2)
    expect(nextEnabledIndex(options, 2, -1)).toBe(0)
    expect(nextEnabledIndex(options, -1, 1)).toBe(0)
  })

  it('returns -1 when every option is disabled', () => {
    const options = flattenSelectEntries(
      parseSelectChildren([option('a', 'A', { disabled: true })])
    )
    expect(firstEnabledIndex(options)).toBe(-1)
    expect(lastEnabledIndex(options)).toBe(-1)
    expect(nextEnabledIndex(options, -1, 1)).toBe(-1)
  })
})
