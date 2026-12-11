import type { ReactNode } from 'react'

import type { MediaKind } from '../client/media-kinds'

export interface MediaLabels {
  unsupported: string
  loadFailed: string
  retry: string
}

export interface MediaPreviewProps {
  kind: MediaKind
  src: string
  fileName: string
  /** Identifies the preview tab for in-memory playback state. */
  stateKey: string
  labels: MediaLabels
  /** Binary fallback actions (open externally / save / download). */
  actions?: ReactNode
  onRetry: () => void
}
