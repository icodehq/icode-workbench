import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './DropdownMenu'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

describe('DropdownMenu', () => {
  it('opens from the keyboard and selects a radio item', async () => {
    const onValueChange = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(createElement(DropdownMenu, null,
        createElement(DropdownMenuTrigger, { asChild: true },
          createElement('button', { type: 'button' }, 'Open')),
        createElement(DropdownMenuContent, null,
          createElement(DropdownMenuRadioGroup, { value: 'ask', onValueChange },
            createElement(DropdownMenuRadioItem, {
              value: 'ask',
              label: 'Ask every time',
              description: 'Ask before running tools.',
            }),
            createElement(DropdownMenuRadioItem, {
              value: 'auto',
              label: 'Auto',
              description: 'Approve routine actions.',
            }),
          ),
        ),
      ))
    })

    const trigger = container.querySelector('button')
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger?.focus()
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    const auto = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((item) => item.textContent?.includes('Auto'))
    expect(auto).toBeDefined()
    expect(auto?.textContent).toContain('Approve routine actions.')
    await act(async () => {
      auto?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onValueChange).toHaveBeenCalledWith('auto')
  })
})
