import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotWorkspaceTabs } from './BotWorkspaceTabs'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

async function renderTabs(props: Partial<Parameters<typeof BotWorkspaceTabs>[0]> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(BotWorkspaceTabs, {
      openFiles: ['notes/a.md', 'notes/b.md'],
      activeFile: null,
      chatStatusTone: 'warning',
      chatStatusLabel: 'Needs you',
      onSelectChat: vi.fn(),
      onSelectFile: vi.fn(),
      onCloseFile: vi.fn(),
      ...props,
    }))
  })
  return container
}

describe('BotWorkspaceTabs', () => {
  it('shows the pinned Home Chat tab and opened file tabs', async () => {
    const host = await renderTabs()
    const tabs = Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]'))
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Home Chat', 'a.md', 'b.md'])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('false')
  })

  it('selects chat and files and closes a file tab without selecting it', async () => {
    const onSelectChat = vi.fn()
    const onSelectFile = vi.fn()
    const onCloseFile = vi.fn()
    const host = await renderTabs({ activeFile: 'notes/a.md', onSelectChat, onSelectFile, onCloseFile })
    await act(async () => { host.querySelector<HTMLButtonElement>('[role="tab"]')?.click() })
    expect(onSelectChat).toHaveBeenCalledTimes(1)

    const fileTab = Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]'))[1]
    await act(async () => { fileTab?.click() })
    expect(onSelectFile).toHaveBeenCalledWith('notes/a.md')

    const close = fileTab?.querySelector<HTMLButtonElement>('button[aria-label="Close a.md"]')
    expect(close).not.toBeNull()
    await act(async () => { close?.click() })
    expect(onCloseFile).toHaveBeenCalledWith('notes/a.md')
    expect(onSelectFile).toHaveBeenCalledTimes(1)
  })
})
