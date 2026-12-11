import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../client/api/client'
import type { Session } from '../client/types/session'
import type { SessionStatusLabels } from './SessionStatusView'
import { SessionTabPane, type SessionTabPaneProps } from './SessionTabPane'

const terminalControl = vi.hoisted(() => ({
  status: null as Record<string, unknown> | null,
}))

vi.mock('../client/api/sessions', () => ({
  getSession: vi.fn(),
}))

vi.mock('../terminal/TerminalPane', async () => {
  const { createElement: h, useEffect, useState } = await import('react')
  return {
    TerminalPane: (props: {
      onStatusChange?: (status: unknown) => void
      noticeActions?: (status: unknown) => unknown
    }) => {
      const [status, setStatus] = useState<unknown>(null)
      const emit = (): void => {
        const next = terminalControl.status
        if (next === null) return
        setStatus(next)
        props.onStatusChange?.(next)
      }
      useEffect(() => {
        if (terminalControl.status !== null) emit()
        // The hoisted status is a test control, not a render dependency.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      return h(
        'div',
        { 'data-testid': 'terminal' },
        status === null ? null : props.noticeActions?.(status),
        h('button', { type: 'button', onClick: emit }, 'emit-status'),
      )
    },
  }
})

const labels: SessionStatusLabels = {
  loading: 'Loading session…',
  loadFailedTitle: 'Session details could not be loaded.',
  restartFresh: 'Restart fresh',
  closeTab: 'Close tab',
  moreActions: 'More actions',
  retry: 'Retry',
  remove: 'Remove…',
  stop: 'Stop',
  resume: 'Resume',
  hostOffline: 'The host is offline.',
}

const t = (key: string): string => key

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'ses_1',
    worktreeId: 'wt_1',
    title: 'Claude Code',
    harness: 'claude',
    providerId: '',
    state: 'unavailable',
    exitCode: null,
    exitRequested: false,
    error: { code: 'host_restarted', message: 'host restarted' },
    resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

const tab = {
  key: 'session:hst_1:repo_1:wt_1:ses_1',
  hostId: 'hst_1',
  repoId: 'repo_1',
  worktreeId: 'wt_1',
  sessionId: 'ses_1',
  title: 'Claude Code',
  state: 'unavailable' as const,
  attachRevision: 0,
}

describe('SessionTabPane', () => {
  let container: HTMLDivElement
  let root: Root
  let getSession: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    terminalControl.status = null
    const sessions = await import('../client/api/sessions')
    getSession = vi.mocked(sessions.getSession)
    getSession.mockReset()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  async function render(overrides: Partial<SessionTabPaneProps> = {}): Promise<void> {
    await act(async () => {
      root.render(createElement(SessionTabPane, {
        tab,
        visible: true,
        isAdmin: false,
        labels,
        translate: t,
        onSessionState: () => {},
        onSessionSnapshot: () => {},
        onAction: () => {},
        ...overrides,
      }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
  }

  async function waitFor(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (condition()) return
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 10))
      })
    }
    throw new Error(`condition not met: ${document.body.textContent}`)
  }

  it('renders the status page for a session that was never attached', async () => {
    getSession.mockResolvedValue({ session: session() })
    await render()

    await waitFor(() => document.body.textContent?.includes('Host restarted') === true)
    expect(document.querySelector('[data-testid="terminal"]')).toBeNull()
    expect(document.body.textContent).toContain('Resume')
    expect(document.body.textContent).toContain('Restart fresh')
    expect(getSession).toHaveBeenCalledWith('hst_1', 'ses_1')
  })

  it('mounts the terminal for a live tab without fetching a snapshot', async () => {
    await render({ tab: { ...tab, state: 'live' } })

    expect(document.querySelector('[data-testid="terminal"]')).not.toBeNull()
    expect(getSession).not.toHaveBeenCalled()
  })

  it('switches a failed attach to the status page', async () => {
    terminalControl.status = {
      phase: 'error',
      code: 'terminal_unavailable',
      sessionState: 'unavailable',
    }
    getSession.mockResolvedValue({ session: session() })
    await render({ tab: { ...tab, state: 'live' } })

    await waitFor(() => document.body.textContent?.includes('Host restarted') === true)
    expect(document.querySelector('[data-testid="terminal"]')).toBeNull()
  })

  it('keeps an attached terminal and shows lifecycle actions after it ends', async () => {
    terminalControl.status = { phase: 'attached', sessionState: 'live' }
    getSession.mockResolvedValue({ session: session({ state: 'exited', exitCode: 1 }) })
    await render({ tab: { ...tab, state: 'live' } })
    await waitFor(() => document.querySelector('[data-testid="terminal"]') !== null)

    terminalControl.status = { phase: 'ended', sessionState: 'exited', exitCode: 1 }
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="terminal"] button')?.click()
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    expect(document.querySelector('[data-testid="terminal"]')).not.toBeNull()
    expect(document.body.textContent).toContain('Resume')
    expect(document.body.textContent).toContain('Restart fresh')
  })

  it('shows an offline page with Retry and no Resume', async () => {
    terminalControl.status = {
      phase: 'error',
      code: 'terminal_unavailable',
      sessionState: 'unavailable',
    }
    getSession.mockRejectedValue(new ApiError(503, 'host_offline', 'offline'))
    await render({ tab: { ...tab, state: 'live' } })

    await waitFor(() => document.body.textContent?.includes('The host is offline.') === true)
    expect(document.body.textContent).toContain('Retry')
    expect(document.body.textContent).not.toContain('Resume')
  })
})
