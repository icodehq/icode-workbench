import { afterEach, describe, expect, it } from 'vitest'

import { appBaseURL, pdfVendorURL } from './pdf-urls'

function setDocumentBase(href: string): void {
  for (const base of document.head.querySelectorAll('base')) base.remove()
  const base = document.createElement('base')
  base.href = href
  document.head.prepend(base)
}

describe('pdf asset URLs', () => {
  afterEach(() => {
    for (const base of document.head.querySelectorAll('base')) base.remove()
  })

  it('resolves the app root', () => {
    setDocumentBase('http://127.0.0.1:5175/')
    expect(appBaseURL().href).toBe('http://127.0.0.1:5175/')
    expect(pdfVendorURL('cmaps/')).toBe('http://127.0.0.1:5175/vendor/pdfjs/cmaps/')
  })

  it('preserves a web context path', () => {
    setDocumentBase('https://icode.example.com/icode/')
    expect(pdfVendorURL('wasm/')).toBe('https://icode.example.com/icode/vendor/pdfjs/wasm/')
  })

  it('drops the document filename', () => {
    setDocumentBase('http://127.0.0.1:5175/index.html')
    expect(pdfVendorURL('standard_fonts/')).toBe(
      'http://127.0.0.1:5175/vendor/pdfjs/standard_fonts/',
    )
  })

  it('resolves assets under the desktop custom scheme', () => {
    setDocumentBase('icode://app/index.html')
    expect(appBaseURL().href).toBe('icode://app/')
    expect(pdfVendorURL('build/pdf.worker.min.mjs')).toBe(
      'icode://app/vendor/pdfjs/build/pdf.worker.min.mjs',
    )
  })
})
