import { describe, expect, it } from 'vitest'

import { appendChatQuote, formatChatQuote } from './quote'

describe('chat quotes', () => {
  it('formats each selected line as a Markdown blockquote', () => {
    expect(formatChatQuote('first line\n\nsecond line\n')).toBe(
      '> first line\n>\n> second line\n\n',
    )
  })

  it('appends after existing draft text without sending it', () => {
    expect(appendChatQuote('', '> one\n\n')).toBe('> one\n\n')
    expect(appendChatQuote('typed text\n\n', '> one\n\n')).toBe('typed text\n\n> one\n\n')
  })
})
