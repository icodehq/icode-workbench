import { describe, expect, it } from 'vitest'

import {
  OFFICE_PREVIEW_MAX_BYTES,
  isMacroOfficePath,
  isOfficePath,
  isOfficeZipKind,
  officeFamilyForKind,
  officeKindForPath,
} from './office-kinds'

describe('officeKindForPath', () => {
  it('classifies the supported extensions case-insensitively', () => {
    expect(officeKindForPath('report.docx')).toBe('docx')
    expect(officeKindForPath('docs/Book.XLSX')).toBe('xlsx')
    expect(officeKindForPath('docs\\Macro.XLSM')).toBe('xlsm')
    expect(officeKindForPath('data.xlsb')).toBe('xlsb')
    expect(officeKindForPath('legacy.xls')).toBe('xls')
    expect(officeKindForPath('sheet.ods')).toBe('ods')
    expect(officeKindForPath('slides.PPTX')).toBe('pptx')
    expect(officeKindForPath('macro.pptm')).toBe('pptm')
    expect(officeKindForPath('show.ppsx')).toBe('ppsx')
    expect(officeKindForPath('template.potm')).toBe('potm')
  })

  it('rejects legacy, macro-only, and unknown paths', () => {
    expect(officeKindForPath('report.doc')).toBeNull()
    expect(officeKindForPath('slides.ppt')).toBeNull()
    expect(officeKindForPath('report.docx.bak')).toBeNull()
    expect(officeKindForPath('.docx')).toBeNull()
    expect(officeKindForPath('docs')).toBeNull()
    expect(isOfficePath('README.md')).toBe(false)
  })

  it('maps kinds to renderer families', () => {
    expect(officeFamilyForKind('docx')).toBe('docx')
    expect(officeFamilyForKind('xlsx')).toBe('xlsx')
    expect(officeFamilyForKind('xls')).toBe('xlsx')
    expect(officeFamilyForKind('ods')).toBe('xlsx')
    expect(officeFamilyForKind('pptx')).toBe('pptx')
    expect(officeFamilyForKind('potm')).toBe('pptx')
    expect(isOfficeZipKind('docx')).toBe(true)
    expect(isOfficeZipKind('xls')).toBe(false)
  })

  it('detects macro-capable formats', () => {
    expect(isMacroOfficePath('report.docm')).toBe(true)
    expect(isMacroOfficePath('book.xlsm')).toBe(true)
    expect(isMacroOfficePath('data.xlsb')).toBe(true)
    expect(isMacroOfficePath('show.pptm')).toBe(true)
    expect(isMacroOfficePath('report.docx')).toBe(false)
    expect(isMacroOfficePath('report.pdf')).toBe(false)
  })

  it('exposes a 64 MiB preview cap', () => {
    expect(OFFICE_PREVIEW_MAX_BYTES).toBe(64 * 1024 * 1024)
  })
})
