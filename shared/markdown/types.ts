export interface MarkdownOutlineHeading {
  id: string
  level: number
  text: string
}

export interface MarkdownScrollTarget {
  id: string
  nonce: number
}

export interface MarkdownLabels {
  copyCode: string
  copied: string
  contents: string
  imageUnavailable: string
  httpsRequired: string
  diagramError: string
  footnotes: string
  note: string
  tip: string
  important: string
  warning: string
  caution: string
}

export interface MarkdownPreviewProps {
  source: string
  /** Worktree-relative path of the document being rendered. */
  path: string
  labels: MarkdownLabels
  /** Resolve a worktree-relative image path to a displayable URL (raster or SVG data URL). */
  resolveImage?: (path: string) => Promise<string | null>
  /** Open a worktree-relative file. Anchors are currently handled same-file only. */
  onOpenFile?: (path: string, options?: { anchor?: string | null }) => void
  onOutlineChange?: (headings: MarkdownOutlineHeading[]) => void
  scrollToHeading?: MarkdownScrollTarget | null
  /** Cache-buster for local images (typically the document's ETag). */
  imageVersion?: string
}
