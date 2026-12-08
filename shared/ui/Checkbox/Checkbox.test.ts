import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Checkbox } from './Checkbox'

describe('Checkbox', () => {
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

  function input(): HTMLInputElement {
    const element = container.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(element).not.toBeNull()
    return element as HTMLInputElement
  }

  it('renders a labelled native checkbox', () => {
    const html = renderToStaticMarkup(createElement(Checkbox, { defaultChecked: true },
      'Start without prompts'))
    expect(html).toContain('type="checkbox"')
    expect(html).toContain('checked')
    expect(html).toContain('Start without prompts')
  })

  it('toggles uncontrolled state', async () => {
    await act(async () => {
      root.render(createElement(Checkbox, null, 'Option'))
    })
    expect(input().checked).toBe(false)

    await act(async () => {
      input().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(input().checked).toBe(true)
  })

  it('reports controlled changes without owning the state', async () => {
    const onChange = vi.fn()
    await act(async () => {
      root.render(createElement(Checkbox, { checked: false, onChange }, 'Option'))
    })

    await act(async () => {
      input().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(input().checked).toBe(false)
  })

  it('supports disabled', async () => {
    await act(async () => {
      root.render(createElement(Checkbox, { disabled: true }, 'Option'))
    })
    expect(input().disabled).toBe(true)
  })
})
