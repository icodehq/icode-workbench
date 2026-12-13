import { describe, expect, it } from 'vitest'

import type { ChatCommand } from '../../client/types/chat'
import {
  buildCommandPickerItems,
  commandScopeLabel,
  preferredCommandPickerIndex,
  skillSigilFor,
} from './command-picker'

const commands: ChatCommand[] = [
  { name: 'review', description: 'Review the current changes', kind: 'command' },
  { name: 'clear', description: 'Clear the conversation', kind: 'command' },
  { name: 'compact', description: 'Summarize the conversation', kind: 'command' },
]

const skills: ChatCommand[] = [
  {
    name: 'deploy',
    description: 'Deploy the app',
    kind: 'skill',
    path: '/repo/.codex/skills/deploy/SKILL.md',
    scope: 'repo',
  },
  { name: 'review', description: 'Review a pull request', kind: 'skill', scope: 'home' },
]

describe('command picker', () => {
  it('uses the agent-native skill sigil', () => {
    expect(skillSigilFor('codex')).toBe('$')
    expect(skillSigilFor('claude')).toBe('/')
    expect(skillSigilFor(null)).toBe('/')
  })

  it('ranks exact names before prefixes, contains, subsequences, and descriptions', () => {
    const items = buildCommandPickerItems(
      [
        { name: 'deploy', description: 'Ship it', kind: 'command' },
        { name: 'redeploy', description: 'Ship again', kind: 'command' },
        { name: 'predeploy-check', description: 'Ship check', kind: 'command' },
        { name: 'prepare-deploy', description: 'deploy helper', kind: 'command' },
        { name: 'other', description: 'use deploy for this', kind: 'command' },
      ],
      'deploy',
      { trigger: '/', skillSigil: '/' },
    )
    expect(items.map((item) => item.command.name)).toEqual([
      'deploy',
      'redeploy',
      'predeploy-check',
      'prepare-deploy',
      'other',
    ])
  })

  it('ranks aliases just below their matching tier', () => {
    const items = buildCommandPickerItems(
      [
        { name: 'usage', aliases: ['cost', 'stats'], kind: 'command' },
        { name: 'cost-report', kind: 'command' },
      ],
      'cost',
      { trigger: '/', skillSigil: '/' },
    )
    expect(items.map((item) => item.command.name)).toEqual(['usage', 'cost-report'])
  })

  it('renders commands before skills and keeps adapter order without a query', () => {
    const items = buildCommandPickerItems([...commands, ...skills], '', {
      trigger: '/',
      skillSigil: '$',
    })
    expect(items.map((item) => item.command.name)).toEqual([
      'review',
      'clear',
      'compact',
      'deploy',
      'review',
    ])
    expect(items.map((item) => item.section)).toEqual([
      'commands',
      'commands',
      'commands',
      'skills',
      'skills',
    ])
    expect(items.find((item) => item.command.name === 'deploy')?.token).toBe('$deploy')
  })

  it('opens skills alone on the Codex sigil', () => {
    const items = buildCommandPickerItems([...commands, ...skills], '', {
      trigger: '$',
      skillSigil: '$',
    })
    expect(items.every((item) => item.section === 'skills')).toBe(true)
    expect(items.map((item) => item.token)).toEqual(['$deploy', '$review'])
  })

  it('annotates a command name that is also a skill on a shared sigil', () => {
    const items = buildCommandPickerItems(
      [
        { name: 'review', description: 'Review changes', kind: 'command' },
        { name: 'review', description: 'Review a PR', kind: 'skill' },
      ],
      '',
      { trigger: '/', skillSigil: '/' },
    )
    expect(items).toHaveLength(1)
    expect(items[0]?.annotation).toBe('Also a skill name - agent decides')
  })

  it('keeps a namesake skill when the sigils differ', () => {
    const items = buildCommandPickerItems(
      [
        { name: 'review', kind: 'command' },
        { name: 'review', kind: 'skill', path: '/repo/review/SKILL.md' },
      ],
      '',
      { trigger: '/', skillSigil: '$' },
    )
    expect(items.map((item) => item.token)).toEqual(['/review', '$review'])
  })

  it('prefers an exact skill over a fuzzy command', () => {
    const items = buildCommandPickerItems(
      [
        { name: 'review-changes', kind: 'command' },
        { name: 'review', kind: 'skill', path: '/repo/review/SKILL.md', scope: 'repo' },
      ],
      'review',
      { trigger: '/', skillSigil: '/' },
    )
    expect(preferredCommandPickerIndex(items, 'review')).toBe(1)
  })

  it('labels skill scopes and keeps unknown scopes readable', () => {
    expect(commandScopeLabel('repo')).toBe('Project')
    expect(commandScopeLabel('home')).toBe('Personal')
    expect(commandScopeLabel('bundled')).toBe('Built-in')
    expect(commandScopeLabel('plugin')).toBe('Plugin')
    expect(commandScopeLabel('workspace')).toBe('workspace')
    expect(commandScopeLabel(undefined)).toBeUndefined()
  })
})
