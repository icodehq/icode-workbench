import type { ComponentType } from 'react'

import type { OfficeFamily } from '../client/office-kinds'
import type { OfficePreviewProps, OfficeSurfaceProps } from './types'

interface OfficeSurfaceModule {
  OfficeSurface: ComponentType<OfficeSurfaceProps>
}

interface OfficePreviewModule {
  OfficePreview: ComponentType<OfficePreviewProps>
}

const surfacePromises = new Map<OfficeFamily, Promise<OfficeSurfaceModule>>()
let previewPromise: Promise<OfficePreviewModule> | null = null

function loadFamily(family: OfficeFamily): Promise<OfficeSurfaceModule> {
  switch (family) {
    case 'docx':
      return import('./DocxSurface').then((module) => ({ OfficeSurface: module.OfficeSurface }))
    case 'xlsx':
      return import('./XlsxSurface').then((module) => ({ OfficeSurface: module.OfficeSurface }))
    case 'pptx':
      return import('./PptxSurface').then((module) => ({ OfficeSurface: module.OfficeSurface }))
  }
}

/** Load one renderer family; a failed import clears its cache for Retry. */
export function loadOfficeSurface(family: OfficeFamily): Promise<OfficeSurfaceModule> {
  const existing = surfacePromises.get(family)
  if (existing !== undefined) return existing
  const promise = loadFamily(family).catch((cause: unknown) => {
    surfacePromises.delete(family)
    throw cause
  })
  surfacePromises.set(family, promise)
  return promise
}

/** Load the shared Office shell once. */
export function loadOfficePreview(): Promise<OfficePreviewModule> {
  if (previewPromise === null) {
    previewPromise = import('./OfficePreview')
      .then((module) => ({ OfficePreview: module.OfficePreview }))
      .catch((cause: unknown) => {
        previewPromise = null
        throw cause
      })
  }
  return previewPromise
}
