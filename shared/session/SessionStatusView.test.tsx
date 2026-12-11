import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '../client/types/session'
import {
  SessionStatusView,
  type SessionStatusAction,
  type SessionStatusLabels,
} from './SessionStatusView'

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
    title: 'Fix sidebar',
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

describe('SessionStatusView', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  async function render(node: ReturnType<typeof createElement>): Promise<void> {
    await act(async () => {
      root.render(node)
    })
  }

  function buttons(): HTMLButtonElement[] {
    return Array.from(document.body.querySelectorAll('button'))
  }

  function labeled(text: string): HTMLButtonElement | undefined {
    return buttons().find((button) => button.textContent?.trim() === text)
  }

  it('offers Resume, Restart fresh, and Close for a resumable session', async () => {
    const onAction = vi.fn<(action: SessionStatusAction) => void>()
    await render(createElement(SessionStatusView, {
      variant: 'page',
      session: session(),
      fallbackState: 'unavailable',
      title: 'Claude Code',
      isAdmin: false,
      labels,
      translate: t,
      onAction,
    }))

    expect(container.textContent).toContain('Host restarted')
    expect(container.textContent).toContain('The host restarted before this session could be recovered.')
    expect(labeled('Resume')).toBeDefined()
    expect(labeled('Restart fresh')).toBeDefined()
    expect(labeled('Close tab')).toBeDefined()

    await act(async () => labeled('Resume')?.click())
    expect(onAction).toHaveBeenCalledWith('resume')
  })

  it('hides Resume when the harness cannot resume and makes restart primary', async () => {
    await render(createElement(SessionStatusView, {
      variant: 'page',
      session: session({ resumeAvailable: false }),
      fallbackState: 'unavailable',
      title: 'Claude Code',
      isAdmin: false,
      labels,
      translate: t,
      onAction: () => {},
    }))

    expect(labeled('Resume')).toBeUndefined()
    expect(labeled('Restart fresh')).toBeDefined()
    expect(container.textContent).toContain('This harness cannot resume this session.')
  })

  it('shows Stop for a live compact strip and no lifecycle relaunch', async () => {
    await render(createElement(SessionStatusView, {
      variant: 'compact',
      session: session({ state: 'live', error: null }),
      fallbackState: 'live',
      title: 'Claude Code',
      isAdmin: false,
      labels,
      translate: t,
      context: 'iCode / master',
      onAction: () => {},
    }))

    expect(container.textContent).toContain('Session is running.')
    expect(labeled('Stop')).toBeDefined()
    expect(labeled('Resume')).toBeUndefined()
    expect(labeled('Restart fresh')).toBeUndefined()
  })

  it('renders loading and load-failure states with Retry and Close', async () => {
    const onAction = vi.fn<(action: SessionStatusAction) => void>()
    await render(createElement(SessionStatusView, {
      variant: 'page',
      session: null,
      fallbackState: 'unavailable',
      title: 'Claude Code',
      isAdmin: false,
      loading: true,
      labels,
      translate: t,
      onAction,
    }))
    expect(container.textContent).toContain('Loading session…')
    expect(labeled('Close tab')).toBeDefined()

    await render(createElement(SessionStatusView, {
      variant: 'page',
      session: null,
      fallbackState: 'unavailable',
      title: 'Claude Code',
      isAdmin: false,
      loadError: 'The host is offline.',
      labels,
      translate: t,
      onAction,
    }))
    expect(container.textContent).toContain('Session details could not be loaded.')
    expect(container.textContent).toContain('The host is offline.')
    await act(async () => labeled('Retry')?.click())
    expect(onAction).toHaveBeenCalledWith('retry')
  })

  it('offers Remove from the overflow menu', async () => {
    const onAction = vi.fn<(action: SessionStatusAction) => void>()
    await render(createElement(SessionStatusView, {
      variant: 'page',
      session: session(),
      fallbackState: 'unavailable',
      title: 'Claude Code',
      isAdmin: false,
      labels,
      translate: t,
      onAction,
    }))

    const more = document.body.querySelector<HTMLButtonElement>('[aria-label="More actions"]')
    expect(more).not.toBeNull()
    await act(async () => more?.click())
    const remove = Array.from(document.body.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Remove…',
    )
    await act(async () => remove?.click())
    expect(onAction).toHaveBeenCalledWith('remove')
  })
})
