import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'

describe('Dialog', () => {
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
    document.body.style.overflow = ''
  })

  async function render(props: {
    open?: boolean
    onClose?: () => void
    description?: string
  } = {}) {
    await act(async () => {
      root.render(createElement(Dialog, {
        open: props.open ?? true,
        title: 'New session',
        description: props.description,
        onClose: props.onClose ?? (() => {}),
        footer: createElement('button', { type: 'button' }, 'Save'),
        children: createElement('input', { 'aria-label': 'Title' }),
      }))
    })
  }

  function dialog(): HTMLElement {
    const element = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(element).not.toBeNull()
    return element as HTMLElement
  }

  it('renders an accessible modal with its content and footer', async () => {
    await render({ description: 'Pick an agent.' })
    const panel = dialog()
    expect(panel.getAttribute('aria-modal')).toBe('true')
    expect(panel.getAttribute('aria-labelledby')).not.toBeNull()
    expect(panel.getAttribute('aria-describedby')).not.toBeNull()
    expect(panel.textContent).toContain('New session')
    expect(panel.textContent).toContain('Pick an agent.')
    expect(panel.textContent).toContain('Save')
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('focuses the first field and restores focus when it closes', async () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()

    await render()
    expect(document.activeElement).toBe(document.querySelector('[role="dialog"] input'))

    await render({ open: false })
    expect(document.activeElement).toBe(trigger)
    expect(document.body.style.overflow).toBe('')
    trigger.remove()
  })

  it('closes on Escape and on a backdrop press, but not a panel press', async () => {
    const onClose = vi.fn()
    await render({ onClose })
    const panel = dialog()

    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    await act(async () => {
      panel.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    await act(async () => {
      panel.parentElement?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('traps Tab between the first and last focusable controls', async () => {
    await render()
    const panel = dialog()
    const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
    ))
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) throw new Error('missing focusable controls')

    last.focus()
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    })
    expect(document.activeElement).toBe(first)

    first.focus()
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        bubbles: true,
      }))
    })
    expect(document.activeElement).toBe(last)
  })

  it('renders nothing when closed', async () => {
    await render({ open: false })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
})
