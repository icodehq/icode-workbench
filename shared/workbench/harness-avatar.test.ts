import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HarnessAvatar, type HarnessAvatarProps } from '@shared/workbench/harness-avatar'

function render(props: HarnessAvatarProps): string {
  return renderToStaticMarkup(createElement(HarnessAvatar, props))
}

describe('HarnessAvatar', () => {
  it('renders the Claude mark on its warm tile', () => {
    const html = render({ harness: 'claude' })
    expect(html).toContain('role="img"')
    expect(html).toContain('aria-label="Claude Code"')
    expect(html).toContain('#D97757')
    expect(html).toContain('radial-gradient')
  })

  it('renders the Codex mark with its own base', () => {
    const html = render({ harness: 'codex' })
    expect(html).toContain('aria-label="Codex"')
    expect(html).toContain('linearGradient')
    expect(html).toContain('#7A9DFF')
  })

  it('renders glyph tiles for the other core harnesses', () => {
    const labels: Record<string, string> = { opencode: 'OpenCode', pi: 'Pi', shell: 'Shell' }
    for (const [harness, label] of Object.entries(labels)) {
      const html = render({ harness })
      expect(html).toContain('<svg')
      expect(html).toContain(`aria-label="${label}"`)
    }
  })

  it('falls back to a letter tile for unknown harnesses', () => {
    const html = render({ harness: 'zeta' })
    expect(html).toContain('aria-label="zeta"')
    expect(html).toContain('>Z<')
  })

  it('renders the Antigravity mark on its light tile', () => {
    const html = render({ harness: 'antigravity' })
    expect(html).toContain('aria-label="Antigravity"')
    expect(html).toContain('harness-antigravity-')
    expect(html).toContain('linearGradient')
    expect(html).not.toContain('>A<')
  })

  it('uses the requested size', () => {
    expect(render({ harness: 'claude', size: 26 })).toContain('width:26px')
    expect(render({ harness: 'codex', size: 26 })).toContain('width="26"')
  })
})
