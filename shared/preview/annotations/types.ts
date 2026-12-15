/** Budgets shared by the preview bridge, host validation, and feedback formatter. */
export const PREVIEW_ANNOTATION_BUDGET = {
  annotationsMax: 20,
  commentMaxLength: 2000,
  selectorMaxLength: 700,
  htmlSnippetMaxLength: 4096,
  textSnippetMaxLength: 200,
  accessibleNameMaxLength: 120,
  classesMaxLength: 500,
  urlMaxLength: 1000,
  ancestorsMaxEntries: 10,
  ancestorMaxLength: 160,
  nearbyTextMaxEntries: 10,
  nearbyTextEntryMaxLength: 200,
  styleEntriesMax: 20,
  styleValueMaxLength: 160,
  labelMaxLength: 120,
} as const

export type PreviewAnnotationIntent = 'change' | 'question'

export interface PreviewGrabRect {
  x: number
  y: number
  width: number
  height: number
}

export interface PreviewGrabPage {
  url: string
  title: string
  viewportWidth: number
  viewportHeight: number
  scrollX: number
  scrollY: number
}

export interface PreviewGrabStyle {
  name: string
  value: string
}

export interface PreviewGrabTarget {
  selector: string
  tagName: string
  role: string
  accessibleName: string
  textSnippet: string
  htmlSnippet: string
  cssClasses: string
  computedStyles: PreviewGrabStyle[]
  rectViewport: PreviewGrabRect
  rectPage: PreviewGrabRect
  isFixed: boolean
}

export interface PreviewGrabPayload {
  page: PreviewGrabPage
  target: PreviewGrabTarget
  ancestors: string[]
  nearbyText: string[]
}

export interface PreviewAnnotation {
  id: string
  intent: PreviewAnnotationIntent
  comment: string
  createdAt: string
  payload: PreviewGrabPayload
}

export interface PreviewChatTarget {
  tabKey: string
  sessionId: string
  title: string
}

export type PreviewBridgeMessage =
  | {
      source: 'icode-preview-bridge'
      type: 'ready'
      url: string
      title: string
      viewportWidth: number
      viewportHeight: number
    }
  | { source: 'icode-preview-bridge'; type: 'picked'; payload: unknown }
  | { source: 'icode-preview-bridge'; type: 'pick-cancelled' }
  | {
      source: 'icode-preview-bridge'
      type: 'selected-rect'
      rect: PreviewGrabRect | null
      viewportWidth: number
      viewportHeight: number
    }

export type PreviewBridgeCommand =
  | { source: 'icode-preview-host'; type: 'ping' }
  | { source: 'icode-preview-host'; type: 'pick'; active: boolean }
  | {
      source: 'icode-preview-host'
      type: 'sync'
      annotations: Array<{ id: string; selector: string; index: number }>
    }
  | { source: 'icode-preview-host'; type: 'highlight'; selector: string }
  | { source: 'icode-preview-host'; type: 'clear-selection' }
