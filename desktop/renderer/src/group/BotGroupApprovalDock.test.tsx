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
    posts: [],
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

  it('switches between waiting members without losing card state and never renders processed receipts', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined)
    const base = group()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(BotGroupApprovalDock, {
        group: {
          ...base,
          members: [
            ...base.members,
            {
              id: 'gmem_patch', botHostId: 'hst_1', botId: 'bot_patch', name: 'Patch', role: 'Maintainer',
              avatarShape: 'hex', avatarColor: 'cobalt', hostName: 'Dev', hostOnline: true,
              presence: 'needs', joinedAt: '2026-12-01T10:00:00.000Z',
            },
          ],
          pendingRequests: [
            ...base.pendingRequests,
            {
              turnId: 'gturn_2', postId: 'gpost_2', memberId: 'gmem_patch', memberName: 'Patch',
              createdAt: '2026-12-01T10:01:00.000Z',
              request: {
                requestId: 'req_q_1', turnId: 'trn_2', kind: 'question',
                payload: { question: 'Which tag?', options: [{ label: 'v0.94.1' }, { label: 'v0.94.2' }] },
              },
            },
          ],
          posts: [{
            id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Forge build',
            attachments: [], createdAt: '2026-12-01T10:00:00.000Z', turns: [],
            receipts: [{
              id: 'grct_old', postId: 'gpost_1', turnId: 'gturn_0', requestId: 'req_old',
              kind: 'approval', memberName: 'Forge', detail: 'pnpm lint', decision: 'Allow once',
              actor: 'You', createdAt: '2026-12-01T09:59:00.000Z',
            }],
          }],
        },
        onRespond,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    const chips = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-request-member]'))
    expect(chips.map((chip) => chip.getAttribute('data-request-member'))).toEqual(['gmem_forge', 'gmem_patch'])
    expect(container.querySelector('.group-request-receipts')).toBeNull()
    expect(container.querySelector('.chat-receipt')).toBeNull()
    expect(container.querySelector('[data-receipt-id="grct_old"]')).toBeNull()
    expect(container.textContent).not.toContain('pnpm lint')
    await act(async () => { chips[1]?.click() })
    const patchCard = container.querySelector<HTMLElement>('[data-group-request-card="gmem_patch"]')!
    expect(patchCard.hidden).toBe(false)
    const other = patchCard.querySelector<HTMLInputElement>('.chat-other input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(other, 'v9-custom')
      other.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { chips[0]?.click() })
    expect(patchCard.hidden).toBe(true)
    await act(async () => { chips[1]?.click() })
    expect(patchCard.hidden).toBe(false)
    expect(other.value).toBe('v9-custom')
  })

  it('renders nothing when only processed receipts exist and no request is pending', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined)
    const base = group()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(BotGroupApprovalDock, {
        group: {
          ...base,
          pendingRequests: [],
          posts: [{
            id: 'gpost_1', groupId: 'grp_1', seq: 1, text: '@Forge build',
            attachments: [], createdAt: '2026-12-01T10:00:00.000Z', turns: [],
            receipts: [{
              id: 'grct_old', postId: 'gpost_1', turnId: 'gturn_0', requestId: 'req_old',
              kind: 'approval', memberName: 'Forge', detail: 'pnpm lint', decision: 'Allow once',
              actor: 'You', createdAt: '2026-12-01T09:59:00.000Z',
            }],
          }],
        },
        onRespond,
      }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(container.querySelector('.chat-dock')).toBeNull()
    expect(container.querySelector('.group-request-receipts')).toBeNull()
    expect(container.querySelector('.chat-receipt')).toBeNull()
    expect(container.querySelector('[data-group-request-card]')).toBeNull()
    expect(container.querySelector('button')).toBeNull()
    expect(container.textContent).toBe('')
    expect(onRespond).not.toHaveBeenCalled()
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
