import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CsvPreview } from './CsvPreview'

function Harness({ initial, editable = true }: { initial: string; editable?: boolean }) {
  const [value, setValue] = useState(initial)
  return createElement(
    'div',
    null,
    createElement(CsvPreview, {
      source: value,
      path: 'data.csv',
      editable,
      onChange: setValue,
    }),
    createElement('output', { 'data-testid': 'source' }, value),
  )
}

describe('CsvPreview', () => {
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

  async function render(source: string, editable = true): Promise<void> {
    await act(async () => {
      root.render(createElement(Harness, { initial: source, editable }))
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
  }

  function cell(row: number, column: number): HTMLElement | null {
    return container.querySelector<HTMLElement>(
      `[data-csv-row="${row}"][data-csv-column="${column}"]`,
    )
  }

  it('renders the header and rows as a table with delimiter metadata', async () => {
    await render('name,score\nAda,10\nGrace,20\n')
    expect(container.textContent).toContain('name')
    expect(container.textContent).toContain('Ada')
    expect(container.textContent).toContain('2 rows · 2 columns')
    const select = container.querySelector<HTMLSelectElement>('.csv-delimiter select')
    expect(select?.value).toBe('auto')
    expect(select?.selectedOptions[0]?.textContent).toBe('Auto (Comma)')
    expect(cell(0, 1)?.textContent).toBe('score')
    expect(cell(2, 1)?.textContent).toBe('20')
  })

  it('edits a cell inline and serializes only the changed record', async () => {
    await render('name,score\n"Ada",10\nGrace,20\n')
    const target = cell(1, 0)
    expect(target).not.toBeNull()
    await act(async () => {
      target?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    const editor = container.querySelector<HTMLTextAreaElement>('.csv-cell-editor')
    expect(editor).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      )?.set
      setter?.call(editor, 'Ada Lovelace')
      editor?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      editor?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(container.querySelector('[data-testid="source"]')?.textContent)
      .toBe('name,score\n"Ada Lovelace",10\nGrace,20\n')
    expect(cell(1, 0)?.textContent).toBe('Ada Lovelace')
    expect(container.querySelector('.csv-cell-editor')).toBeNull()
  })

  it('supports keyboard selection and editing', async () => {
    await render('a,b\n1,2\n3,4\n')
    const grid = container.querySelector<HTMLElement>('.csv-scroll')
    expect(grid).not.toBeNull()
    await act(async () => {
      grid?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(cell(0, 0)?.getAttribute('data-selected')).toBe('true')
    await act(async () => {
      grid?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(cell(1, 0)?.getAttribute('data-selected')).toBe('true')
    await act(async () => {
      grid?.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }))
    })
    expect(container.querySelector<HTMLTextAreaElement>('.csv-cell-editor')?.value).toBe('1')
  })

  it('shows an error state for oversized tables', async () => {
    await render(`a${','.repeat(5000)}b\n`)
    expect(container.textContent).toContain('This CSV has too many columns to preview.')
    expect(container.querySelector('.csv-scroll')).toBeNull()
    expect(container.querySelector('.csv-footer')).not.toBeNull()
  })

  it('shows an empty state for an empty file', async () => {
    await render('')
    expect(container.textContent).toContain('This file is empty.')
  })
})
