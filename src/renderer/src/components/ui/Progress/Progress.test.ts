import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { clampProgress, Progress } from './index'

describe('clampProgress', () => {
  it('clamps into 0–100 and treats non-finite values as zero', () => {
    expect(clampProgress(42)).toBe(42)
    expect(clampProgress(-5)).toBe(0)
    expect(clampProgress(120)).toBe(100)
    expect(clampProgress(Number.NaN)).toBe(0)
    expect(clampProgress(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('Progress', () => {
  it('renders a determinate bar with the clamped value', () => {
    const html = renderToStaticMarkup(
      createElement(Progress, { value: 42, label: 'Downloading' })
    )
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-valuenow="42"')
    expect(html).toContain('aria-valuemin="0"')
    expect(html).toContain('aria-valuemax="100"')
    expect(html).toContain('aria-label="Downloading"')
    expect(html).toContain('width:42%')
    expect(html).toContain('data-state="determinate"')
  })

  it('clamps out-of-range values before announcing them', () => {
    const high = renderToStaticMarkup(createElement(Progress, { value: 140, label: 'High' }))
    const low = renderToStaticMarkup(createElement(Progress, { value: -10, label: 'Low' }))
    expect(high).toContain('aria-valuenow="100"')
    expect(high).toContain('width:100%')
    expect(low).toContain('aria-valuenow="0"')
    expect(low).toContain('width:0%')
  })

  it('omits the value when indeterminate', () => {
    const html = renderToStaticMarkup(
      createElement(Progress, { value: null, label: 'Preparing' })
    )
    expect(html).not.toContain('aria-valuenow')
    expect(html).toContain('data-state="indeterminate"')
    expect(html).toContain('icode-progress-indeterminate')
  })

  it('supports a labelled-by reference and a spoken value', () => {
    const html = renderToStaticMarkup(
      createElement(Progress, {
        value: 10,
        labelledBy: 'clone-phase',
        valueText: 'one of ten files'
      })
    )
    expect(html).toContain('aria-labelledby="clone-phase"')
    expect(html).toContain('aria-valuetext="one of ten files"')
  })

  it('exposes the md height', () => {
    const html = renderToStaticMarkup(
      createElement(Progress, { value: 1, size: 'md', label: 'Bar' })
    )
    expect(html).toContain('h-1.5')
  })
})
