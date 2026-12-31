const MAX_LINES = 40
const MAX_BYTES = 8 * 1024
const MAX_LINE_CHARS = 400

export const MAX_EXIT_REASON_CHARS = 1_800

const ANSI_PATTERN = new RegExp(
  [
    '\\u001B\\[[0-?]*[ -/]*[@-~]',
    '\\u001B\\][^\\u0007]*(?:\\u0007|\\u001B\\\\)',
    '\\u001B[@-Z\\\\-_]',
  ].join('|'),
  'g',
)
const CONTROL_PATTERN = /[\u0000-\u001F\u007F-\u009F]+/g
const SPACE_PATTERN = / +/g

export function sanitizeOutputLine(raw: string): string {
  const plain = raw.replace(ANSI_PATTERN, '').replace(CONTROL_PATTERN, ' ')
  return plain.replace(SPACE_PATTERN, ' ').trim().slice(0, MAX_LINE_CHARS).trim()
}

function lineBytes(line: string): number {
  return Buffer.byteLength(line, 'utf8') + 1
}

/** Bounded ring of the newest sanitized output lines (max 40 lines / 8 KiB). */
export class OutputTail {
  private readonly lines: string[] = []
  private bytes = 0
  private partial = ''
  private partialTruncated = false

  push(chunk: string): void {
    let text = chunk
    while (text.length > 0) {
      const newline = text.indexOf('\n')
      if (newline === -1) {
        this.appendPartial(text)
        return
      }
      this.appendPartial(text.slice(0, newline))
      this.record(this.partial)
      this.partial = ''
      this.partialTruncated = false
      text = text.slice(newline + 1)
    }
  }

  flush(): void {
    if (this.partial === '') return
    this.record(this.partial)
    this.partial = ''
    this.partialTruncated = false
  }

  text(): string {
    this.flush()
    return this.lines.join('\n')
  }

  private appendPartial(text: string): void {
    if (text === '' || this.partialTruncated) return
    const remaining = MAX_LINE_CHARS - this.partial.length
    if (text.length <= remaining) {
      this.partial += text
      return
    }
    this.partial += text.slice(0, remaining)
    this.partialTruncated = true
  }

  private record(raw: string): void {
    const line = sanitizeOutputLine(raw)
    if (line === '') return
    this.lines.push(line)
    this.bytes += lineBytes(line)
    while (
      (this.lines.length > MAX_LINES || this.bytes > MAX_BYTES)
      && this.lines.length > 1
    ) {
      const removed = this.lines.shift()
      if (removed !== undefined) this.bytes -= lineBytes(removed)
    }
  }
}

export function formatAntigravityExitReason(detail: string, tail: string): string {
  const base = `Antigravity exited with ${detail}`
  const trimmed = tail.trim()
  if (trimmed === '') return base
  const text = `${base}: ${trimmed}`
  if (text.length <= MAX_EXIT_REASON_CHARS) return text
  const prefixLength = base.length + 2
  const budget = MAX_EXIT_REASON_CHARS - prefixLength
  if (budget <= 0) return text.slice(0, MAX_EXIT_REASON_CHARS)
  return `${text.slice(0, prefixLength)}${text.slice(text.length - budget)}`
}

export function capReason(text: string, maxChars = MAX_EXIT_REASON_CHARS): string {
  if (text.length <= maxChars) return text
  const marker = ' … '
  const budget = maxChars - marker.length
  const head = Math.ceil(budget / 2)
  const tail = budget - head
  return `${text.slice(0, head)}${marker}${text.slice(text.length - tail)}`
}
