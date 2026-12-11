import { GlobalWorkerOptions } from 'pdfjs-dist'

import { pdfVendorURL } from './pdf-urls'

export { appBaseURL, pdfVendorURL } from './pdf-urls'

/** Point pdf.js at the worker the Vite plugin copies into the bundle. */
export function configurePdfWorker(): void {
  if (GlobalWorkerOptions.workerSrc !== '') return
  GlobalWorkerOptions.workerSrc = pdfVendorURL('build/pdf.worker.min.mjs')
}
