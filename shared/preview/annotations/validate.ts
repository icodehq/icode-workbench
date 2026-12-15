import {
  PREVIEW_ANNOTATION_BUDGET,
  type PreviewAnnotationIntent,
  type PreviewGrabPage,
  type PreviewGrabPayload,
  type PreviewGrabRect,
  type PreviewGrabStyle,
  type PreviewGrabTarget,
} from './types'

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  let cleaned = ''
  let pendingSpace = false
  for (let index = 0; index < value.length && cleaned.length < maxLength; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      pendingSpace = cleaned.length > 0
      continue
    }
    if (cleaned.length + (pendingSpace ? 1 : 0) >= maxLength) break
    if (pendingSpace) {
      cleaned += ' '
      pendingSpace = false
    }
    cleaned += value[index]
  }
  return cleaned
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function normalizePreviewRect(value: unknown): PreviewGrabRect | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const x = finiteNumber(record.x, Number.NaN)
  const y = finiteNumber(record.y, Number.NaN)
  const width = finiteNumber(record.width, Number.NaN)
  const height = finiteNumber(record.height, Number.NaN)
  if (![x, y, width, height].every(Number.isFinite)) return null
  return {
    x,
    y,
    width: Math.max(0, width),
    height: Math.max(0, height),
  }
}

function normalizePage(value: unknown): PreviewGrabPage {
  const record = typeof value === 'object' && value !== null
    ? value as Record<string, unknown>
    : {}
  const viewportWidth = Math.max(0, finiteNumber(record.viewportWidth))
  const viewportHeight = Math.max(0, finiteNumber(record.viewportHeight))
  return {
    url: cleanText(record.url, PREVIEW_ANNOTATION_BUDGET.urlMaxLength),
    title: cleanText(record.title, 200),
    viewportWidth,
    viewportHeight,
    scrollX: finiteNumber(record.scrollX),
    scrollY: finiteNumber(record.scrollY),
  }
}

function normalizeStyles(value: unknown): PreviewGrabStyle[] {
  if (!Array.isArray(value)) return []
  const styles: PreviewGrabStyle[] = []
  for (const entry of value) {
    if (styles.length >= PREVIEW_ANNOTATION_BUDGET.styleEntriesMax) break
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const name = cleanText(record.name, 80)
    const styleValue = cleanText(record.value, PREVIEW_ANNOTATION_BUDGET.styleValueMaxLength)
    if (name === '' || styleValue === '') continue
    styles.push({ name, value: styleValue })
  }
  return styles
}

function normalizeStringList(
  value: unknown,
  maxEntries: number,
  maxLength: number,
): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const entry of value) {
    if (result.length >= maxEntries) break
    const text = cleanText(entry, maxLength)
    if (text !== '') result.push(text)
  }
  return result
}

function normalizeTarget(value: unknown): PreviewGrabTarget | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const selector = cleanText(record.selector, PREVIEW_ANNOTATION_BUDGET.selectorMaxLength)
  const tagName = cleanText(record.tagName, 40).toLowerCase()
  const rectViewport = normalizePreviewRect(record.rectViewport)
  if (selector === '' || tagName === '' || rectViewport === null) return null
  const rectPage = normalizePreviewRect(record.rectPage) ?? rectViewport
  return {
    selector,
    tagName,
    role: cleanText(record.role, 80),
    accessibleName: cleanText(
      record.accessibleName,
      PREVIEW_ANNOTATION_BUDGET.accessibleNameMaxLength,
    ),
    textSnippet: cleanText(record.textSnippet, PREVIEW_ANNOTATION_BUDGET.textSnippetMaxLength),
    htmlSnippet: cleanText(record.htmlSnippet, PREVIEW_ANNOTATION_BUDGET.htmlSnippetMaxLength),
    cssClasses: cleanText(record.cssClasses, PREVIEW_ANNOTATION_BUDGET.classesMaxLength),
    computedStyles: normalizeStyles(record.computedStyles),
    rectViewport,
    rectPage,
    isFixed: record.isFixed === true,
  }
}

/** Validate the untrusted payload posted by the preview page bridge. */
export function normalizePreviewGrabPayload(value: unknown): PreviewGrabPayload | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const target = normalizeTarget(record.target)
  if (target === null) return null
  return {
    page: normalizePage(record.page),
    target,
    ancestors: normalizeStringList(
      record.ancestors,
      PREVIEW_ANNOTATION_BUDGET.ancestorsMaxEntries,
      PREVIEW_ANNOTATION_BUDGET.ancestorMaxLength,
    ),
    nearbyText: normalizeStringList(
      record.nearbyText,
      PREVIEW_ANNOTATION_BUDGET.nearbyTextMaxEntries,
      PREVIEW_ANNOTATION_BUDGET.nearbyTextEntryMaxLength,
    ),
  }
}

export function normalizeAnnotationComment(value: string): string {
  return value.trim().slice(0, PREVIEW_ANNOTATION_BUDGET.commentMaxLength)
}

export function normalizeAnnotationIntent(value: unknown): PreviewAnnotationIntent {
  return value === 'question' ? 'question' : 'change'
}

export function previewElementLabel(payload: PreviewGrabPayload): string {
  const { target } = payload
  const name = target.accessibleName || target.textSnippet
  const base = name ? `${target.tagName} "${name}"` : target.tagName
  return base.slice(0, PREVIEW_ANNOTATION_BUDGET.labelMaxLength)
}
