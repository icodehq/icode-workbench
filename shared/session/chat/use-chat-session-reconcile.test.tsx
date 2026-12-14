import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useChatSessionReconcile } from './use-chat-session-reconcile'

function Probe({
  state,
  visible,
  reload,
}: {
  state: string | null
  visible: boolean
  reload: () => void
}) {
  useChatSessionReconcile(state, visible, reload)
  return null
}

let root: Root | null = null
let container: HTMLDivElement | null = null

async function show(element: ReactElement): Promise<void> {
  await act(async () => {
    root?.render(element)
  })
}

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function mount(): void {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
}

describe('useChatSessionReconcile', () => {
  it('reloads when a session comes back to live', async () => {
    mount()
    const reload = vi.fn()
    await show(createElement(Probe, { state: 'exited', visible: false, reload }))
    expect(reload).not.toHaveBeenCalled()

    await show(createElement(Probe, { state: 'starting', visible: false, reload }))
    expect(reload).not.toHaveBeenCalled()

    await show(createElement(Probe, { state: 'live', visible: false, reload }))
    expect(reload).toHaveBeenCalledTimes(1)

    await show(createElement(Probe, { state: 'live', visible: false, reload }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload for a session first seen live', async () => {
    mount()
    const reload = vi.fn()
    await show(createElement(Probe, { state: 'live', visible: false, reload }))
    expect(reload).not.toHaveBeenCalled()
  })

  it('reloads whenever the pane becomes visible', async () => {
    mount()
    const reload = vi.fn()
    await show(createElement(Probe, { state: 'live', visible: true, reload }))
    expect(reload).toHaveBeenCalledTimes(1)

    await show(createElement(Probe, { state: 'live', visible: true, reload }))
    expect(reload).toHaveBeenCalledTimes(1)

    await show(createElement(Probe, { state: 'live', visible: false, reload }))
    expect(reload).toHaveBeenCalledTimes(1)

    await show(createElement(Probe, { state: 'live', visible: true, reload }))
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
