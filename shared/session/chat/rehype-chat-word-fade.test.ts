import { describe, expect, it } from 'vitest'

import { rehypeChatWordFade } from './rehype-chat-word-fade'

describe('rehype chat word fade', () => {
  it('wraps words in data-word spans and keeps whitespace', () => {
    const tree: any = {
      type: 'root',
      children: [{
        type: 'element',
        tagName: 'p',
        properties: {},
        children: [{ type: 'text', value: 'hello world' }],
      }],
    }
    rehypeChatWordFade()(tree)
    expect(tree.children[0].children).toMatchObject([
      { type: 'element', tagName: 'span', properties: { dataWord: '' }, children: [{ type: 'text', value: 'hello' }] },
      { type: 'text', value: ' ' },
      { type: 'element', tagName: 'span', properties: { dataWord: '' }, children: [{ type: 'text', value: 'world' }] },
    ])
  })

  it('leaves code blocks whole', () => {
    const tree: any = {
      type: 'root',
      children: [{
        type: 'element',
        tagName: 'pre',
        properties: {},
        children: [{
          type: 'element',
          tagName: 'code',
          properties: {},
          children: [{ type: 'text', value: 'const x = 1' }],
        }],
      }],
    }
    rehypeChatWordFade()(tree)
    expect(tree.children[0].children[0].children).toEqual([
      { type: 'text', value: 'const x = 1' },
    ])
  })
})
