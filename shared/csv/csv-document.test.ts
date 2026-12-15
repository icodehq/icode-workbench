import { describe, expect, it } from 'vitest'

import { detectCsvDelimiter } from './csv-delimiter'
import {
  CsvDocumentError,
  parseCsvDocument,
  serializeCsvSource,
  updateCsvCell,
} from './csv-document'

describe('detectCsvDelimiter', () => {
  it('uses tabs for TSV files and detects common CSV delimiters', () => {
    expect(detectCsvDelimiter('data.tsv', 'a\tb\n1\t2')).toBe('\t')
    expect(detectCsvDelimiter('data.csv', 'name,age\nAda,36')).toBe(',')
    expect(detectCsvDelimiter('data.csv', 'name;age\nAda;36')).toBe(';')
    expect(detectCsvDelimiter('data.csv', '\n"a,b";c\n1;2')).toBe(';')
  })

  it('keeps commas when the header contains a semicolon in a quoted field', () => {
    expect(detectCsvDelimiter('data.csv', 'name,note\nAda,"a;b"')).toBe(',')
  })
})

describe('parseCsvDocument', () => {
  it('parses quoted fields, escaped quotes, embedded newlines, and line endings', () => {
    const source = '﻿name,note\r\nAda,"hello, ""world"""\r\nGrace,"line 1\nline 2"\r\n'
    const document = parseCsvDocument(source, ',')
    expect(document.rows).toEqual([
      ['name', 'note'],
      ['Ada', 'hello, "world"'],
      ['Grace', 'line 1\nline 2'],
    ])
    expect(document.columnCount).toBe(2)
    expect(document.bom).toBe('﻿')
    expect(document.lineEnding).toBe('\r\n')
    expect(document.trailingNewline).toBe(true)
  })

  it('handles empty files and ragged rows', () => {
    expect(parseCsvDocument('', ',').rows).toEqual([])
    const ragged = parseCsvDocument('a,b,c\n1\n2,3', ',')
    expect(ragged.rows).toEqual([['a', 'b', 'c'], ['1'], ['2', '3']])
    expect(ragged.columnCount).toBe(3)
    expect(ragged.trailingNewline).toBe(false)
  })

  it('rejects oversized column counts', () => {
    const huge = `a${','.repeat(5000)}b`
    expect(() => parseCsvDocument(huge, ',')).toThrow(CsvDocumentError)
  })

  it('parses TSV with a custom delimiter', () => {
    const document = parseCsvDocument('a\tb\n1\t2\n', '\t')
    expect(document.rows).toEqual([['a', 'b'], ['1', '2']])
    expect(document.columnCount).toBe(2)
  })
})

describe('updateCsvCell', () => {
  it('rewrites only the edited record and preserves quoting, BOM, and line endings', () => {
    const source = '﻿name,score\r\n"Ada",10\r\nGrace,"20"\r\n'
    const document = parseCsvDocument(source, ',')
    const next = updateCsvCell(document, 1, 1, '11')
    expect(next).toBe('﻿name,score\r\n"Ada",11\r\nGrace,"20"\r\n')
  })

  it('quotes edited values when they contain delimiters, quotes, or newlines', () => {
    const document = parseCsvDocument('a,b\n1,2\n', ',')
    expect(updateCsvCell(document, 1, 1, 'x,y')).toBe('a,b\n1,"x,y"\n')
    expect(updateCsvCell(document, 1, 1, 'say "hi"')).toBe('a,b\n1,"say ""hi"""\n')
    expect(updateCsvCell(document, 1, 1, 'two\nlines')).toBe('a,b\n1,"two\nlines"\n')
  })

  it('can fill a missing cell at the end of a short row', () => {
    const document = parseCsvDocument('a,b,c\n1,2\n', ',')
    expect(updateCsvCell(document, 1, 2, '3')).toBe('a,b,c\n1,2,3\n')
  })

  it('returns the same source for unchanged or missing cells', () => {
    const source = 'a,b\n1,2\n'
    const document = parseCsvDocument(source, ',')
    expect(updateCsvCell(document, 1, 0, '1')).toBe(source)
    expect(() => updateCsvCell(document, 5, 0, 'x')).toThrow(CsvDocumentError)
  })
})

describe('serializeCsvSource', () => {
  it('serializes values with the selected delimiter and metadata', () => {
    expect(serializeCsvSource([['a', 'b,c'], ['1', '2']], {
      delimiter: ',',
      lineEnding: '\r\n',
      trailingNewline: true,
      bom: '﻿',
    })).toBe('﻿a,"b,c"\r\n1,2\r\n')
  })
})
