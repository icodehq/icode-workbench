import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { Session } from '@shared/client/types/session'

import { ChatEmpty } from './ChatEmpty'

const translate = (key: string): string => key

function render(harness: string | undefined): string {
  const session = harness === undefined
    ? null
    : ({ harness } as Session)
  return renderToStaticMarkup(createElement(ChatEmpty, { session, translate }))
}

describe('ChatEmpty', () => {
  it('draws the harness mark instead of a letter for core harnesses', () => {
    const claude = render('claude')
    expect(claude).toContain('aria-label="Claude Code"')
    expect(claude).toContain('#D97757')
    expect(claude).not.toMatch(/>C<\/span>/u)

    const codex = render('codex')
    expect(codex).toContain('aria-label="Codex"')
    expect(codex).toContain('linearGradient')
  })

  it('keeps the letter fallback for unknown harnesses', () => {
    const html = render('zeta')
    expect(html).toContain('aria-label="zeta"')
    expect(html).toContain('>Z<')
  })
})
