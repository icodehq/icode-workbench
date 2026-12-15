/**
 * Delimiter sniffing adapted from Orca's MIT-licensed CSV viewer, trimmed to
 * the delimiter choices iCode exposes (comma, semicolon, tab).
 */

export const CSV_DELIMITER_SNIFF_SCAN_CODE_UNITS = 64 * 1024

function isCsvSniffWhitespace(codeUnit: number): boolean {
  return (
    codeUnit === 0x09 ||
    codeUnit === 0x0b ||
    codeUnit === 0x0c ||
    codeUnit === 0x20 ||
    codeUnit === 0xa0
  )
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let count = 0
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1
      } else {
        inQuotes = !inQuotes
      }
      continue
    }
    if (!inQuotes && ch === delimiter) count += 1
  }
  return count
}

function findFirstNonEmptyLine(text: string): string {
  const scanLength = Math.min(text.length, CSV_DELIMITER_SNIFF_SCAN_CODE_UNITS)
  let lineStart = 0
  let lineHasContent = false
  for (let index = 0; index < scanLength; index += 1) {
    const codeUnit = text.charCodeAt(index)
    if (codeUnit === 10 || codeUnit === 13) {
      if (lineHasContent) return text.slice(lineStart, index)
      if (codeUnit === 13 && index + 1 < scanLength && text.charCodeAt(index + 1) === 10) {
        index += 1
      }
      lineStart = index + 1
      lineHasContent = false
      continue
    }
    if (!lineHasContent && !isCsvSniffWhitespace(codeUnit)) lineHasContent = true
  }
  return lineHasContent ? text.slice(lineStart, scanLength) : ''
}

function hasConsistentExistingColumns(text: string, delimiter: string): boolean {
  const scanLength = Math.min(text.length, CSV_DELIMITER_SNIFF_SCAN_CODE_UNITS)
  const records: { delimiters: number; semicolons: number }[] = []
  let delimiters = 0
  let semicolons = 0
  let inQuotes = false
  let fieldIsEmpty = true
  let hasContent = false
  const pushRecord = (): void => {
    if (hasContent) records.push({ delimiters, semicolons })
    delimiters = 0
    semicolons = 0
    fieldIsEmpty = true
    hasContent = false
  }
  for (let index = 0; index < scanLength && records.length < 8; index += 1) {
    const ch = text[index]
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"' && index + 1 < scanLength) {
          fieldIsEmpty = false
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        fieldIsEmpty = false
      }
      continue
    }
    if (ch === '"' && fieldIsEmpty) {
      inQuotes = true
      hasContent = true
      continue
    }
    if (ch === '\r' || ch === '\n') {
      pushRecord()
      if (ch === '\r' && text[index + 1] === '\n') index += 1
      continue
    }
    if (ch === delimiter) {
      delimiters += 1
      fieldIsEmpty = true
    } else {
      fieldIsEmpty = false
    }
    if (ch === ';') semicolons += 1
    hasContent ||= !isCsvSniffWhitespace(text.charCodeAt(index))
  }
  if (scanLength === text.length && records.length < 8 && !inQuotes) pushRecord()
  const first = records[0]
  return Boolean(
    first &&
    first.delimiters > 0 &&
    records.length > 1 &&
    records.every((record) => record.delimiters === first.delimiters) &&
    records.some((record) => record.semicolons !== first.semicolons),
  )
}

/** Pick the delimiter the table viewer should parse a CSV/TSV file with. */
export function detectCsvDelimiter(filePath: string, content: string): string {
  if (filePath.toLowerCase().endsWith('.tsv')) return '\t'
  let text = content
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const firstLine = findFirstNonEmptyLine(text)
  const tabs = countDelimiterOutsideQuotes(firstLine, '\t')
  const semicolons = countDelimiterOutsideQuotes(firstLine, ';')
  const commas = countDelimiterOutsideQuotes(firstLine, ',')
  const existing = tabs > commas ? '\t' : ','
  if (semicolons > commas && semicolons > tabs) {
    return hasConsistentExistingColumns(text, existing) ? existing : ';'
  }
  return existing
}
