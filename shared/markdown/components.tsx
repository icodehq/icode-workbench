import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import type { Element, ElementContent } from 'hast'
import type { Components, ExtraProps } from 'react-markdown'
import { resolveMarkdownHref, resolveMarkdownImage } from './links'
import {
  readGitHubCalloutKind,
  type GitHubCalloutKind,
} from './remark-github-callouts'
import { MermaidDiagram } from './MermaidDiagram'
import type { MarkdownLabels } from './types'

export interface MarkdownRenderContextValue {
  path: string
  labels: MarkdownLabels
  resolveImage?: (path: string) => Promise<string | null>
  onOpenFile?: (path: string, options?: { anchor?: string | null }) => void
  imageVersion: string
  imageCache: Map<string, string | null>
  imagePending: Map<string, Promise<string | null>>
  scrollToAnchor: (anchor: string) => void
}

const MarkdownRenderContext = createContext<MarkdownRenderContextValue | null>(null)

export function MarkdownRenderProvider({
  value,
  children,
}: {
  value: MarkdownRenderContextValue
  children: ReactNode
}) {
  return (
    <MarkdownRenderContext.Provider value={value}>{children}</MarkdownRenderContext.Provider>
  )
}

function useMarkdownRender(): MarkdownRenderContextValue {
  const value = useContext(MarkdownRenderContext)
  if (value === null) throw new Error('Markdown components rendered outside their provider')
  return value
}

function textOf(node: ElementContent): string {
  if (node.type === 'text') return node.value
  if (node.type !== 'element') return ''
  return node.children.map(textOf).join('')
}

function elementText(node: Element | undefined): string {
  if (node === undefined) return ''
  return node.children.map(textOf).join('')
}

function classNamesOf(node: Element): string[] {
  const value: unknown = node.properties.className
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => (typeof entry === 'string' ? entry.split(/\s+/) : []))
}

function codeChild(node: Element | undefined): Element | null {
  const child = node?.children.find(
    (entry): entry is Element => entry.type === 'element' && entry.tagName === 'code',
  )
  return child ?? null
}

function calloutTitle(kind: GitHubCalloutKind, labels: MarkdownLabels): string {
  switch (kind) {
    case 'note':
      return labels.note
    case 'tip':
      return labels.tip
    case 'important':
      return labels.important
    case 'warning':
      return labels.warning
    case 'caution':
      return labels.caution
  }
}

type AnchorProps = ComponentPropsWithoutRef<'a'> & ExtraProps
type ImageProps = ComponentPropsWithoutRef<'img'> & ExtraProps
type BlockquoteProps = ComponentPropsWithoutRef<'blockquote'> & ExtraProps
type TableProps = ComponentPropsWithoutRef<'table'> & ExtraProps

function MarkdownAnchor({
  href,
  children,
  node: _node,
  ...props
}: AnchorProps) {
  const render = useMarkdownRender()
  const target = useMemo(
    () => (href === undefined ? null : resolveMarkdownHref(href, render.path)),
    [href, render.path],
  )

  if (target === null || target.kind === 'blocked') {
    return (
      <span
        {...props}
        className={`markdown-link-blocked ${props.className ?? ''}`.trim()}
        title={target?.kind === 'blocked' && target.reason === 'insecure'
          ? render.labels.httpsRequired
          : undefined}
      >
        {children}
      </span>
    )
  }

  if (target.kind === 'external') {
    return (
      <a
        {...props}
        href={target.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          event.preventDefault()
          window.open(target.href, '_blank', 'noopener,noreferrer')
        }}
      >
        {children}
      </a>
    )
  }

  if (target.kind === 'anchor') {
    return (
      <a
        {...props}
        href={`#${target.anchor}`}
        onClick={(event) => {
          event.preventDefault()
          render.scrollToAnchor(target.anchor)
        }}
      >
        {children}
      </a>
    )
  }

  const sameFile = target.path === render.path
  return (
    <a
      {...props}
      href={`#${target.anchor ?? ''}`}
      onClick={(event) => {
        event.preventDefault()
        if (sameFile && target.anchor !== null) {
          render.scrollToAnchor(target.anchor)
          return
        }
        render.onOpenFile?.(
          target.path,
          target.anchor === null ? undefined : { anchor: target.anchor },
        )
      }}
    >
      {children}
    </a>
  )
}

function ImageFallback({ text, title }: { text: string; title?: string }) {
  return (
    <span className="markdown-image-fallback" title={title}>
      {text}
    </span>
  )
}

function MarkdownImage({
  src,
  alt,
  title,
  width,
  height,
  node: _node,
  ...props
}: ImageProps) {
  // HAST exposes presentational attributes in camelCase; React only passes
  // lowercase custom attributes through, so map the one READMEs actually use.
  const { vAlign, ...imageProps } = props as ImageProps & { vAlign?: string }
  const render = useMarkdownRender()
  const target = useMemo(
    () => (src === undefined ? null : resolveMarkdownImage(src, render.path)),
    [src, render.path],
  )
  const localPath = target?.kind === 'local' ? target.path : null
  const cacheKey = localPath === null ? '' : `${render.imageVersion}\u0000${localPath}`
  const { resolveImage, imageCache, imagePending } = render
  const [local, setLocal] = useState<{ key: string; url: string | null } | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)

  useEffect(() => {
    if (localPath === null) {
      setLocal(null)
      return
    }
    if (imageCache.has(cacheKey)) {
      setLocal({ key: cacheKey, url: imageCache.get(cacheKey) ?? null })
      return
    }
    let cancelled = false
    let pending = imagePending.get(cacheKey)
    if (pending === undefined) {
      const load = resolveImage === undefined
        ? Promise.resolve<string | null>(null)
        : resolveImage(localPath).catch(() => null)
      pending = load.finally(() => {
        imagePending.delete(cacheKey)
      })
      imagePending.set(cacheKey, pending)
    }
    void pending.then((url) => {
      imageCache.set(cacheKey, url)
      if (!cancelled) setLocal({ key: cacheKey, url })
    })
    return () => {
      cancelled = true
    }
  }, [cacheKey, imageCache, imagePending, localPath, resolveImage])

  if (target === null || target.kind === 'blocked') {
    return (
      <ImageFallback
        text={alt !== undefined && alt !== '' ? alt : render.labels.imageUnavailable}
        title={target?.kind === 'blocked' && target.reason === 'insecure'
          ? render.labels.httpsRequired
          : undefined}
      />
    )
  }

  const remoteURL = target.kind === 'remote' ? target.url : null
  const localURL = localPath !== null && local?.key === cacheKey ? local.url : null
  const url = remoteURL ?? localURL
  const key = remoteURL ?? cacheKey

  if (url === null) {
    return <ImageFallback text={alt !== undefined && alt !== '' ? alt : render.labels.imageUnavailable} />
  }
  if (failedKey === key) {
    return <ImageFallback text={alt !== undefined && alt !== '' ? alt : render.labels.imageUnavailable} />
  }
  return (
    // eslint-disable-next-line jsx-a11y/alt-text -- alt is forwarded from Markdown.
    <img
      {...imageProps}
      {...(vAlign === undefined ? {} : { valign: vAlign })}
      src={url}
      alt={alt ?? ''}
      title={title}
      width={width}
      height={height}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedKey(key)}
    />
  )
}

function CodeBlock({ copyText, children }: { copyText: string; children: ReactNode }) {
  const { labels } = useMarkdownRender()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(copyText.replace(/\r\n?/g, '\n'))
      setCopied(true)
    } catch {
      // Clipboard permission failures must not disrupt the preview.
    }
  }

  return (
    <div className="markdown-code-block">
      <pre>{children}</pre>
      <button
        type="button"
        className="markdown-code-copy"
        aria-label={copied ? labels.copied : labels.copyCode}
        title={copied ? labels.copied : labels.copyCode}
        onClick={() => void copy()}
      >
        {copied ? labels.copied : labels.copyCode}
      </button>
    </div>
  )
}

function MarkdownPre({
  node,
  children,
}: {
  node?: Element
  children?: ReactNode
}) {
  const { labels } = useMarkdownRender()
  const code = codeChild(node)
  if (code !== null && classNamesOf(code).includes('language-mermaid')) {
    return (
      <MermaidDiagram
        content={elementText(code).trimEnd()}
        errorLabel={labels.diagramError}
      />
    )
  }
  return <CodeBlock copyText={elementText(node)}>{children}</CodeBlock>
}

function MarkdownBlockquote({
  node,
  children,
  ...props
}: BlockquoteProps) {
  const { labels } = useMarkdownRender()
  const kind = readGitHubCalloutKind(node?.properties.dataCallout)
  if (kind === null) return <blockquote {...props}>{children}</blockquote>
  return (
    <div
      role="note"
      data-callout={kind}
      className={`markdown-callout markdown-callout-${kind}`}
    >
      <div className="markdown-callout-title">{calloutTitle(kind, labels)}</div>
      {children}
    </div>
  )
}

function MarkdownTable({
  children,
  ...props
}: TableProps) {
  return (
    <div className="markdown-table-scroll">
      <table {...props}>{children}</table>
    </div>
  )
}

export const markdownComponents: Components = {
  a: MarkdownAnchor,
  blockquote: MarkdownBlockquote,
  img: MarkdownImage,
  pre: MarkdownPre,
  table: MarkdownTable,
}
