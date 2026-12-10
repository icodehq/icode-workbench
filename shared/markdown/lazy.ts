import type { ComponentType } from 'react'
import type { MarkdownPreviewProps } from './types'

interface MarkdownPreviewModule {
  MarkdownPreview: ComponentType<MarkdownPreviewProps>
}

let modulePromise: Promise<MarkdownPreviewModule> | null = null

/**
 * Load the renderer (and its react-markdown/KaTeX/highlight chunks) once.
 * A failed load clears the cache so Retry can try again.
 */
export function loadMarkdownPreview(): Promise<MarkdownPreviewModule> {
  if (modulePromise === null) {
    modulePromise = import('./MarkdownPreview')
      .then((module) => ({ MarkdownPreview: module.MarkdownPreview }))
      .catch((cause: unknown) => {
        modulePromise = null
        throw cause
      })
  }
  return modulePromise
}
