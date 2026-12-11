// Targeted scrub for renderer output. The shadow root is style isolation, not a
// security boundary, so remove active elements, event handlers, external media
// URLs, and navigation before the document is shown.

const REMOVED_ELEMENTS = new Set([
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'textarea',
  'select',
  'option',
  'button',
  'meta',
  'link',
  'base',
  'template',
  'track',
  'foreignobject',
])

const REMOVED_ATTRIBUTES = new Set([
  'srcdoc',
  'formaction',
  'action',
  'autofocus',
  'contenteditable',
  'target',
  'srcset',
])

const MAX_CSS_BYTES = 2 * 1024 * 1024

function safeMediaURL(value: string): boolean {
  const url = value.trim().toLowerCase()
  return (
    url.startsWith('#') ||
    url.startsWith('data:image/') ||
    url.startsWith('data:video/') ||
    url.startsWith('data:audio/') ||
    url.startsWith('data:font/') ||
    url.startsWith('data:application/font') ||
    url.startsWith('data:application/octet-stream') ||
    url.startsWith('blob:')
  )
}

function externalLinkURL(value: string): string | null {
  if (value.startsWith('#')) return value
  try {
    const url = new URL(value)
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

/** Drop declarations that can fetch, run code, or escape the viewer box. */
export function sanitizeOfficeCss(css: string): string {
  if (css.length > MAX_CSS_BYTES) return ''
  let out = css
    .replace(/@import[^;]*;/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/(?:behavior|-moz-binding)\s*:[^;}]*;?/gi, '')
    .replace(/position\s*:\s*(?:fixed|sticky)\b/gi, 'position: static')
  out = out.replace(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (_match, _quote, value: string) => {
    const target = value.trim().toLowerCase()
    return target.startsWith('data:') || target.startsWith('blob:') || target.startsWith('#')
      ? `url(${value})`
      : 'none'
  })
  return out
}

function sanitizeAttributes(element: Element): void {
  for (const attribute of [...element.attributes]) {
    const name = attribute.name.toLowerCase()
    const value = attribute.value
    if (name.startsWith('on') || REMOVED_ATTRIBUTES.has(name)) {
      element.removeAttribute(attribute.name)
      continue
    }
    if (name === 'href' || name === 'xlink:href') {
      const target = externalLinkURL(value)
      element.removeAttribute(attribute.name)
      element.removeAttribute('target')
      if (target !== null) {
        element.setAttribute('data-office-href', target)
        if (element.localName === 'a') {
          element.setAttribute('role', 'link')
          element.setAttribute('tabindex', '0')
          if (!target.startsWith('#')) element.setAttribute('title', target)
        }
      }
      continue
    }
    if (name === 'src' || name === 'poster') {
      if (!safeMediaURL(value)) element.removeAttribute(attribute.name)
      continue
    }
    if (name === 'style') {
      element.setAttribute(attribute.name, sanitizeOfficeCss(value))
    }
  }
}

/** Scrub a rendered Office DOM tree in place. */
export function sanitizeOfficeTree(root: ParentNode): void {
  for (const element of [...root.querySelectorAll('*')]) {
    if (REMOVED_ELEMENTS.has(element.localName.toLowerCase())) {
      element.remove()
      continue
    }
    if (element.localName.toLowerCase() === 'style') {
      element.textContent = sanitizeOfficeCss(element.textContent ?? '')
      continue
    }
    sanitizeAttributes(element)
  }
}

/** Open external links through a delegated handler instead of navigation. */
export function installOfficeLinkHandler(
  container: HTMLElement,
  onOpen: (url: string) => void,
): () => void {
  const open = (target: Element): void => {
    const link = target.closest('[data-office-href]')
    if (link === null) return
    const href = link.getAttribute('data-office-href')
    if (href === null || href.startsWith('#')) return
    onOpen(href)
  }
  const onClick = (event: MouseEvent): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const link = target.closest('[data-office-href]')
    if (link === null) return
    event.preventDefault()
    open(link)
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const target = event.target
    if (!(target instanceof Element)) return
    const link = target.closest('[data-office-href]')
    if (link === null || link.getAttribute('data-office-href')?.startsWith('#')) return
    event.preventDefault()
    open(link)
  }
  container.addEventListener('click', onClick)
  container.addEventListener('keydown', onKeyDown)
  return () => {
    container.removeEventListener('click', onClick)
    container.removeEventListener('keydown', onKeyDown)
  }
}

/** Open an http(s)/mailto URL in a new top-level context. */
export function openOfficeLink(url: string): void {
  if (!/^(https?:|mailto:)/i.test(url)) return
  window.open(url, '_blank', 'noopener,noreferrer')
}
