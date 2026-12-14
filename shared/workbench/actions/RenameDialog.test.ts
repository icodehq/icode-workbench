import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import { RenameDialog } from '@shared/workbench/actions/RenameDialog'

describe('RenameDialog', () => {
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

  async function render(props: {
    onClose?: () => void
    onSubmit?: (value: string) => Promise<void>
    initialValue?: string
  } = {}) {
    await act(async () => {
      root.render(createElement(RenameDialog, {
        open: true,
        title: 'Rename session',
        label: 'Session title',
        initialValue: props.initialValue ?? 'Old title',
        onClose: props.onClose ?? (() => {}),
        onSubmit: props.onSubmit ?? (async () => {}),
      }))
    })
  }

  function input(): HTMLInputElement {
    const element = document.querySelector<HTMLInputElement>('[role="dialog"] input')
    expect(element).not.toBeNull()
    return element as HTMLInputElement
  }

  async function change(value: string) {
    const element = input()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(element, value)
    await act(async () => {
      element.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function submit() {
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')
    expect(form).not.toBeNull()
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  }

  it('prefills the current value and focuses the input', async () => {
    await render()
    expect(input().value).toBe('Old title')
  })

  it('rejects an empty name without submitting', async () => {
    const onSubmit = vi.fn(async () => {})
    await render({ onSubmit })

    await change('   ')
    await submit()

    expect(onSubmit).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')?.textContent)
      .toContain('Session title cannot be empty.')
  })

  it('closes without submitting when the name is unchanged', async () => {
    const onSubmit = vi.fn(async () => {})
    const onClose = vi.fn()
    await render({ onSubmit, onClose })

    await submit()

    expect(onSubmit).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('submits the trimmed name and closes', async () => {
    const onSubmit = vi.fn(async () => {})
    const onClose = vi.fn()
    await render({ onSubmit, onClose })

    await change('  New title  ')
    await submit()

    expect(onSubmit).toHaveBeenCalledWith('New title')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the dialog open and shows an API error', async () => {
    const onSubmit = vi.fn(async () => {
      throw new ApiError(409, 'session_not_found', 'This session no longer exists.')
    })
    const onClose = vi.fn()
    await render({ onSubmit, onClose })

    await change('New title')
    await submit()

    expect(onClose).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')?.textContent)
      .toContain('This session no longer exists.')
  })
})
