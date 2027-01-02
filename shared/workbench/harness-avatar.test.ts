import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HarnessAvatar, type HarnessAvatarProps } from '@shared/workbench/harness-avatar'

function render(props: HarnessAvatarProps): string {
  return renderToStaticMarkup(createElement(HarnessAvatar, props))
}

const SHARED_TILE =
  'background-color:var(--ic-surface);box-shadow:inset 0 0 0 1px var(--ic-border)'

describe('HarnessAvatar', () => {
  it('renders the Claude mark on the shared neutral tile', () => {
    const html = render({ harness: 'claude' })
    expect(html).toContain('role="img"')
    expect(html).toContain('aria-label="Claude Code"')
    expect(html).toContain('#D97757')
    expect(html).toContain(SHARED_TILE)
    expect(html).not.toContain('radial-gradient')
  })

  it('renders the Codex mark on the same tile without a baked white background', () => {
    const html = render({ harness: 'codex' })
    expect(html).toContain('aria-label="Codex"')
    expect(html).toContain('linearGradient')
    expect(html).toContain('#7A9DFF')
    expect(html).toContain(SHARED_TILE)
    expect(html).not.toContain('fill="#fff"')
  })

  it('renders glyph marks for the other core harnesses on the same tile', () => {
    const labels: Record<string, string> = { opencode: 'OpenCode', pi: 'Pi', shell: 'Shell' }
    for (const [harness, label] of Object.entries(labels)) {
      const html = render({ harness })
      expect(html).toContain('<svg')
      expect(html).toContain(`aria-label="${label}"`)
      expect(html).toContain(SHARED_TILE)
    }
    expect(render({ harness: 'opencode' })).toContain('#9a86ff')
  })

  it('falls back to a letter tile for unknown harnesses', () => {
    const html = render({ harness: 'zeta' })
    expect(html).toContain('aria-label="zeta"')
    expect(html).toContain('>Z<')
    expect(html).toContain(SHARED_TILE)
  })

  it('renders the Antigravity mark on the shared tile', () => {
    const html = render({ harness: 'antigravity' })
    expect(html).toContain('aria-label="Antigravity"')
    expect(html).toContain('harness-antigravity-')
    expect(html).toContain('linearGradient')
    expect(html).toContain(SHARED_TILE)
    expect(html).not.toContain('>A<')
  })

  it('uses the requested size for the tile and scales the mark inside it', () => {
    const claude = render({ harness: 'claude', size: 26 })
    expect(claude).toContain('width:26px')
    expect(claude).toContain('height:26px')
    expect(claude).toContain('width="19"')
    const codex = render({ harness: 'codex', size: 26 })
    expect(codex).toContain('width:26px')
    expect(codex).toContain('width="19"')
  })
})
