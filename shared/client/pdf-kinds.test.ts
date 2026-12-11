import { describe, expect, it } from 'vitest'

import { isPdfPath } from './pdf-kinds'

describe('isPdfPath', () => {
  it('accepts PDF extensions case-insensitively', () => {
    expect(isPdfPath('report.pdf')).toBe(true)
    expect(isPdfPath('docs/Guide.PDF')).toBe(true)
    expect(isPdfPath('docs\\Spec.Pdf')).toBe(true)
  })

  it('rejects other files and directories', () => {
    expect(isPdfPath('.pdf')).toBe(false)
    expect(isPdfPath('report.pdfx')).toBe(false)
    expect(isPdfPath('report.pdf/README')).toBe(false)
    expect(isPdfPath('report')).toBe(false)
    expect(isPdfPath('report.txt')).toBe(false)
  })
})
