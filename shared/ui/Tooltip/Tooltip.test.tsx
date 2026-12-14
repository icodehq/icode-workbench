import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'

import { Tooltip, TooltipContent, TooltipTrigger } from './Tooltip'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

describe('Tooltip', () => {
  it('opens on focus and names the trigger', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(Tooltip, { delayDuration: 0 },
        createElement(TooltipTrigger, { asChild: true },
          createElement('button', { type: 'button' }, 'Attach file')),
        createElement(TooltipContent, null, 'Attach a file'),
      ))
    })
    const trigger = container.querySelector('button')
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger?.focus()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    const tooltip = document.querySelector('[role="tooltip"]')
    expect(tooltip).not.toBeNull()
    expect(tooltip?.textContent).toBe('Attach a file')
  })
})
