import { PDFDataRangeTransport } from 'pdfjs-dist'

import type { PdfRangeReader } from './pdf-range'

/**
 * Bridges pdf.js range requests to the host's bounded `file.range` reads.
 *
 * pdf.js expects exactly one `onDataRange` per `requestDataRange`, so the
 * reader assembles the whole requested window before handing it over.
 */
export class PdfRangeTransport extends PDFDataRangeTransport {
  private aborted = false
  private readonly controller = new AbortController()

  constructor(
    length: number,
    private readonly read: PdfRangeReader,
    private readonly onFailure: (error: unknown) => void,
  ) {
    super(length, null)
  }

  override requestDataRange(begin: number, end: number): void {
    void this.read(begin, end, this.controller.signal)
      .then((chunk) => {
        if (!this.aborted) this.onDataRange(begin, chunk)
      })
      .catch((error: unknown) => {
        // pdf.js has no range-failure callback; without this it waits forever.
        if (!this.aborted) this.onFailure(error)
      })
  }

  override abort(): void {
    this.aborted = true
    this.controller.abort()
  }
}
