import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'

import { Dialog } from './Dialog'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

async function mount(children?: ReactNode): Promise<void> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(Dialog, {
      open: true,
      title: 'Remove “Claude Code”?',
      description: 'The session is deleted. Its worktree and files are kept.',
      onClose: () => undefined,
      ...(children === undefined ? {} : { children }),
    }))
  })
}

describe('Dialog', () => {
  it('omits the empty body so header and footer stay together', async () => {
    await mount()
    const panel = document.querySelector('.dialog-panel')
    expect(panel).not.toBeNull()
    // Only header and footer remain; no blank padded body between them.
    expect(panel?.querySelector(':scope > div')).toBeNull()
  })

  it('renders the body when there is content', async () => {
    await mount(createElement('p', null, 'Removal failed'))
    const panel = document.querySelector('.dialog-panel')
    const body = panel?.querySelector(':scope > div')
    expect(body?.textContent).toBe('Removal failed')
  })
})
