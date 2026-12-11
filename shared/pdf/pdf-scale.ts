/** Zoom preference for the PDF viewer; `page-width` refits on resize. */
export type PdfScalePreference = 'page-width' | number

export const PDF_MIN_SCALE = 0.25
export const PDF_MAX_SCALE = 5
const PDF_SCALE_STEP = 1.25

export function clampPdfScale(scale: number): number {
  return Math.min(PDF_MAX_SCALE, Math.max(PDF_MIN_SCALE, scale))
}

type ScaleTarget = {
  currentScale: number
  currentScaleValue: string
}

export function applyPdfScalePreference(
  viewer: ScaleTarget,
  preference: PdfScalePreference,
): void {
  if (typeof preference === 'number') {
    viewer.currentScale = clampPdfScale(preference)
    return
  }
  viewer.currentScaleValue = 'page-width'
}

export function stepPdfScalePreference(
  currentScale: number,
  direction: 'in' | 'out',
): { scale: number; preference: number } {
  const next = clampPdfScale(
    direction === 'in' ? currentScale * PDF_SCALE_STEP : currentScale / PDF_SCALE_STEP,
  )
  return { scale: next, preference: next }
}

function parsePreference(value: string | null): PdfScalePreference | null {
  if (value === null) return null
  if (value === 'page-width') return 'page-width'
  const scale = Number(value)
  if (!Number.isFinite(scale) || scale <= 0) return null
  return clampPdfScale(scale)
}

/** Read a persisted zoom preference; storage failures fall back to fit-width. */
export function readStoredPdfScale(key: string | undefined): PdfScalePreference {
  if (key === undefined || key === '') return 'page-width'
  try {
    return parsePreference(window.localStorage.getItem(key)) ?? 'page-width'
  } catch {
    return 'page-width'
  }
}

export function writeStoredPdfScale(key: string | undefined, preference: PdfScalePreference): void {
  if (key === undefined || key === '') return
  try {
    window.localStorage.setItem(key, String(preference))
  } catch {
    // Private windows and blocked storage are not worth surfacing.
  }
}
