import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Menu, type MenuAnchor, type MenuItem } from './Menu'

function item(key: string, label: string, extra: Partial<MenuItem> = {}): MenuItem {
  return { key, label, onSelect: () => {}, ...extra }
}

describe('Menu', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  function menuElement(): HTMLElement {
    const element = document.querySelector<HTMLElement>('[role="menu"]')
    expect(element).not.toBeNull()
    return element as HTMLElement
  }

  async function renderMenu(props: {
    open?: boolean
    anchor?: MenuAnchor | null
    items?: MenuItem[]
    onClose?: () => void
  }) {
    await act(async () => {
      root.render(createElement(Menu, {
        open: props.open ?? true,
        anchor: props.anchor ?? { x: 10, y: 10 },
        items: props.items ?? [item('open', 'Open'), item('remove', 'Remove', { danger: true })],
        onClose: props.onClose ?? (() => {}),
      }))
    })
  }

  it('renders items, separators, and danger styling', async () => {
    await renderMenu({
      items: [
        item('open', 'Open'),
        item('stop', 'Stop', { separatorBefore: true }),
        item('remove', 'Remove', { danger: true }),
      ],
    })

    const menu = menuElement()
    expect(menu.getAttribute('aria-label')).toBe('Actions')
    expect(menu.querySelectorAll('[role="menuitem"]')).toHaveLength(3)
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(1)
    expect(menu.textContent).toContain('Open')
    expect(menu.querySelector('[role="menuitem"].text-danger')).not.toBeNull()
  })

  it('renders checkbox items with their checked state', async () => {
    await renderMenu({
      items: [
        item('dotfiles', 'Show dotfiles', { checked: true }),
        item('ignored', 'Show ignored files', { checked: false }),
      ],
    })
    const checks = menuElement().querySelectorAll('[role="menuitemcheckbox"]')
    expect(checks).toHaveLength(2)
    expect(checks[0]?.getAttribute('aria-checked')).toBe('true')
    expect(checks[1]?.getAttribute('aria-checked')).toBe('false')
  })

  it('moves through enabled items with arrows and selects with Enter', async () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    await renderMenu({
      items: [
        item('open', 'Open', { onSelect }),
        item('stop', 'Stop', { disabled: true }),
        item('remove', 'Remove'),
      ],
      onClose,
    })

    const menu = menuElement()
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement?.textContent).toContain('Remove')

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement?.textContent).toContain('Open')

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      onSelect.mock.invocationCallOrder[0] ?? 0,
    )
  })

  it('supports Home, End, and Escape', async () => {
    const onClose = vi.fn()
    await renderMenu({
      items: [item('open', 'Open'), item('stop', 'Stop'), item('remove', 'Remove')],
      onClose,
    })

    const menu = menuElement()
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(document.activeElement?.textContent).toContain('Remove')

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(document.activeElement?.textContent).toContain('Open')

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on a pointerdown outside the menu, not inside it', async () => {
    const onClose = vi.fn()
    await renderMenu({ onClose })
    const menu = menuElement()

    await act(async () => {
      menu.querySelector('[role="menuitem"]')?.dispatchEvent(
        new Event('pointerdown', { bubbles: true }),
      )
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on Tab so focus can continue in page order', async () => {
    const onClose = vi.fn()
    await renderMenu({ onClose })

    await act(async () => {
      menuElement().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('clamps the menu inside the viewport', async () => {
    const previousWidth = window.innerWidth
    const previousHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
    try {
      await renderMenu({ anchor: { x: -50, y: -50 } })
      const menu = menuElement()
      expect(menu.style.left).toBe('8px')
      expect(menu.style.top).toBe('8px')
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: previousWidth,
      })
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: previousHeight,
      })
    }
  })

  it('restores focus to the anchor element when it closes', async () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()

    await renderMenu({ anchor: { x: 10, y: 10, element: trigger } })
    expect(document.activeElement).not.toBe(trigger)

    await renderMenu({ open: false, anchor: { x: 10, y: 10, element: trigger } })
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('renders nothing when closed', async () => {
    await renderMenu({ open: false })
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })
})
