const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const LOOKUP: Record<string, number> = Object.fromEntries(
  Array.from(ALPHABET).map((char, index) => [char, index]),
)

function decodeChar(char: string): number {
  if (char === '-' || char === '_') return -1
  const value = LOOKUP[char]
  if (value === undefined) throw new Error('invalid base64 character')
  return value
}

export function base64Encode(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    const triple = (a << 16) | (b << 8) | c
    out += ALPHABET[(triple >> 18) & 63]
    out += ALPHABET[(triple >> 12) & 63]
    out += i + 1 < bytes.length ? ALPHABET[(triple >> 6) & 63] : '='
    out += i + 2 < bytes.length ? ALPHABET[triple & 63] : '='
  }
  return out
}

export function base64Decode(value: string): Uint8Array {
  const cleaned = value.replace(/\s+/gu, '')
  const padded = cleaned.length % 4 === 0 ? cleaned : cleaned.padEnd(cleaned.length + (4 - (cleaned.length % 4)), '=')
  const bytes: number[] = []
  for (let i = 0; i < padded.length; i += 4) {
    const c0 = padded[i] ?? ''
    const c1 = padded[i + 1] ?? ''
    const c2 = padded[i + 2] ?? ''
    const c3 = padded[i + 3] ?? ''
    if (c0 === '' || c1 === '') throw new Error('invalid base64 length')
    const n0 = valueOfChar(c0)
    const n1 = valueOfChar(c1)
    const n2 = c2 === '=' ? 0 : valueOfChar(c2)
    const n3 = c3 === '=' ? 0 : valueOfChar(c3)
    const triple = (n0 << 18) | (n1 << 12) | (n2 << 6) | n3
    bytes.push((triple >> 16) & 255)
    if (c2 !== '=') bytes.push((triple >> 8) & 255)
    if (c3 !== '=') bytes.push(triple & 255)
  }
  return Uint8Array.from(bytes)
}

function valueOfChar(char: string): number {
  if (char === '-' || char === '_') {
    return char === '-' ? 62 : 63
  }
  const value = decodeChar(char)
  if (value < 0) throw new Error('invalid base64 character')
  return value
}

export function base64UrlEncode(bytes: Uint8Array): string {
  return base64Encode(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

export function base64UrlDecode(value: string): Uint8Array {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/')
  const padding = (4 - (normalized.length % 4)) % 4
  return base64Decode(normalized + '='.repeat(padding))
}
