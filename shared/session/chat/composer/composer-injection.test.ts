import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  injectComposerText,
  resetComposerInjectionForTests,
  subscribeComposerText,
} from './composer-injection'

describe('composer text injection', () => {
  afterEach(() => resetComposerInjectionForTests())

  it('delivers text only to the matching host and session', () => {
    const first = vi.fn((text: string) => text.length > 0)
    const second = vi.fn(() => true)
    const unsubscribeFirst = subscribeComposerText('hst_1', 'ses_1', first)
    subscribeComposerText('hst_1', 'ses_2', second)

    expect(injectComposerText('hst_1', 'ses_1', '## Design Feedback')).toBe(true)
    expect(first).toHaveBeenCalledWith('## Design Feedback')
    expect(second).not.toHaveBeenCalled()
    expect(injectComposerText('hst_2', 'ses_1', 'nope')).toBe(false)
    expect(injectComposerText('hst_1', 'ses_1', '')).toBe(false)

    unsubscribeFirst()
    expect(injectComposerText('hst_1', 'ses_1', 'after')).toBe(false)
  })

  it('reports false when the composer rejects the draft', () => {
    subscribeComposerText('hst_1', 'ses_1', () => false)
    expect(injectComposerText('hst_1', 'ses_1', 'busy')).toBe(false)
  })
})
