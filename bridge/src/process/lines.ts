import { StringDecoder } from 'node:string_decoder'
import type { Readable } from 'node:stream'

/**
 * Split a byte stream into LF-delimited records without treating Unicode line
 * separators (U+2028/U+2029) as boundaries. JSON strings may contain them.
 */
export function onLines(
  input: Readable,
  onLine: (line: string) => void,
  onEnd?: () => void,
): () => void {
  const decoder = new StringDecoder('utf8')
  let buffer = ''

  const emit = (line: string): void => {
    onLine(line.endsWith('\r') ? line.slice(0, -1) : line)
  }
  const onData = (chunk: Buffer | string): void => {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk)
    let index = buffer.indexOf('\n')
    while (index !== -1) {
      emit(buffer.slice(0, index))
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
    }
  }
  const onDone = (): void => {
    buffer += decoder.end()
    if (buffer !== '') emit(buffer)
    buffer = ''
    onEnd?.()
  }

  input.on('data', onData)
  input.once('end', onDone)
  return () => {
    input.off('data', onData)
    input.off('end', onDone)
  }
}
