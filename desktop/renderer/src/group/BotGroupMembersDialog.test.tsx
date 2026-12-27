import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '@shared/client/types/bot'
import type { BotGroup } from '@shared/client/types/group'
import type { Host } from '@shared/client/types/host'
import type { BotEntry } from '../use-bot-directory'

const groupsApi = vi.hoisted(() => ({
  addBotGroupMember: vi.fn(),
  removeBotGroupMember: vi.fn(),
  updateBotGroup: vi.fn(),
}))
vi.mock('@shared/client/api/groups', () => groupsApi)

import { BotGroupMembersDialog } from './BotGroupMembersDialog'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function host(id: string, name: string, online = true): Host {
  return {
    id, name, online, platform: 'linux', arch: 'x64', version: '0.1.0', revoked: false, lastSeenAt: null,
  }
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

function group(): BotGroup {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_local', hostName: 'Ubuntu WSL', hostOnline: true,
    folder: 'group-release-room', workspacePath: '/data/bots/group-release-room', stopped: false,
    replyMode: { kind: 'bot', botId: 'bot_nova' }, localMemberCount: 1, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
    members: [
      {
        id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
        avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
        joinedAt: '2026-12-01T10:00:00Z',
      },
      {
        id: 'gmem_scribe', botHostId: 'hst_remote', botId: 'bot_scribe', name: 'Scribe', role: 'Writer',
        avatarShape: 'drop', avatarColor: 'teal', hostName: 'Studio Mac', hostOnline: true, presence: 'idle',
        joinedAt: '2026-12-01T10:00:00Z',
      },
    ],
    posts: [], pendingRequests: [], files: [],
  }
}

function fixtures() {
  const localHost = host('hst_local', 'Ubuntu WSL')
  const remoteHost = host('hst_remote', 'Studio Mac')
  const offlineHost = host('hst_offline', 'Old Laptop', false)
  const entries: BotEntry[] = [
    entry(localHost, bot('bot_nova', 'Nova', 'Coordinator')),
    entry(localHost, bot('bot_forge', 'Forge', 'Builder')),
    entry(remoteHost, bot('bot_scribe', 'Scribe', 'Writer')),
    entry(remoteHost, bot('bot_patch', 'Patch', 'Maintainer')),
    entry(offlineHost, bot('bot_old', 'Old', 'Retired')),
  ]
  return { hosts: [localHost, remoteHost, offlineHost], entries }
}

async function renderDialog(overrides: Partial<Parameters<typeof BotGroupMembersDialog>[0]> = {}) {
  const { hosts, entries } = fixtures()
  const onClose = vi.fn()
  const onGroupUpdated = vi.fn()
  const onApplied = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const props: Parameters<typeof BotGroupMembersDialog>[0] = {
    open: true,
    group: group(),
    entries,
    hosts,
    localHostId: 'hst_local',
    onClose,
    onGroupUpdated,
    onApplied,
    ...overrides,
  }
  await act(async () => { root?.render(createElement(BotGroupMembersDialog, props)) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
  return { onClose, onGroupUpdated, onApplied, props }
}

function checkboxes(): HTMLInputElement[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
}

function applyButton(): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.trim() === 'Apply changes')
}

describe('BotGroupMembersDialog', () => {
  beforeEach(() => {
    groupsApi.addBotGroupMember.mockReset()
    groupsApi.removeBotGroupMember.mockReset()
    groupsApi.updateBotGroup.mockReset()
  })

  it('shows online bots grouped by computer and marks current members checked', async () => {
    await renderDialog()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Manage members')
    expect(text).toContain('Studio Mac')
    expect(text).not.toContain('Old Laptop')
    const inputs = checkboxes()
    expect(inputs.map((input) => input.checked)).toEqual([true, false, true, false])
    expect(applyButton()?.disabled).toBe(true)
  })

  it('blocks removing the last bot on the room computer', async () => {
    await renderDialog()
    const inputs = checkboxes()
    await act(async () => { inputs[0]?.click() })
    expect(document.body.textContent).toContain('A group needs at least one bot on this computer.')
    expect(applyButton()?.disabled).toBe(true)
  })

  it('applies additions before removals and refreshes the group', async () => {
    const current = group()
    const afterAdd: BotGroup = {
      ...current,
      members: [...current.members, {
        id: 'gmem_forge', botHostId: 'hst_local', botId: 'bot_forge', name: 'Forge', role: 'Builder',
        avatarShape: 'orb', avatarColor: 'amber', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
        joinedAt: '2026-12-01T10:01:00Z',
      }],
    }
    const afterRemove: BotGroup = {
      ...afterAdd,
      members: afterAdd.members.filter((member) => member.id !== 'gmem_scribe'),
    }
    groupsApi.addBotGroupMember.mockResolvedValue({ group: afterAdd })
    groupsApi.removeBotGroupMember.mockResolvedValue({ group: afterRemove })
    const { onClose, onGroupUpdated, onApplied } = await renderDialog({
      group: { ...current, members: [current.members[0]!, current.members[1]!] },
    })
    const inputs = checkboxes()
    await act(async () => { inputs[1]?.click() }) // add Forge
    await act(async () => { inputs[2]?.click() }) // remove Scribe
    await act(async () => { applyButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(groupsApi.addBotGroupMember).toHaveBeenCalledWith('grp_1', 'hst_local', 'bot_forge')
    expect(groupsApi.removeBotGroupMember).toHaveBeenCalledWith('grp_1', 'gmem_scribe')
    expect(groupsApi.addBotGroupMember.mock.invocationCallOrder[0])
      .toBeLessThan(groupsApi.removeBotGroupMember.mock.invocationCallOrder[0]!)
    expect(onGroupUpdated).toHaveBeenNthCalledWith(1, afterAdd)
    expect(onGroupUpdated).toHaveBeenNthCalledWith(2, afterRemove)
    expect(onApplied).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the dialog open with an error when the API rejects', async () => {
    groupsApi.addBotGroupMember.mockRejectedValue(new Error('host is offline'))
    const { onClose, onApplied } = await renderDialog()
    const inputs = checkboxes()
    await act(async () => { inputs[1]?.click() })
    await act(async () => { applyButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(document.body.textContent).toContain('host is offline')
    expect(onClose).not.toHaveBeenCalled()
    expect(onApplied).not.toHaveBeenCalled()
  })

  it('renames the room and changes the coordinator in one update', async () => {
    const current = group()
    const updated: BotGroup = {
      ...current,
      name: 'Launch room',
      replyMode: { kind: 'bot', botId: 'bot_scribe' },
    }
    groupsApi.updateBotGroup.mockResolvedValue({ group: updated })
    const { onClose, onGroupUpdated } = await renderDialog({ group: current })
    const nameInput = document.querySelector<HTMLInputElement>('input[placeholder="Name your group"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(nameInput, 'Launch room')
      nameInput?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const scribeRadio = document.querySelector<HTMLButtonElement>('button[data-coordinator-bot="bot_scribe"]')
    await act(async () => { scribeRadio?.click() })
    expect(applyButton()?.disabled).toBe(false)
    await act(async () => { applyButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(groupsApi.updateBotGroup).toHaveBeenCalledWith('grp_1', {
      name: 'Launch room',
      replyMode: { kind: 'bot', botId: 'bot_scribe' },
    })
    expect(groupsApi.addBotGroupMember).not.toHaveBeenCalled()
    expect(groupsApi.removeBotGroupMember).not.toHaveBeenCalled()
    expect(onGroupUpdated).toHaveBeenCalledWith(updated)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('notes removing the coordinator and falls back to only when mentioned', async () => {
    const current: BotGroup = {
      ...group(),
      members: [
        {
          id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
          avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
          joinedAt: '2026-12-01T10:00:00Z',
        },
        {
          id: 'gmem_forge', botHostId: 'hst_local', botId: 'bot_forge', name: 'Forge', role: 'Builder',
          avatarShape: 'orb', avatarColor: 'amber', hostName: 'Ubuntu WSL', hostOnline: true, presence: 'idle',
          joinedAt: '2026-12-01T10:01:00Z',
        },
      ],
      replyMode: { kind: 'bot', botId: 'bot_nova' },
    }
    const afterRemove: BotGroup = {
      ...current,
      members: current.members.filter((member) => member.botId === 'bot_forge'),
      replyMode: { kind: 'mentions' },
    }
    groupsApi.removeBotGroupMember.mockResolvedValue({ group: afterRemove })
    const { onClose } = await renderDialog({ group: current })
    const inputs = checkboxes()
    // Nova (local) is first, Forge (local), Scribe, Patch (remote).
    await act(async () => { inputs[0]?.click() })
    expect(document.body.textContent).toContain('Removing Nova changes Replies to Only when mentioned.')
    await act(async () => { applyButton()?.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(groupsApi.removeBotGroupMember).toHaveBeenCalledWith('grp_1', 'gmem_nova')
    expect(groupsApi.updateBotGroup).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('filters bots by name and role, and exposes the delete action', async () => {
    const onRequestDelete = vi.fn()
    await renderDialog({ onRequestDelete })
    const filter = document.querySelector<HTMLInputElement>('input[aria-label="Filter bots"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(filter, 'writer')
      filter?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('Scribe')
    expect(document.body.textContent).not.toContain('Forge')
    const deleteButton = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.trim() === 'Delete group')
    expect(deleteButton).toBeDefined()
    await act(async () => { deleteButton?.click() })
    expect(onRequestDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 'grp_1' }))
  })
})
