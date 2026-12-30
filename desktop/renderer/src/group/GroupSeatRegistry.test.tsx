import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroupMember } from '@shared/client/types/group'

const controllerApi = vi.hoisted(() => ({ useChatController: vi.fn() }))
vi.mock('@shared/chat/use-chat-controller', () => controllerApi)

import { GroupSeatBridges, useGroupSeatRegistry } from './GroupSeatRegistry'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function member(id: string, sessionId?: string): BotGroupMember {
  return {
    id, botHostId: 'hst_local', botId: `bot_${id}`, name: id, role: 'Member',
    avatarShape: 'orb', avatarColor: 'ink', hostName: 'Local', hostOnline: true,
    presence: 'idle', joinedAt: '2026-12-01T10:00:00.000Z',
    ...(sessionId === undefined ? {} : { sessionId }),
  }
}

function Harness({ members, visible }: { members: BotGroupMember[]; visible: boolean }) {
  const registry = useGroupSeatRegistry()
  return (
    <>
      <GroupSeatBridges members={members} visible={visible} report={registry.report} />
      <div data-testid="seats" data-count={registry.seats.size}>
        {[...registry.seats.values()].map((seat) => `${seat.memberId}:${seat.sessionId}`).join(',')}
      </div>
    </>
  )
}

describe('GroupSeatBridges', () => {
  it('mounts one shared controller per active member seat and re-keys on seat changes', async () => {
    const fakeController = {
      state: { phase: 'ready', turns: [], items: [], requests: [], streaming: {}, reasoning: {}, compacting: {}, pending: [], queue: [], queuePause: null, attachments: [], hasMore: false, supportsTaskStop: true, subagentTranscripts: {}, subagentStreaming: {}, subagentReasoning: {} },
      viewModel: null,
      session: null,
      harness: null,
      snapshotSession: null,
      openAgentId: null,
      openAgentRecord: undefined,
      openAgentChain: [],
      openAgentCanStop: false,
      openAgentStopping: false,
      taskStop: { stoppingKeys: new Set<string>(), stoppingAll: false, error: null, dismissError: () => undefined },
      stopTask: () => undefined,
      stopAllTasks: () => undefined,
    }
    controllerApi.useChatController.mockReturnValue(fakeController)

    const four = [
      member('nova', 'ses_nova'),
      member('patch', 'ses_patch'),
      member('forge', 'ses_forge'),
      member('scribe', 'ses_scribe'),
    ]
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => { root?.render(createElement(Harness, { members: four, visible: true })) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })

    const sessionsOf = () => new Set(controllerApi.useChatController.mock.calls.map(([options]) =>
      `${options.hostId}:${options.sessionId}`))
    expect(sessionsOf()).toEqual(new Set([
      'hst_local:ses_nova', 'hst_local:ses_patch', 'hst_local:ses_forge', 'hst_local:ses_scribe',
    ]))
    expect(container.querySelector('[data-testid="seats"]')?.getAttribute('data-count')).toBe('4')

    // Hidden file tab: bridges stay mounted with visible=false, never duplicated.
    controllerApi.useChatController.mockClear()
    await act(async () => { root?.render(createElement(Harness, { members: four, visible: false })) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(container.querySelector('[data-testid="seats"]')?.getAttribute('data-count')).toBe('4')
    expect(sessionsOf()).toEqual(new Set([
      'hst_local:ses_nova', 'hst_local:ses_patch', 'hst_local:ses_forge', 'hst_local:ses_scribe',
    ]))
    expect(controllerApi.useChatController.mock.calls.every(([options]) => options.visible === false)).toBe(true)

    // A missing seat is skipped; changing one member's seat replaces that record.
    controllerApi.useChatController.mockClear()
    const next = [
      member('nova', 'ses_nova_2'),
      member('patch', 'ses_patch'),
      member('no-seat'),
    ]
    await act(async () => { root?.render(createElement(Harness, { members: next, visible: true })) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    const text = container.querySelector('[data-testid="seats"]')?.textContent ?? ''
    expect(text).toContain('nova:ses_nova_2')
    expect(text).not.toContain('nova:ses_nova,')
    expect(text).not.toContain('scribe')
    expect(sessionsOf()).toEqual(new Set(['hst_local:ses_nova_2', 'hst_local:ses_patch']))
    expect(controllerApi.useChatController.mock.calls.some(([options]) => options.sessionId === '')).toBe(false)
  })
})
