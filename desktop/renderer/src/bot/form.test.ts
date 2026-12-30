import { describe, expect, it } from 'vitest'
import type { Harness } from '@shared/client/types/harness'
import type { Provider } from '@shared/client/types/provider'
import {
  defaultBotProviderId,
  defaultPermissionMode,
  joinWorkspacePath,
  modelOptionsFor,
  permissionModesFor,
  providerMatchesHarness,
  resetModelForHarness,
  slugifyBotName,
  suggestedBotId,
  supportsInstructions,
} from './form'

function harness(overrides: Partial<Harness> = {}): Harness {
  return {
    id: 'claude',
    label: 'Claude Code',
    group: 'claude',
    status: 'available',
    capabilities: {
      hook: true,
      program: true,
      title: true,
      plugin: true,
      chat: true,
      chatPermissionModes: ['ask', 'accept-edits', 'auto', 'full-access'],
      chatInstructions: true,
    },
    ...overrides,
  }
}

function provider(id: string, model: string, harnessId = 'claude'): Provider {
  return {
    id,
    harness: harnessId,
    name: id,
    baseUrl: 'https://example.invalid',
    model,
    authStyle: '',
    hasKey: true,
  }
}

describe('Bot form helpers', () => {
  it('uses the harness permission modes and mirrors the full-access fallback', () => {
    expect(permissionModesFor(harness())).toEqual(['ask', 'accept-edits', 'auto', 'full-access'])
    expect(permissionModesFor(harness({
      capabilities: {
        hook: false, program: false, title: false, plugin: false, chat: true,
        chatPermissionModes: ['ask', 'auto', 'auto'],
      },
    }))).toEqual(['ask', 'auto'])
    expect(permissionModesFor(harness({
      capabilities: {
        hook: false, program: false, title: false, plugin: false, chat: true,
        chatPermissionModes: [],
      },
    }))).toEqual(['full-access'])
    expect(defaultPermissionMode(harness())).toBe('ask')
    expect(defaultPermissionMode(harness({
      capabilities: {
        hook: false, program: false, title: false, plugin: false, chat: true,
        chatPermissionModes: ['auto', 'full-access'],
      },
    }))).toBe('auto')
  })

  it('reads instruction support only from the capability flag', () => {
    expect(supportsInstructions(harness())).toBe(true)
    expect(supportsInstructions(harness({
      capabilities: { hook: false, program: false, title: false, plugin: false, chat: true },
    }))).toBe(false)
    expect(supportsInstructions(undefined)).toBe(false)
  })

  it('builds model options from real providers plus a custom current value', () => {
    const providers = [
      provider('p1', 'claude-sonnet-4-5'),
      provider('p2', 'claude-sonnet-4-5'),
      provider('p3', 'claude-opus-4-1'),
      provider('p4', 'gpt-5', 'codex'),
    ]
    expect(modelOptionsFor(providers, 'claude')).toEqual(['claude-sonnet-4-5', 'claude-opus-4-1'])
    expect(modelOptionsFor(providers, 'claude', 'custom-model')).toEqual([
      'claude-sonnet-4-5', 'claude-opus-4-1', 'custom-model',
    ])
    expect(modelOptionsFor(providers, 'codex')).toEqual(['gpt-5'])
  })

  it('resets a model on harness switch unless the new harness offers it', () => {
    const providers = [
      provider('p1', 'claude-sonnet-4-5'),
      provider('p2', 'gemini-3-pro', 'antigravity'),
    ]
    expect(resetModelForHarness(providers, 'antigravity', 'claude-sonnet-4-5')).toBe('')
    expect(resetModelForHarness(providers, 'antigravity', 'gemini-3-pro')).toBe('gemini-3-pro')
    expect(resetModelForHarness(providers, 'antigravity', '')).toBe('')
    expect(providerMatchesHarness(providers, 'antigravity', '')).toBe(true)
    expect(providerMatchesHarness(providers, 'antigravity', 'p2')).toBe(true)
    expect(providerMatchesHarness(providers, 'antigravity', 'p1')).toBe(false)
  })

  it('defaults the provider from the remembered preference only when it matches', () => {
    const providers = [provider('prov_claude', 'm1'), provider('prov_codex', 'm2', 'codex')]
    window.localStorage.removeItem('icode.web.provider.default')
    expect(defaultBotProviderId(providers, 'claude')).toBe('')
    window.localStorage.setItem('icode.web.provider.default', JSON.stringify({ claude: 'prov_codex' }))
    expect(defaultBotProviderId(providers, 'claude')).toBe('')
    window.localStorage.setItem('icode.web.provider.default', JSON.stringify({ claude: 'prov_claude' }))
    expect(defaultBotProviderId(providers, 'claude')).toBe('prov_claude')
    window.localStorage.removeItem('icode.web.provider.default')
  })

  it('mirrors host slugging, unique IDs, and OS path joining', () => {
    expect(slugifyBotName('Nova')).toBe('nova')
    expect(slugifyBotName('Release Bot!')).toBe('release_bot')
    expect(slugifyBotName('  ')).toBe('bot')
    expect(slugifyBotName('中文')).toBe('bot')
    expect(slugifyBotName('a'.repeat(40))).toBe('a'.repeat(32))
    expect(suggestedBotId('Nova', ['bot_nova'])).toBe('bot_nova_2')
    expect(suggestedBotId('Nova', ['bot_nova', 'bot_nova_2'])).toBe('bot_nova_3')
    expect(joinWorkspacePath('/data/bots/', 'bot_nova')).toBe('/data/bots/bot_nova')
    expect(joinWorkspacePath('C:\\Users\\me\\bots', 'bot_nova')).toBe('C:\\Users\\me\\bots\\bot_nova')
    expect(joinWorkspacePath('', 'bot_nova')).toBe('')
  })
})
