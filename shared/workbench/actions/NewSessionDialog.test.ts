import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harnessApi = vi.hoisted(() => ({ listHarnesses: vi.fn() }))
const providerApi = vi.hoisted(() => ({ listProviders: vi.fn() }))
const sessionApi = vi.hoisted(() => ({ createSession: vi.fn() }))

vi.mock('@shared/client/api/harnesses', () => harnessApi)
vi.mock('@shared/client/api/providers', () => providerApi)
vi.mock('@shared/client/api/sessions', () => sessionApi)

import { NewSessionDialog } from './NewSessionDialog'

let root: Root | null = null
let container: HTMLDivElement | null = null

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  localStorage.clear()
  harnessApi.listHarnesses.mockResolvedValue({
    harnesses: [{
      id: 'claude', label: 'Claude Code', group: 'primary', status: 'available',
      capabilities: { hook: true, program: true, title: true, plugin: true, chat: true, chatPermissionModes: ['full-access'] },
    }],
  })
  providerApi.listProviders.mockResolvedValue({ providers: [] })
  sessionApi.createSession.mockResolvedValue({
    session: { id: 'ses_chat', kind: 'chat', state: 'starting' }, warnings: null,
  })
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.clearAllMocks()
})

describe('NewSessionDialog', () => {
  it('creates a chat session with the selected permission mode', async () => {
    const created = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const host = { id: 'hst_1', name: 'host' }
    const repo = { id: 'repo_1', name: 'iCode', path: '/repo' }
    const worktree = { id: 'wt_1', branch: 'master', path: '/repo' }
    await act(async () => {
      root?.render(createElement(NewSessionDialog, {
        open: true,
        host: host as never,
        repo: repo as never,
        worktree: worktree as never,
        isAdmin: true,
        onClose: () => undefined,
        onCreated: created,
      }))
    })
    await flush()
    await flush()

    expect(document.body.textContent).toContain('Surface')
    const chat = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Chat')
    expect(chat).toBeDefined()
    await act(async () => { chat?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await flush()

    const permissions = [...document.querySelectorAll('select')]
      .find((select) => [...select.options].some((option) => option.text === 'Ask every time'))
    expect(permissions).toBeDefined()
    await act(async () => {
      if (permissions !== undefined) {
        permissions.value = 'ask'
        permissions.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    const start = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Start session')
    await act(async () => { start?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await flush()

    expect(sessionApi.createSession).toHaveBeenCalledWith('hst_1', 'wt_1', expect.objectContaining({
      kind: 'chat', permissionMode: 'ask',
    }))
    expect(created).toHaveBeenCalled()
  })
})
