import { useEffect, useState } from 'react'
import DOMPurify, { type Config } from 'dompurify'
import type mermaidNamespace from 'mermaid'

/**
 * Mermaid rendering adapted from Orca (MIT). Mermaid is dynamically imported,
 * its global parser is serialized through one queue, and its SVG output is
 * sanitized again before injection.
 */

type MermaidApi = typeof mermaidNamespace

// XHTML integration keeps labels visible; math labels need MathML, while SVG
// filters stay excluded.
const mermaidSvgSanitizeConfig: Config = {
  USE_PROFILES: { html: true, svg: true, mathMl: true },
  FORBID_TAGS: [
    'form',
    'input',
    'button',
    'select',
    'textarea',
    'datalist',
    'option',
    'optgroup',
    'fieldset',
    'legend',
    'label',
    'output',
  ],
  ADD_TAGS: ['foreignobject'],
  ADD_ATTR: ['dominant-baseline'],
  HTML_INTEGRATION_POINTS: { foreignobject: true },
}

let mermaidModulePromise: Promise<MermaidApi> | null = null

function loadMermaid(): Promise<MermaidApi> {
  if (mermaidModulePromise === null) {
    mermaidModulePromise = import('mermaid').then((module) => module.default)
  }
  return mermaidModulePromise
}

// Mermaid keeps global DOM/parser state; run one render at a time. Release the
// settled queue so old closures are not retained.
let renderQueue: Promise<void> = Promise.resolve()

function enqueueRender(task: () => Promise<void>): void {
  const tail = renderQueue.then(task, task).then(() => {
    if (renderQueue === tail) renderQueue = Promise.resolve()
  })
  renderQueue = tail
}

// Mermaid deletes any element with the render ID, so every render gets a fresh
// one; the uppercase M keeps it out of lowercase heading slugs.
let renderSequence = 0

function nextRenderId(): string {
  renderSequence += 1
  return `icodeMermaid${renderSequence}`
}

function readIsDark(): boolean {
  const theme = document.documentElement.dataset.theme
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function useIsDark(): boolean {
  const [isDark, setIsDark] = useState(readIsDark)
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = (): void => setIsDark(readIsDark())
    media.addEventListener('change', update)
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => {
      media.removeEventListener('change', update)
      observer.disconnect()
    }
  }, [])
  return isDark
}

function readThemeColors(): Record<string, string> {
  const styles = getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string): string =>
    styles.getPropertyValue(name).trim() || fallback
  const background = read('--ic-bg', '#ffffff')
  const surface = read('--ic-raised', '#f4f4f4')
  const text = read('--ic-text', '#000000')
  const border = read('--ic-border-strong', read('--ic-border', '#d4d4d4'))
  const muted = read('--ic-muted', '#666666')
  return {
    background,
    primaryColor: surface,
    primaryTextColor: text,
    primaryBorderColor: border,
    secondaryColor: surface,
    secondaryTextColor: text,
    secondaryBorderColor: border,
    tertiaryColor: surface,
    tertiaryTextColor: text,
    tertiaryBorderColor: border,
    lineColor: muted,
    textColor: text,
    mainBkg: surface,
    nodeBorder: border,
    clusterBkg: surface,
    edgeLabelBackground: background,
    fontFamily: styles.getPropertyValue('--ic-font-ui').trim() || 'sans-serif',
  }
}

type Rendered =
  | { content: string; svg: string }
  | { content: string; error: string }

export function MermaidDiagram({
  content,
  errorLabel,
}: {
  content: string
  errorLabel: string
}) {
  const isDark = useIsDark()
  const [rendered, setRendered] = useState<Rendered | null>(null)

  useEffect(() => {
    let cancelled = false
    const renderId = nextRenderId()
    enqueueRender(async () => {
      try {
        const mermaid = await loadMermaid()
        if (cancelled) return
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          theme: 'base',
          darkMode: isDark,
          themeVariables: readThemeColors(),
        })
        const { svg } = await mermaid.render(renderId, content)
        if (cancelled) return
        setRendered({
          content,
          svg: DOMPurify.sanitize(svg, mermaidSvgSanitizeConfig),
        })
      } catch (cause) {
        if (cancelled) return
        setRendered({
          content,
          error: cause instanceof Error ? cause.message : errorLabel,
        })
      }
    })
    return () => {
      cancelled = true
    }
  }, [content, errorLabel, isDark])

  if (rendered === null || rendered.content !== content) {
    return <div className="markdown-mermaid is-loading" aria-busy="true" />
  }
  if ('error' in rendered) {
    return (
      <div className="markdown-mermaid-error">
        <p>{errorLabel}</p>
        <pre>{content}</pre>
      </div>
    )
  }
  return (
    <div
      className="markdown-mermaid"
      dangerouslySetInnerHTML={{ __html: rendered.svg }}
    />
  )
}
