import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '@shared/client/types/bot'
import type { BotGroup } from '@shared/client/types/group'
import type { Host } from '@shared/client/types/host'
import type { BotEntry } from './use-bot-directory'

const groupsApi = vi.hoisted(() => ({ createBotGroup: vi.fn() }))
vi.mock('@shared/client/api/groups', () => groupsApi)

import { NewGroupDialog } from './NewGroupDialog'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function host(id: string, name: string, online = true): Host {
  return { id, name, online, platform: 'linux', arch: 'x64', version: '1', revoked: false, lastSeenAt: null }
}

function bot(id: string, name: string, role: string): Bot {
  return {
    id, name, role, avatarShape: 'orb', avatarColor: 'ink', harness: 'codex', providerId: '',
    permissionMode: 'ask', model: '', instructions: '', workspacePath: `/w/${id}`, workspaceManaged: true,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  }
}

function entry(h: Host, b: Bot): BotEntry {
  return { key: `${h.id}:${b.id}`, host: h, bot: b, chats: [], workers: [] }
}

const localHost = host('hst_local', 'Ubuntu WSL')
const macHost = host('hst_mac', 'Studio Mac')
const linuxHost = host('hst_linux', 'Linux Box')
const entries = [
  entry(localHost, bot('bot_nova', 'Nova', 'Coordinator')),
  entry(localHost, bot('bot_nova_dup', 'nova', 'Assistant')),
  entry(localHost, bot('bot_forge', 'Forge', 'Builder')),
  entry(macHost, bot('bot_scribe', 'Scribe', 'Writer')),
  entry(linuxHost, bot('bot_patch', 'Patch', 'Maintainer')),
]

async function renderDialog(overrides: Partial<Parameters<typeof NewGroupDialog>[0]> = {}) {
  const onCreated = vi.fn()
  const onClose = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(NewGroupDialog, {
      open: true,
      hosts: [localHost, macHost, linuxHost],
      entries,
      localHostId: 'hst_local',
      onClose,
      onCreated,
      ...overrides,
    }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
  return { onCreated, onClose }
}

function nameInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Name your group"]')
  if (input === null) throw new Error('name input missing')
  return input
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function checkbox(key: string): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(`input[data-bot-key="${key}"]`)
  if (input === null) throw new Error(`checkbox missing: ${key}`)
  return input
}

function coordinatorButton(value: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(`button[data-coordinator-bot="${value}"]`)
  if (button === null) throw new Error(`coordinator option missing: ${value}`)
  return button
}

function submitButton(): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.trim() === 'Create group')
}

describe('NewGroupDialog', () => {
  beforeEach(() => {
    groupsApi.createBotGroup.mockReset()
  })

  it('requires two bots and a name, suggests a name, and shows validation reasons', async () => {
    await renderDialog()
    expect(document.body.textContent).toContain('New group')
    expect(submitButton()?.disabled).toBe(true)
    expect(document.body.textContent).toContain('Pick 2 or more bots')

    await act(async () => { checkbox('hst_mac:bot_scribe').click() })
    expect(submitButton()?.disabled).toBe(true)
    expect(document.body.textContent).toContain('Pick 2 or more bots')

    await act(async () => { checkbox('hst_local:bot_nova').click() })
    expect(document.body.textContent).toContain('Scribe & Nova')
    expect(document.body.textContent).toContain('Name the group')
    expect(submitButton()?.disabled).toBe(true)

    // Tab accepts the quiet suggestion; typing still owns the field.
    await act(async () => {
      nameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(nameInput().value).toBe('Scribe & Nova')
    expect(submitButton()?.disabled).toBe(false)
    expect(document.body.textContent).toContain('2 members · Replies: Nova')

    // Duplicate names (case-insensitive, trimmed) block creation.
    await act(async () => { checkbox('hst_local:bot_nova_dup').click() })
    expect(document.body.textContent).toContain('Bot names must be distinct in a room.')
    expect(submitButton()?.disabled).toBe(true)
  })

  it('ignores room-host membership when every picked bot lives on another computer', async () => {
    const created = { id: 'grp_1', name: 'Studio room' } as BotGroup
    groupsApi.createBotGroup.mockResolvedValue({ group: created })
    const { onCreated } = await renderDialog({
      entries: [
        entry(macHost, bot('bot_scribe', 'Scribe', 'Writer')),
        entry(macHost, bot('bot_patch', 'Patch', 'Maintainer')),
      ],
    })
    await act(async () => { setInputValue(nameInput(), 'Studio room') })
    await act(async () => { checkbox('hst_mac:bot_scribe').click() })
    await act(async () => { checkbox('hst_mac:bot_patch').click() })
    expect(document.body.textContent).not.toContain('at least one bot on')
    expect(document.body.textContent).toContain('Shared workspace on Studio Mac')
    expect(submitButton()?.disabled).toBe(false)
    await act(async () => { submitButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(groupsApi.createBotGroup).toHaveBeenCalledWith('hst_mac', {
      name: 'Studio room',
      members: [
        { hostId: 'hst_mac', botId: 'bot_scribe' },
        { hostId: 'hst_mac', botId: 'bot_patch' },
      ],
      replyMode: { kind: 'bot', botId: 'bot_scribe' },
    })
    expect(onCreated).toHaveBeenCalledWith(created)
  })

  it('derives a cross-computer host and lets the user pick among selected hosts only', async () => {
    const created = { id: 'grp_2', name: 'Cross room' } as BotGroup
    groupsApi.createBotGroup.mockResolvedValue({ group: created })
    await renderDialog()
    await act(async () => { setInputValue(nameInput(), 'Cross room') })
    await act(async () => { checkbox('hst_mac:bot_scribe').click() })
    await act(async () => { checkbox('hst_linux:bot_patch').click() })
    const hostSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Shared workspace on"]')
    expect(hostSelect).not.toBeNull()
    expect(Array.from(hostSelect?.options ?? []).map((option) => option.value))
      .toEqual(['hst_mac', 'hst_linux'])
    expect(hostSelect?.value).toBe('hst_mac')

    // When a local bot is picked, a cross-computer room lives on the local computer.
    await act(async () => { checkbox('hst_local:bot_forge').click() })
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Shared workspace on"]')?.value)
      .toBe('hst_local')
    await act(async () => { checkbox('hst_local:bot_forge').click() })
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Shared workspace on"]')?.value)
      .toBe('hst_mac')

    // The override only offers hosts present in the selection.
    await act(async () => {
      const select = document.querySelector<HTMLSelectElement>('select[aria-label="Shared workspace on"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
      setter?.call(select, 'hst_linux')
      select?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => { submitButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(groupsApi.createBotGroup).toHaveBeenCalledWith('hst_linux', expect.objectContaining({
      name: 'Cross room',
      members: [
        { hostId: 'hst_mac', botId: 'bot_scribe' },
        { hostId: 'hst_linux', botId: 'bot_patch' },
      ],
    }))
  })

  it('prefers a coordinator-role bot, allows another choice, and falls back when deselected', async () => {
    groupsApi.createBotGroup.mockResolvedValue({ group: { id: 'grp_3', name: 'Team' } as BotGroup })
    await renderDialog()
    await act(async () => { setInputValue(nameInput(), 'Team') })
    // Scribe is picked first, Nova (Coordinator role) second: Nova is suggested.
    await act(async () => { checkbox('hst_mac:bot_scribe').click() })
    await act(async () => { checkbox('hst_local:bot_nova').click() })
    expect(document.body.textContent).toContain('2 members · Replies: Nova')
    expect(coordinatorButton('bot_nova').getAttribute('aria-checked')).toBe('true')

    // Choosing the other member changes the coordinator.
    await act(async () => { coordinatorButton('bot_scribe').click() })
    expect(coordinatorButton('bot_scribe').getAttribute('aria-checked')).toBe('true')
    expect(document.body.textContent).toContain('2 members · Replies: Scribe')
    // Deselecting the chosen coordinator falls back to the remaining member.
    await act(async () => { checkbox('hst_mac:bot_scribe').click() })
    await act(async () => { checkbox('hst_linux:bot_patch').click() })
    expect(coordinatorButton('bot_nova').getAttribute('aria-checked')).toBe('true')
    expect(document.body.textContent).toContain('2 members · Replies: Nova')

    // "All bots" and "Only when mentioned" are valid explicit modes.
    await act(async () => { coordinatorButton('all').click() })
    expect(document.body.textContent).toContain('2 members · Replies: All bots')
    await act(async () => { submitButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(groupsApi.createBotGroup).toHaveBeenLastCalledWith('hst_local', expect.objectContaining({
      replyMode: { kind: 'all' },
    }))

    groupsApi.createBotGroup.mockClear()
    await act(async () => { coordinatorButton('mentions').click() })
    await act(async () => { submitButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(groupsApi.createBotGroup).toHaveBeenLastCalledWith('hst_local', expect.objectContaining({
      replyMode: { kind: 'mentions' },
    }))
  })

  it('filters members by name or role and reports no matches', async () => {
    await renderDialog()
    const filter = document.querySelector<HTMLInputElement>('input[aria-label="Filter bots"]')!
    await act(async () => { setInputValue(filter, 'writer') })
    expect(document.body.textContent).toContain('Scribe')
    expect(document.body.textContent).not.toContain('Forge')
    await act(async () => { setInputValue(filter, 'zzz') })
    expect(document.body.textContent).toContain('No matches')
  })

  it('shows the API error and keeps the dialog open on failure', async () => {
    groupsApi.createBotGroup.mockRejectedValue(new Error('A room named Team already exists.'))
    const { onCreated } = await renderDialog()
    await act(async () => { setInputValue(nameInput(), 'Team') })
    await act(async () => { checkbox('hst_local:bot_nova').click() })
    await act(async () => { checkbox('hst_mac:bot_scribe').click() })
    await act(async () => { submitButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(document.body.textContent).toContain('A room named Team already exists.')
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('explains when no computers are online', async () => {
    await renderDialog({ hosts: [{ ...localHost, online: false }], entries: [] })
    expect(document.body.textContent).toContain('No computers are online. Connect a host to create a group chat.')
    expect(submitButton()?.disabled).toBe(true)
  })
})
