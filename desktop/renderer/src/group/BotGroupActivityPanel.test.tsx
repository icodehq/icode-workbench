import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMember } from '@shared/client/types/group'
import { BotGroupActivityPanel } from './BotGroupActivityPanel'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function member(overrides: Partial<BotGroupMember> = {}): BotGroupMember {
  return {
    id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
    avatarShape: 'orb', avatarColor: 'ink', hostName: 'Ubuntu WSL', hostOnline: true,
    presence: 'idle', joinedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  }
}

function group(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_local', hostName: 'Ubuntu WSL',
    hostOnline: true, folder: 'group-release-room', workspacePath: '/data/bots/group-release-room',
    stopped: false, replyMode: { kind: 'bot', botId: 'bot_nova' }, localMemberCount: 1,
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    members: [member()],
    posts: [], pendingRequests: [], files: [],
    ...overrides,
  }
}

async function renderPanel(props: Partial<Parameters<typeof BotGroupActivityPanel>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const element = createElement(BotGroupActivityPanel, {
    group: group(),
    stoppingWorkerId: null,
    onStopWorker: vi.fn(),
    ...props,
  })
  await act(async () => { root?.render(element) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
  return container
}

describe('BotGroupActivityPanel', () => {
  it('shows an empty state when the room has no requests or workers', async () => {
    const host = await renderPanel()
    expect(host.textContent).toContain('Nothing needs you')
  })

  it('aggregates member pending requests and active workers', async () => {
    const groupValue = group({
      members: [
        member({
          presence: 'working',
          activeWorkers: [{
            id: 'wrk_run', title: 'Fix release notes', status: 'running', branch: 'icode/wrk_run',
            hostId: 'hst_remote', repoId: 'repo_1', worktreeId: 'wt_1', sessionId: 'ses_1',
            createdAt: '2026-12-29T10:00:00.000Z', updatedAt: '2026-12-29T10:00:00.000Z',
          }],
        }),
        member({ id: 'gmem_forge', name: 'Forge', role: 'Engineer', presence: 'needs' }),
      ],
      pendingRequests: [{
        turnId: 'gturn_1', postId: 'gpost_1', memberId: 'gmem_forge', memberName: 'Forge',
        request: { requestId: 'req_1', kind: 'permission', payload: { tool: 'Bash' } },
        createdAt: '2026-12-29T10:01:00.000Z',
      }],
    })
    const onStopWorker = vi.fn()
    const host = await renderPanel({ group: groupValue, onStopWorker })
    expect(host.textContent).toContain('Needs you')
    expect(host.textContent).toContain('Forge')
    expect(host.textContent).toContain('Permission · Bash')
    expect(host.textContent).toContain('Fix release notes')
    expect(host.textContent).toContain('Nova · Working')
    expect(host.querySelector('[data-group-worker-id="wrk_run"]')).not.toBeNull()

    const stop = host.querySelector<HTMLButtonElement>('[data-group-worker-id="wrk_run"] button')
    expect(stop).not.toBeNull()
    // Stop button is inside the hover/focus action area.
    const stopButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.trim() === 'Stop')
    await act(async () => { stopButton?.click() })
    expect(onStopWorker).toHaveBeenCalledTimes(1)
  })
})
