/**
 * File path, file URI and markdown link detection in terminal text.
 *
 * Adapted from Orca (MIT, Copyright (c) 2026 Lovecast Inc.),
 * `shared/terminal/links/terminal-links.ts`, `terminal-file-link-detection-ranges.ts`,
 * `terminal-bare-file-link-detection.ts`, `terminal-file-uri-link.ts`, and
 * `terminal-markdown-file-links.ts`.
 */

import { extractTerminalHttpLinks } from './url-extraction'
import {
  parseFileLinkLocation,
  parseFileUriLink,
  type ParsedTerminalFileLink,
} from './file-link-paths'

const LOCAL_PATH_REGEX =
  /(?:~[\\/]|[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/]|[\p{L}\p{N}\p{M}._-]+[\\/])[\p{L}\p{N}\p{M}._~\-/%+@\\()[\]\u30FB\uFF65\u301C\uFF5E]*(?::\d+)?(?::\d+)?/gu
const FILE_URI_REGEX = /\bfile:\/\/[^\s"'`<>|]{1,2049}/giu
const WORD_TOKEN_REGEX = /[^\s()[\]{}'",;<>|`]+/gu
const QUOTED_PATH_REGEX = /(["'])([^"'\n]{2,4096})\1/gu
const MARKDOWN_LINK_REGEX = /\[[^\]\n]*\]\(([^)\s]+)\)/gu

const LEADING_TRIM_CHARS = new Set(['(', '[', '{', '"', "'"])
const TRAILING_TRIM_CHARS = new Set([')', ']', '}', '"', "'", ',', ';', '.'])
const TRAILING_URI_CHARS = new Set(['.', ',', ';', ':', '!', '?', '>', '"', "'", '`'])
const EXTENSIONLESS_FILENAMES = new Set([
  'Makefile', 'Dockerfile', 'Rakefile', 'Gemfile', 'Procfile', 'LICENSE',
  'README', 'CHANGELOG', 'AUTHORS', 'NOTICE', 'CONTRIBUTING',
])
const URI_PREFIX_CHAR_PATTERN = /^[A-Za-z0-9+./:-]$/u

type DetectedRange = {
  text: string
  startIndex: number
  endIndex: number
}

function hasPathSeparator(text: string): boolean {
  return text.includes('/') || text.includes('\\')
}

function trimRange(value: string, startIndex: number): DetectedRange | null {
  let start = 0
  let end = value.length
  while (start < end && LEADING_TRIM_CHARS.has(value[start] ?? '')) start += 1
  while (end > start && TRAILING_TRIM_CHARS.has(value[end - 1] ?? '')) end -= 1
  if (start >= end) return null
  return { text: value.slice(start, end), startIndex: startIndex + start, endIndex: startIndex + end }
}

function trimUri(value: string): string {
  let end = value.length
  while (end > 0 && TRAILING_URI_CHARS.has(value[end - 1] ?? '')) end -= 1
  return value.slice(0, end)
}

function isInsideUriScheme(lineText: string, range: DetectedRange): boolean {
  if (range.text.includes('://')) return true
  let start = range.startIndex
  while (start > 0 && URI_PREFIX_CHAR_PATTERN.test(lineText[start - 1] ?? '')) start -= 1
  const prefix = lineText.slice(start, range.startIndex)
  return /[A-Za-z][A-Za-z0-9+.-]*:(?:\/\/)?$/u.test(prefix) &&
    (prefix.endsWith('://') || range.text.startsWith('//'))
}

function overlaps(ranges: readonly [number, number][], start: number, end: number): boolean {
  return ranges.some(([left, right]) => start < right && end > left)
}

function parseCandidate(range: DetectedRange): ParsedTerminalFileLink | null {
  const parsed = parseFileLinkLocation(range.text)
  if (parsed === null) return null
  if (parsed.pathText.includes('://')) return null
  return {
    ...parsed,
    startIndex: range.startIndex,
    endIndex: range.endIndex,
    displayText: range.text,
  }
}

function looksLikeFilename(token: string): boolean {
  if (token.length < 2 || token.length > 100) return false
  if (!/^[A-Za-z0-9_][A-Za-z0-9._+-]*$/u.test(token)) return false
  if (/^\d+$/u.test(token)) return false
  if (token.includes('.')) return !/^\.+$/u.test(token)
  return EXTENSIONLESS_FILENAMES.has(token)
}

function detectMarkdownLinks(lineText: string): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = []
  for (const match of lineText.matchAll(MARKDOWN_LINK_REGEX)) {
    const target = match[1] ?? ''
    if (target === '' || /^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith('#')) continue
    const destination = match[0].lastIndexOf(target)
    if (destination < 0) continue
    const startIndex = (match.index ?? 0) + destination
    const link = parseCandidate({
      text: target,
      startIndex,
      endIndex: startIndex + target.length,
    })
    if (link !== null) links.push(link)
  }
  return links
}

function detectFileUris(lineText: string, claimed: readonly [number, number][]): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = []
  for (const match of lineText.matchAll(FILE_URI_REGEX)) {
    const raw = match[0]
    if (raw.length > 2048) continue
    const startIndex = match.index ?? 0
    const trimmed = trimUri(raw)
    if (trimmed === '' || overlaps(claimed, startIndex, startIndex + trimmed.length)) continue
    const parsed = parseFileUriLink(trimmed)
    if (parsed === null) continue
    links.push({
      ...parsed,
      startIndex,
      endIndex: startIndex + trimmed.length,
      displayText: trimmed,
    })
  }
  return links
}

function detectQuotedPaths(lineText: string, claimed: readonly [number, number][]): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = []
  for (const match of lineText.matchAll(QUOTED_PATH_REGEX)) {
    const inner = match[2] ?? ''
    if (inner === '' || inner.includes('://')) continue
    if (!hasPathSeparator(inner) && !looksLikeFilename(inner)) continue
    const quoteIndex = match[0].indexOf(inner)
    if (quoteIndex < 0) continue
    const startIndex = (match.index ?? 0) + quoteIndex
    const endIndex = startIndex + inner.length
    if (overlaps(claimed, startIndex, endIndex)) continue
    const link = parseCandidate({ text: inner, startIndex, endIndex })
    if (link !== null) links.push(link)
  }
  return links
}

function detectLocalPaths(lineText: string, claimed: readonly [number, number][]): ParsedTerminalFileLink[] {
  if (!hasPathSeparator(lineText)) return []
  const links: ParsedTerminalFileLink[] = []
  for (const match of lineText.matchAll(LOCAL_PATH_REGEX)) {
    const rawStart = match.index ?? 0
    const range = trimRange(match[0], rawStart)
    if (range === null || !hasPathSeparator(range.text) || isInsideUriScheme(lineText, range)) continue
    if (overlaps(claimed, range.startIndex, range.endIndex)) continue
    const link = parseCandidate(range)
    if (link !== null) links.push(link)
  }
  return links
}

function detectBareFilenames(lineText: string, claimed: readonly [number, number][]): ParsedTerminalFileLink[] {
  const links: ParsedTerminalFileLink[] = []
  for (const match of lineText.matchAll(WORD_TOKEN_REGEX)) {
    const rawStart = match.index ?? 0
    const range = trimRange(match[0], rawStart)
    if (range === null || range.text.length > 120) continue
    if (overlaps(claimed, range.startIndex, range.endIndex)) continue
    const link = parseCandidate(range)
    if (link === null || !looksLikeFilename(link.pathText)) continue
    links.push(link)
  }
  return links
}

/** All file-like links in a logical terminal line, without host existence checks. */
export function extractTerminalFileLinks(lineText: string): ParsedTerminalFileLink[] {
  if (lineText === '') return []
  const claimed: Array<[number, number]> = extractTerminalHttpLinks(lineText).map(
    (link) => [link.startIndex, link.endIndex],
  )
  const claim = (links: readonly ParsedTerminalFileLink[]): void => {
    for (const link of links) claimed.push([link.startIndex, link.endIndex])
  }
  const markdown = detectMarkdownLinks(lineText)
  claim(markdown)
  const uris = detectFileUris(lineText, claimed)
  claim(uris)
  const quoted = detectQuotedPaths(lineText, claimed)
  claim(quoted)
  const local = detectLocalPaths(lineText, claimed)
  claim(local)
  const bare = detectBareFilenames(lineText, claimed)
  return [...markdown, ...uris, ...quoted, ...local, ...bare].sort(
    (left, right) => left.startIndex - right.startIndex || right.endIndex - left.endIndex,
  )
}
