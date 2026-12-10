import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
} from 'react'
import ReactMarkdown from 'react-markdown'
import {
  MarkdownRenderProvider,
  markdownComponents,
  type MarkdownRenderContextValue,
} from './components'
import { markdownRehypePlugins, markdownRemarkPlugins } from './markdown-plugins'
import type { MarkdownOutlineHeading, MarkdownPreviewProps } from './types'
import './markdown.css'

export function MarkdownPreview({
  source,
  path,
  labels,
  resolveImage,
  onOpenFile,
  onOutlineChange,
  scrollToHeading = null,
  imageVersion = '',
}: MarkdownPreviewProps) {
  const rootRef = useRef<HTMLElement | null>(null)
  const imageCache = useRef(new Map<string, string | null>())
  const imagePending = useRef(new Map<string, Promise<string | null>>())
  const deferredSource = useDeferredValue(source)
  const outlineSignature = useRef('')

  const scrollToAnchor = useCallback((anchor: string) => {
    const root = rootRef.current
    if (root === null) return
    const candidates =
      anchor.startsWith('user-content-') || anchor === ''
        ? [anchor]
        : [anchor, `user-content-${anchor}`]
    const elements = Array.from(root.querySelectorAll<HTMLElement>('[id]'))
    for (const id of candidates) {
      const target = elements.find((element) => element.id === id)
      if (target !== undefined) {
        target.scrollIntoView({ block: 'start' })
        return
      }
    }
  }, [])

  const context = useMemo<MarkdownRenderContextValue>(
    () => ({
      path,
      labels,
      resolveImage,
      onOpenFile,
      imageVersion,
      imageCache: imageCache.current,
      imagePending: imagePending.current,
      scrollToAnchor,
    }),
    [imageVersion, labels, onOpenFile, path, resolveImage, scrollToAnchor],
  )

  const footnoteLabel = labels.footnotes
  const remarkRehypeOptions = useMemo(
    () => ({ footnoteLabel }),
    [footnoteLabel],
  )

  const body = useMemo(
    () => (
      <ReactMarkdown
        remarkPlugins={markdownRemarkPlugins}
        rehypePlugins={markdownRehypePlugins}
        remarkRehypeOptions={remarkRehypeOptions}
        components={markdownComponents}
      >
        {deferredSource}
      </ReactMarkdown>
    ),
    [deferredSource, remarkRehypeOptions],
  )

  // Headings are read from the rendered DOM so ids match rehype-slug exactly.
  useEffect(() => {
    const root = rootRef.current
    if (root === null) return
    const headings: MarkdownOutlineHeading[] = []
    for (const element of root.querySelectorAll<HTMLElement>(
      'h1,h2,h3,h4,h5,h6',
    )) {
      if (element.classList.contains('sr-only')) continue
      if (element.closest('[data-footnotes]') !== null) continue
      const id = element.id
      const text = (element.textContent ?? '').trim()
      if (id === '' || text === '') continue
      headings.push({ id, level: Number(element.tagName.slice(1)), text })
    }
    const signature = JSON.stringify(headings)
    if (signature === outlineSignature.current) return
    outlineSignature.current = signature
    onOutlineChange?.(headings)
  }, [deferredSource, onOutlineChange])

  const scrollId = scrollToHeading?.id
  const scrollNonce = scrollToHeading?.nonce
  useEffect(() => {
    if (scrollId === undefined) return
    scrollToAnchor(scrollId)
  }, [scrollId, scrollNonce, scrollToAnchor])

  return (
    <div className="markdown-scroll" role="document" aria-label={path}>
      <article ref={rootRef} className="markdown-body">
        <MarkdownRenderProvider value={context}>{body}</MarkdownRenderProvider>
      </article>
    </div>
  )
}
