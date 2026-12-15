import { afterEach, describe, expect, it } from 'vitest'

import { readChatQuotableSelection, readChatSelection } from './quote-selection'

function select(element: Element): void {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

describe('chat selection helpers', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges()
    document.body.replaceChildren()
  })

  it('quotes only assistant prose marked as a quote source', () => {
    const root = document.createElement('div')
    const assistant = document.createElement('div')
    assistant.setAttribute('data-chat-quote-source', '')
    assistant.textContent = 'Quoted assistant prose'
    const user = document.createElement('div')
    user.textContent = 'User prompt'
    root.append(assistant, user)
    document.body.append(root)

    select(assistant)
    expect(readChatQuotableSelection(root)?.text).toBe('Quoted assistant prose')
    expect(readChatSelection(root)).toBe('Quoted assistant prose')

    select(user)
    expect(readChatQuotableSelection(root)).toBeNull()
    expect(readChatSelection(root)).toBe('User prompt')
  })

  it('returns null when selection sits outside the transcript root', () => {
    const root = document.createElement('div')
    const outside = document.createElement('p')
    outside.textContent = 'Elsewhere'
    document.body.append(root, outside)
    select(outside)
    expect(readChatSelection(root)).toBe('')
    expect(readChatQuotableSelection(root)).toBeNull()
  })
})
