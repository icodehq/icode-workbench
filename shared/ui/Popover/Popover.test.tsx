import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'

import { Popover, PopoverContent, PopoverTrigger } from './Popover'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

describe('Popover', () => {
  it('opens from its trigger and renders portaled content', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(Popover, null,
        createElement(PopoverTrigger, { asChild: true },
          createElement('button', { type: 'button' }, 'Open')),
        createElement(PopoverContent, null, 'Popover body'),
      ))
    })
    const trigger = container.querySelector('button')
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.body.textContent).toContain('Popover body')
  })
})
