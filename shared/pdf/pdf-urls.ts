/**
 * Resolve a URL under the app base. Handles `/`, a web context path such as
 * `/icode/`, `icode://app/index.html`, and Vite's relative base.
 */
export function appBaseURL(): URL {
  const base = new URL(document.baseURI)
  if (!base.pathname.endsWith('/')) {
    base.pathname = base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1)
  }
  base.search = ''
  base.hash = ''
  return base
}

/** Runtime asset URL served from `vendor/pdfjs/` by the shared Vite plugin. */
export function pdfVendorURL(assetPath: string): string {
  return new URL(`vendor/pdfjs/${assetPath}`, appBaseURL()).href
}
