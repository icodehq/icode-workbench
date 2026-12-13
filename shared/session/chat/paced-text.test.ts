import { describe, expect, it } from 'vitest'

import {
  advancePacedText,
  arrivePacedText,
  pacedTextAppended,
  pacedTextEnd,
  receivePacedText,
  startPacedText,
  type PacedText,
} from './paced-text'

const empty: PacedText = { source: '', shown: 0, arrivals: [] }

describe('paced text', () => {
  it('snaps the visible prefix to a word boundary while a word is partial', () => {
    expect(pacedTextEnd('hello world', 2, true)).toBe(5)
    expect(pacedTextEnd('hello world', 5, true)).toBe(5)
    expect(pacedTextEnd('hello world', 8, true)).toBe(6)
    expect(pacedTextEnd('hello world', 8, false)).toBe(11)
  })

  it('reveals each arrival over the reveal window', () => {
    const arrived = arrivePacedText(empty, 'hello world', 1000)
    // A word followed by a space is complete, so its start reveals it whole.
    expect(advancePacedText(arrived, 1000).shown).toBe(5)
    expect(advancePacedText(arrived, 1175).shown).toBe(5)
    expect(advancePacedText(arrived, 1350).shown).toBe(11)
  })

  it('holds a partial word until its deadline even when the position reaches it', () => {
    const arrived = arrivePacedText(empty, 'hello world', 0)
    const halfway = advancePacedText(arrived, 300)
    expect(halfway.shown).toBe(6)
  })

  it('keeps later arrivals at their own deadline', () => {
    const first = advancePacedText(arrivePacedText(empty, 'alpha', 0), 350)
    const second = arrivePacedText(first, 'alpha beta', 400)
    expect(advancePacedText(second, 500).shown).toBe(6)
    expect(advancePacedText(second, 750).shown).toBe(10)
  })

  it('starts a streaming reply at zero and a settled one fully shown', () => {
    expect(startPacedText('hello', true, undefined, 0).shown).toBe(0)
    expect(startPacedText('hello', false, undefined, 0).shown).toBe(5)
  })

  it('shows text that arrived while unmounted without extra latency', () => {
    const remembered = advancePacedText(arrivePacedText(empty, 'hel', 0), 350)
    const resumed = startPacedText('hello', true, remembered, 400)
    expect(resumed.shown).toBe(5)
  })

  it('finishes a remembered tail when the live row settles', () => {
    const live = advancePacedText(arrivePacedText(empty, 'hello world', 0), 100)
    const settled = startPacedText('hello world', false, live, 200)
    expect(settled.shown).toBeGreaterThanOrEqual(live.shown)
    expect(settled.shown).toBeLessThan(11)
    expect(advancePacedText(settled, 400).shown).toBe(11)
  })

  it('treats reduced motion as immediate', () => {
    const next = receivePacedText(empty, 'hello world', true, true, 0)
    expect(next.shown).toBe(11)
  })

  it('continues a reveal after streaming ends when more text arrived', () => {
    const live = advancePacedText(arrivePacedText(empty, 'hello', 0), 100)
    expect(pacedTextAppended(live, 'hello world')).toBe(true)
    const settled = receivePacedText(live, 'hello world', false, false, 200)
    expect(settled.shown).toBeLessThan(11)
    expect(advancePacedText(settled, 550).shown).toBe(11)
  })
})
