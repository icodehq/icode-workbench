import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RightSidebar, type RightSidebarTab } from './RightSidebar'

const tabs: RightSidebarTab[] = [
  { key: 'activity', label: 'Activity', dot: true, count: 2 },
  { key: 'files', label: 'Files' },
]

describe('RightSidebar', () => {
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

  function Harness({ onClose = vi.fn() }: { onClose?: () => void }) {
    const [active, setActive] = useState('activity')
    return createElement(RightSidebar, {
      label: 'Test sidebar',
      tabs,
      active,
      onSelect: setActive,
      onClose,
      closeLabel: 'Close side panel',
      resizeLabel: 'Resize sidebar',
      minWidth: 280,
      maxWidth: 560,
      defaultWidth: 340,
      content: {
        activity: createElement('div', { 'data-testid': 'activity-panel' }, 'activity body'),
        files: createElement('div', { 'data-testid': 'files-panel' }, 'files body'),
      },
    })
  }

  it('switches tabs while keeping both panels mounted', async () => {
    await act(async () => root.render(createElement(Harness)))
    expect(container.querySelector('[data-testid="activity-panel"]')?.closest('[role="tabpanel"]')?.className).toContain('flex')
    expect(container.querySelector('[data-testid="files-panel"]')?.closest('[role="tabpanel"]')?.className).toContain('hidden')
    const filesTab = Array.from(container.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent?.includes('Files')) as HTMLButtonElement
    await act(async () => filesTab.click())
    expect(filesTab.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="files-panel"]')?.closest('[role="tabpanel"]')?.className).toContain('flex')
    expect(container.querySelector('[data-testid="activity-panel"]')?.closest('[role="tabpanel"]')?.className).toContain('hidden')
  })

  it('renders needs-you dot and count, and closes from the header', async () => {
    const onClose = vi.fn()
    await act(async () => root.render(createElement(Harness, { onClose })))
    const activityTab = container.querySelector('[role="tab"]') as HTMLButtonElement
    expect(activityTab.textContent).toContain('2')
    expect(activityTab.querySelector('.bg-warning')).not.toBeNull()
    const close = container.querySelector('button[aria-label="Close side panel"]') as HTMLButtonElement
    await act(async () => close.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('resizes with the keyboard and exposes ARIA values on the separator', async () => {
    await act(async () => root.render(createElement(Harness)))
    const separator = container.querySelector('[role="separator"]') as HTMLDivElement
    expect(separator.getAttribute('aria-valuenow')).toBe('340')
    await act(async () => {
      separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(separator.getAttribute('aria-valuenow')).toBe('356')
    await act(async () => {
      separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(separator.getAttribute('aria-valuenow')).toBe('560')
  })
})
