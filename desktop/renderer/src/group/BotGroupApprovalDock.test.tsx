import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '@shared/client/types/group'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function group(): BotGroup {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_1', hostName: 'Dev', hostOnline: true,
    folder: 'group-release-room', workspacePath: '/data/bots/group-release-room',
    stopped: false, replyMode: { kind: 'mentions' }, localMemberCount: 1,
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    members: [{
      id: 'gmem_forge', botHostId: 'hst_1', botId: 'bot_forge', name: 'Forge', role: 'Builder',
      avatarShape: 'squircle', avatarColor: 'amber', hostName: 'Dev', hostOnline: true,
      presence: 'needs', joinedAt: '2026-12-01T10:00:00.000Z',
    }],
    posts: [], files: [],
    pendingRequests: [{
      turnId: 'gturn_1', postId: 'gpost_1', memberId: 'gmem_forge', memberName: 'Forge',
      createdAt: '2026-12-01T10:00:00.000Z',
      request: {
        requestId: 'req_perm_1', turnId: 'trn_1', kind: 'permission',
        payload: { tool: 'Bash', title: 'Run the release build?', description: 'Forge wants to build.', command: 'pnpm build:release' },
      },
    }],
  }
}

async function renderDock(onRespond = vi.fn().mockResolvedValue(undefined)) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotGroupApprovalDock, { group: group(), onRespond }))
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
  return onRespond
}

function buttonWithText(host: HTMLDivElement, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === text)
}

describe('BotGroupApprovalDock', () => {
  it('renders a summary approval card with the first-answer note and decision actions', async () => {
    const onRespond = await renderDock()
    expect(container?.textContent).toContain('Member approval · Bash · Forge')
    expect(container?.textContent).toContain('Run the release build?')
    expect(container?.textContent).toContain('pnpm build:release')
    expect(container?.textContent).toContain('Every member in the room sees this request; the first answer wins.')
    for (const label of ['Allow once', 'Allow for session', 'Deny']) {
      expect(buttonWithText(container!, label)).toBeDefined()
    }
    await act(async () => { buttonWithText(container!, 'Allow once')?.click() })
    expect(onRespond).toHaveBeenCalledWith('req_perm_1', { decision: 'allow' })
    await act(async () => { buttonWithText(container!, 'Deny')?.click() })
    expect(onRespond).toHaveBeenCalledWith('req_perm_1', { decision: 'deny' })
  })

  it('renders question cards with option answers', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(BotGroupApprovalDock, {
        group: {
          ...group(),
          pendingRequests: [{
            turnId: 'gturn_2', postId: 'gpost_1', memberId: 'gmem_forge', memberName: 'Forge',
            createdAt: '2026-12-01T10:01:00.000Z',
            request: {
              requestId: 'req_q_1', turnId: 'trn_2', kind: 'question',
              payload: { question: 'Which tag?', options: ['v0.94.1', 'v0.94.2'] },
            },
          }],
        },
        onRespond,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(container.textContent).toContain('Member approval · Question · Forge')
    expect(container.textContent).toContain('Which tag?')
    const radio = container.querySelector<HTMLInputElement>('input[type="radio"]')
    expect(radio).not.toBeNull()
    await act(async () => { buttonWithText(container!, 'Submit')?.click() })
    expect(onRespond).toHaveBeenCalledWith('req_q_1', { answers: ['v0.94.1'] })
  })
})
