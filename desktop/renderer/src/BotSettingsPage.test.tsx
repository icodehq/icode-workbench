import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import type { Bot } from '@shared/client/types/bot'
import type { Host } from '@shared/client/types/host'
import type { Provider } from '@shared/client/types/provider'
import type { Session } from '@shared/client/types/session'
import type { Harness } from '@shared/client/types/harness'

const api = vi.hoisted(() => ({
  listHarnesses: vi.fn(),
  listProviders: vi.fn(),
  updateBot: vi.fn(),
  startFreshBotChat: vi.fn(),
}))

vi.mock('@shared/client/api/harnesses', () => ({ listHarnesses: api.listHarnesses }))
vi.mock('@shared/client/api/providers', () => ({ listProviders: api.listProviders }))
vi.mock('@shared/client/api/bots', () => ({
  updateBot: api.updateBot,
  startFreshBotChat: api.startFreshBotChat,
}))
vi.mock('@shared/workbench/actions/FolderPicker', () => ({ FolderPicker: () => null }))

import { BotSettingsPage } from './BotSettingsPage'
import { setLocale } from './i18n'

let root: Root | null = null
let container: HTMLDivElement | null = null

const host: Host = {
  id: 'hst_1', name: 'Host', online: true, platform: 'linux', arch: 'amd64',
  version: 'test', revoked: false, lastSeenAt: null,
}

function harness(id: string, label: string, modes: string[], instructions = true): Harness {
  return {
    id, label, group: 'primary', status: 'available',
    capabilities: {
      hook: false, program: false, title: false, plugin: false, chat: true,
      chatPermissionModes: modes, chatInstructions: instructions,
    },
  }
}

const harnesses = [
  harness('claude', 'Claude Code', ['ask', 'accept-edits', 'auto', 'full-access']),
  harness('antigravity', 'Antigravity', ['ask', 'full-access']),
  harness('codex', 'Codex', ['ask', 'auto', 'full-access'], false),
]

function provider(id: string, name: string, harnessId: string, model: string): Provider {
  return {
    id, harness: harnessId, name, baseUrl: 'https://example.invalid',
    model, authStyle: '', hasKey: true,
  }
}

const providers = [
  provider('prov_claude', 'Claude provider', 'claude', 'claude-sonnet-4-5'),
  provider('prov_ant', 'Antigravity provider', 'antigravity', 'gemini-3-pro'),
]

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot_nova', name: 'Nova', role: 'Chief of Staff', avatarShape: 'orb', avatarColor: 'ink',
    harness: 'claude', providerId: '', permissionMode: 'ask', model: '', instructions: '',
    workspacePath: '/data/bots/bot_nova', workspaceManaged: true,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function makeHome(harnessId: string, overrides: Partial<Session> = {}): Session {
  return {
    id: 'ses_home', worktreeId: '', botId: 'bot_nova', botHome: true, archived: false,
    title: 'Nova', kind: 'chat', harness: harnessId, providerId: '', permissionMode: 'ask',
    state: 'live', exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

async function renderSettings(options: {
  bot?: Bot
  chats?: Session[]
  onUpdated?: (bot: Bot, session?: Session) => void
  onChatsChanged?: (hostId: string, botId: string, chats: Session[]) => void
} = {}) {
  const bot = options.bot ?? makeBot()
  const chats = options.chats ?? [makeHome('claude')]
  const onUpdated = options.onUpdated ?? vi.fn()
  const onChatsChanged = options.onChatsChanged ?? vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotSettingsPage, {
      host,
      bot,
      chats,
      workspaceRoot: '/data/bots',
      localHostId: 'hst_1',
      onOpenChat: vi.fn(),
      onUpdated,
      onChatsChanged,
      onRequestDelete: vi.fn(),
    }))
  })
  await flush()
  return { container, onUpdated, onChatsChanged, bot }
}

function selects(scope: ParentNode = document): HTMLSelectElement[] {
  return Array.from(scope.querySelectorAll<HTMLSelectElement>('select'))
}

async function selectOption(select: HTMLSelectElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function clickButton(text: string, scope: ParentNode = document): Promise<void> {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
    .find((entry) => entry.textContent?.trim() === text)
  if (button === undefined) throw new Error(`button not found: ${text}`)
  await act(async () => { button.click() })
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

beforeEach(() => {
  setLocale('en')
  window.localStorage.clear()
  api.listHarnesses.mockReset().mockResolvedValue({ harnesses, truncated: false })
  api.listProviders.mockReset().mockResolvedValue({ providers, truncated: false })
  api.updateBot.mockReset()
  api.startFreshBotChat.mockReset()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

describe('BotSettingsPage harness switching', () => {
  it('shows the active chat agent and confirms a harness switch before saving', async () => {
    const home = makeHome('claude')
    const nextHome = makeHome('antigravity', { id: 'ses_new' })
    const updatedBot = makeBot({ harness: 'antigravity' })
    api.updateBot.mockResolvedValue({ bot: updatedBot, session: nextHome })
    const { container: rootEl, onUpdated, onChatsChanged } = await renderSettings({ chats: [home] })

    expect(rootEl.textContent).toContain('Current chat agent: Claude Code')
    const harnessSelect = selects()[0]!
    await selectOption(harnessSelect, 'antigravity')
    expect(rootEl.textContent).toContain(
      'The current chat uses Claude Code. Saving will stop and archive it and start a new chat with Antigravity. Existing group chat seats keep their current agent.',
    )

    await clickButton('Save changes')
    const confirm = dialog()
    expect(confirm?.textContent).toContain('Switch agent to Antigravity?')
    expect(confirm?.textContent).toContain('Existing group chat seats keep their current agent.')
    expect(confirm?.textContent).toContain('does not inherit the old conversation context')
    expect(api.updateBot).not.toHaveBeenCalled()

    await clickButton('Cancel', confirm!)
    expect(dialog()).toBeNull()
    expect(api.updateBot).not.toHaveBeenCalled()
    expect(harnessSelect.value).toBe('antigravity')

    await clickButton('Save changes')
    await clickButton('Switch and start new chat', dialog()!)
    await flush()
    expect(api.updateBot).toHaveBeenCalledWith('hst_1', 'bot_nova', expect.objectContaining({
      harness: 'antigravity',
      permissionMode: 'ask',
      confirmHarnessSwitch: true,
    }))
    expect(dialog()).toBeNull()
    expect(onUpdated).toHaveBeenCalledWith(updatedBot, nextHome)
    expect(onChatsChanged).toHaveBeenCalledWith('hst_1', 'bot_nova', [nextHome])
    expect(rootEl.textContent).toContain('Saved. A new chat was started with Antigravity.')
  })

  it('shows switch errors in the dialog and keeps the form unchanged', async () => {
    api.updateBot.mockRejectedValue(new ApiError(409, 'session_starting', 'a chat is still starting'))
    const { onUpdated } = await renderSettings()
    await selectOption(selects()[0]!, 'antigravity')
    await clickButton('Save changes')
    await clickButton('Switch and start new chat', dialog()!)
    await flush()
    expect(dialog()?.textContent).toContain('a chat is still starting')
    expect(onUpdated).not.toHaveBeenCalled()
    expect(api.updateBot).toHaveBeenCalledTimes(1)
  })

  it('opens confirmation when the backend rejects a stale unconfirmed switch', async () => {
    api.updateBot
      .mockRejectedValueOnce(new ApiError(409, 'bot_harness_switch_required', 'active chat requires confirmation'))
      .mockResolvedValueOnce({ bot: makeBot({ harness: 'antigravity' }), session: makeHome('antigravity', { id: 'ses_new' }) })
    await renderSettings({ chats: [] })
    await selectOption(selects()[0]!, 'antigravity')
    await clickButton('Save changes')
    await flush()
    expect(api.updateBot).toHaveBeenCalledWith('hst_1', 'bot_nova', expect.not.objectContaining({ confirmHarnessSwitch: true }))
    expect(dialog()?.textContent).toContain('Switch agent to Antigravity?')
    await clickButton('Switch and start new chat', dialog()!)
    await flush()
    expect(api.updateBot).toHaveBeenLastCalledWith('hst_1', 'bot_nova', expect.objectContaining({ confirmHarnessSwitch: true }))
  })

  it('saves a harness switch directly when the bot has no chats', async () => {
    api.updateBot.mockResolvedValue({ bot: makeBot({ harness: 'antigravity' }) })
    const { onChatsChanged } = await renderSettings({ chats: [] })
    await selectOption(selects()[0]!, 'antigravity')
    await clickButton('Save changes')
    await flush()
    expect(dialog()).toBeNull()
    expect(api.updateBot).toHaveBeenCalledWith('hst_1', 'bot_nova', expect.objectContaining({ harness: 'antigravity' }))
    expect(api.updateBot.mock.calls[0]?.[2]?.confirmHarnessSwitch).toBeUndefined()
    expect(onChatsChanged).not.toHaveBeenCalled()
  })

  it('resets permission mode, model, and provider when choosing another harness', async () => {
    const bot = makeBot({
      harness: 'claude', providerId: 'prov_claude', permissionMode: 'accept-edits',
      model: 'claude-sonnet-4-5',
    })
    await renderSettings({ bot, chats: [makeHome('claude')] })
    const [harnessSelect, modeSelect, modelSelect, providerSelect] = selects()
    expect(modeSelect?.value).toBe('accept-edits')
    expect(modelSelect?.value).toBe('claude-sonnet-4-5')
    expect(providerSelect?.value).toBe('prov_claude')
    await selectOption(harnessSelect!, 'antigravity')
    expect(modeSelect?.value).toBe('ask')
    expect(modelSelect?.value).toBe('')
    expect(providerSelect?.value).toBe('')
  })

  it('blocks saving a stale provider until a matching provider or machine default is chosen', async () => {
    const bot = makeBot({ harness: 'antigravity', providerId: 'prov_claude' })
    api.updateBot.mockResolvedValue({ bot: makeBot({ harness: 'antigravity', providerId: '' }) })
    const { container: rootEl } = await renderSettings({ bot, chats: [makeHome('claude')] })
    expect(rootEl.textContent).toContain(
      'The current provider does not match Antigravity. Choose Machine default or a matching provider.',
    )
    const providerSelect = selects()[3]!
    expect(providerSelect.value).toBe('prov_claude')
    const nameInput = rootEl.querySelector<HTMLInputElement>('input')!
    await setInputValue(nameInput, 'Nova II')
    const saveButton = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((entry) => entry.textContent?.trim() === 'Save changes')!
    expect(saveButton.disabled).toBe(true)
    await selectOption(providerSelect, 'prov_ant')
    expect(saveButton.disabled).toBe(false)
    await clickButton('Save changes')
    await flush()
    expect(api.updateBot).toHaveBeenCalledWith('hst_1', 'bot_nova', expect.objectContaining({
      name: 'Nova II',
      providerId: 'prov_ant',
    }))
    expect(api.updateBot.mock.calls[0]?.[2]?.confirmHarnessSwitch).toBeUndefined()
  })

  it('shows the legacy mismatch banner and repairs with a fresh chat', async () => {
    const bot = makeBot({ harness: 'antigravity' })
    const home = makeHome('claude')
    const repaired = makeHome('antigravity', { id: 'ses_repaired' })
    api.startFreshBotChat.mockResolvedValue({ session: repaired, warnings: null })
    const { container: rootEl, onChatsChanged } = await renderSettings({ bot, chats: [home] })
    expect(rootEl.textContent).toContain(
      'This chat is still using Claude Code, but the Bot agent is set to Antigravity.',
    )
    expect(rootEl.textContent).toContain('Current chat agent: Claude Code')

    await clickButton('Start a new chat with Antigravity', rootEl)
    expect(dialog()?.textContent).toContain('Start a new chat with Antigravity?')
    await clickButton('Cancel', dialog()!)
    expect(api.startFreshBotChat).not.toHaveBeenCalled()

    await clickButton('Start a new chat with Antigravity', rootEl)
    await clickButton('Start new chat', dialog()!)
    await flush()
    expect(api.startFreshBotChat).toHaveBeenCalledWith('hst_1', 'bot_nova')
    expect(onChatsChanged).toHaveBeenCalledWith('hst_1', 'bot_nova', [repaired])
    expect(dialog()).toBeNull()
  })

  it('shows provider guidance when mismatch repair fails on a stale provider', async () => {
    const bot = makeBot({ harness: 'antigravity', providerId: 'prov_claude' })
    api.startFreshBotChat.mockRejectedValue(new ApiError(
      400, 'provider_invalid',
      'provider "prov_claude" does not match agent "antigravity"; choose a matching provider in Bot settings',
    ))
    const { container: rootEl, onChatsChanged } = await renderSettings({ bot, chats: [makeHome('claude')] })
    await clickButton('Start a new chat with Antigravity', rootEl)
    await clickButton('Start new chat', dialog()!)
    await flush()
    expect(dialog()?.textContent).toContain('does not match agent')
    expect(dialog()?.textContent).toContain('Bot settings')
    expect(onChatsChanged).not.toHaveBeenCalled()
  })
})
