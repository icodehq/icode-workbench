import { beforeEach, describe, expect, it } from 'vitest'

import {
  MAX_CHAT_DISCLOSURES,
  readChatDisclosure,
  resetChatDisclosures,
  writeChatDisclosure,
} from './chat-disclosure-store'

beforeEach(() => {
  resetChatDisclosures()
})

describe('chat disclosure store', () => {
  it('remembers a choice by key', () => {
    expect(readChatDisclosure('reasoning:trn_1')).toBeUndefined()
    writeChatDisclosure('reasoning:trn_1', true)
    expect(readChatDisclosure('reasoning:trn_1')).toBe(true)
    writeChatDisclosure('reasoning:trn_1', false)
    expect(readChatDisclosure('reasoning:trn_1')).toBe(false)
  })

  it('keeps the store bounded, evicting the least recently written key', () => {
    for (let index = 0; index < MAX_CHAT_DISCLOSURES; index += 1) {
      writeChatDisclosure(`key-${String(index)}`, true)
    }
    writeChatDisclosure('key-0', true) // refresh the oldest
    writeChatDisclosure('overflow', true)
    expect(readChatDisclosure('key-0')).toBe(true)
    expect(readChatDisclosure('key-1')).toBeUndefined()
    expect(readChatDisclosure('overflow')).toBe(true)
  })
})
