import { describe, expect, it } from 'vitest'
import {
  MAX_EXIT_REASON_CHARS,
  OutputTail,
  capReason,
  formatAntigravityExitReason,
  sanitizeOutputLine,
} from './output-tail'

describe('OutputTail', () => {
  it('strips ANSI escapes and control characters, trims, and truncates long lines', () => {
    expect(sanitizeOutputLine('\u001B[31mError:\u001B[0m bad\u0007 state\r')).toBe('Error: bad state')
    expect(sanitizeOutputLine(`prefix-${'x'.repeat(600)}-suffix`)).toBe(
      `prefix-${'x'.repeat(400 - 'prefix-'.length)}`,
    )
    expect(sanitizeOutputLine('   \u0000\u001B[0m  ')).toBe('')
  })

  it('keeps the last 40 lines and drops older output', () => {
    const tail = new OutputTail()
    for (let index = 0; index < 60; index += 1) {
      tail.push(`line-${index}\n`)
    }
    const text = tail.text()
    const lines = text.split('\n')
    expect(lines).toHaveLength(40)
    expect(lines[0]).toBe('line-20')
    expect(lines[39]).toBe('line-59')
  })

  it('stays under the 8 KiB byte bound', () => {
    const tail = new OutputTail()
    for (let index = 0; index < 100; index += 1) {
      tail.push(`${index}:${'z'.repeat(300)}\n`)
    }
    const text = tail.text()
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(8 * 1024)
    expect(text).toContain('99:')
    expect(text.split('\n')[0]?.startsWith('0:')).toBe(false)
  })

  it('bounds a huge line that never ends with a newline', () => {
    const tail = new OutputTail()
    tail.push('a'.repeat(100_000))
    const text = tail.text()
    expect(text).toHaveLength(400)
    expect(text).toBe('a'.repeat(400))
  })

  it('handles CRLF and partial chunks', () => {
    const tail = new OutputTail()
    tail.push('first\r\nsec')
    tail.push('ond line\r\nthird')
    tail.flush()
    expect(tail.text()).toBe('first\nsecond line\nthird')
  })
})

describe('exit reason formatting', () => {
  it('keeps the exact legacy message when the tail is empty', () => {
    expect(formatAntigravityExitReason('code 1', '')).toBe('Antigravity exited with code 1')
    expect(formatAntigravityExitReason('signal SIGTERM', '  ')).toBe(
      'Antigravity exited with signal SIGTERM',
    )
  })

  it('appends the stderr tail after the exit detail', () => {
    expect(formatAntigravityExitReason('code 1', 'line one\nline two')).toBe(
      'Antigravity exited with code 1: line one\nline two',
    )
  })

  it('caps long reasons while preserving the prefix and newest tail', () => {
    const lines = Array.from(
      { length: 40 },
      (_, index) => `line-${String(index).padStart(2, '0')}-${'z'.repeat(200)}`,
    )
    const reason = formatAntigravityExitReason('code 1', lines.join('\n'))
    expect(reason.length).toBeLessThanOrEqual(MAX_EXIT_REASON_CHARS)
    expect(reason.startsWith('Antigravity exited with code 1: ')).toBe(true)
    expect(reason.endsWith(lines[39]!)).toBe(true)
  })

  it('caps combined restart reasons from both ends', () => {
    const reason = capReason(`${'start-'.repeat(400)}${'end-'.repeat(400)}`)
    expect(reason.length).toBeLessThanOrEqual(MAX_EXIT_REASON_CHARS)
    expect(reason.startsWith('start-')).toBe(true)
    expect(reason.endsWith('end-end-end-end-')).toBe(true)
    expect(reason).toContain(' … ')
  })
})
