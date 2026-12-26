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
const remoteHost = host('hst_remote', 'Studio Mac')
const entries = [
  entry(localHost, bot('bot_nova', 'Nova', 'Coordinator')),
  entry(localHost, bot('bot_dup', 'nova', 'Assistant')),
  entry(remoteHost, bot('bot_scribe', 'Scribe', 'Writer')),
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
      hosts: [localHost, remoteHost],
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
  const input = document.querySelector<HTMLInputElement>('input[placeholder="e.g. Release room"]')
  if (input === null) throw new Error('name input missing')
  return input
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function checkboxes(): HTMLInputElement[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
}

function submitButton(): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.trim() === 'Create group')
}

describe('NewGroupDialog', () => {
  beforeEach(() => {
    groupsApi.createBotGroup.mockReset()
  })

  it('validates name, room-host membership and distinct names before creating', async () => {
    await renderDialog()
    expect(submitButton()?.disabled).toBe(true)

    await act(async () => { setInputValue(nameInput(), 'Release room') })
    await act(async () => { checkboxes()[2]?.click() }) // remote bot only
    expect(document.body.textContent).toContain('Select at least one bot on Ubuntu WSL.')
    expect(submitButton()?.disabled).toBe(true)

    await act(async () => { checkboxes()[2]?.click() })
    await act(async () => { checkboxes()[0]?.click(); checkboxes()[1]?.click() }) // duplicate names Nova/nova
    expect(document.body.textContent).toContain('Bot names must be distinct in a room.')
    expect(submitButton()?.disabled).toBe(true)
  })

  it('creates the room with the selected room computer and members', async () => {
    const created = { id: 'grp_1', name: 'Release room' } as BotGroup
    groupsApi.createBotGroup.mockResolvedValue({ group: created })
    const { onCreated } = await renderDialog()
    await act(async () => { setInputValue(nameInput(), '  Release room  ') })
    await act(async () => { checkboxes()[0]?.click(); checkboxes()[2]?.click() })
    expect(submitButton()?.disabled).toBe(false)
    await act(async () => { submitButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(groupsApi.createBotGroup).toHaveBeenCalledWith('hst_local', {
      name: 'Release room',
      members: [
        { hostId: 'hst_local', botId: 'bot_nova' },
        { hostId: 'hst_remote', botId: 'bot_scribe' },
      ],
    })
    expect(onCreated).toHaveBeenCalledWith(created)
  })

  it('shows the API error and keeps the dialog open on failure', async () => {
    groupsApi.createBotGroup.mockRejectedValue(new Error('A room named Release room already exists.'))
    const { onCreated } = await renderDialog()
    await act(async () => { setInputValue(nameInput(), 'Release room') })
    await act(async () => { checkboxes()[0]?.click() })
    await act(async () => { submitButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(document.body.textContent).toContain('A room named Release room already exists.')
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('explains when no computers are online', async () => {
    await renderDialog({ hosts: [{ ...localHost, online: false }], entries: [] })
    expect(document.body.textContent).toContain('No computers are online. Connect a host to create a group chat.')
    expect(submitButton()?.disabled).toBe(true)
  })
})
