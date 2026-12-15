import { previewElementLabel } from './validate'
import type { PreviewAnnotation } from './types'

function maxBacktickRun(value: string): number {
  let max = 0
  let run = 0
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '`') {
      run += 1
      if (run > max) max = run
    } else {
      run = 0
    }
  }
  return max
}

function inlineCode(value: string): string {
  const marker = '`'.repeat(maxBacktickRun(value) + 1)
  const padding = value.startsWith('`') || value.endsWith('`') ? ' ' : ''
  return `${marker}${padding}${value}${padding}${marker}`
}

function fence(language: string, value: string): string[] {
  const marker = '`'.repeat(Math.max(3, maxBacktickRun(value) + 1))
  return [`${marker}${language}`, value, marker]
}

export interface FormatPreviewAnnotationsOptions {
  includeDiagnostics?: boolean
}

/** Format preview annotations as a prompt an agent can turn into code changes. */
export function formatPreviewAnnotationsAsMarkdown(
  filePath: string,
  annotations: PreviewAnnotation[],
  options: FormatPreviewAnnotationsOptions = {},
): string {
  if (annotations.length === 0) return ''
  const lines: string[] = [
    `## Design Feedback: ${filePath}`,
    '',
    `**File:** ${inlineCode(filePath)}`,
    '',
  ]
  annotations.forEach((annotation, index) => {
    const { payload } = annotation
    const { target } = payload
    lines.push(`### ${index + 1}. ${previewElementLabel(payload)}`)
    lines.push(`**Intent:** ${annotation.intent}`)
    lines.push(`**Selector:** ${inlineCode(target.selector)}`)
    if (target.textSnippet && target.textSnippet !== target.accessibleName) {
      lines.push(`**Text:** "${target.textSnippet}"`)
    }
    if (options.includeDiagnostics === true) {
      const rect = target.rectViewport
      lines.push(`**Bounds:** x=${Math.round(rect.x)}, y=${Math.round(rect.y)}, ${Math.round(rect.width)}x${Math.round(rect.height)}`)
      if (target.role) lines.push(`**Role:** ${target.role}`)
      if (target.cssClasses) lines.push(`**Classes:** ${inlineCode(target.cssClasses)}`)
      if (payload.ancestors.length > 0) {
        lines.push(`**Ancestors:** ${payload.ancestors.join(' < ')}`)
      }
      if (target.computedStyles.length > 0) {
        lines.push('**Styles:**')
        for (const style of target.computedStyles) {
          lines.push(`- ${style.name}: ${style.value}`)
        }
      }
      if (target.htmlSnippet) {
        lines.push('**HTML:**')
        lines.push(...fence('html', target.htmlSnippet))
      }
      if (payload.nearbyText.length > 0) {
        lines.push('**Nearby text:**')
        for (const text of payload.nearbyText) {
          lines.push(`- ${text}`)
        }
      }
    }
    lines.push(`**Feedback:** ${annotation.comment}`)
    lines.push('')
  })
  return lines.join('\n').trimEnd()
}
