import { useEffect, useRef } from 'react'

import shadowCss from './office-shadow.css?inline'

interface OfficeShadowHostProps {
  className?: string
  onReady: (root: ShadowRoot, body: HTMLDivElement) => void | (() => void)
}

/**
 * Attach a fresh shadow root for one rendered document. The component is
 * keyed by the file ETag, so the effect runs once per version.
 */
export function OfficeShadowHost({ className, onReady }: OfficeShadowHostProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = shadowCss
    const body = document.createElement('div')
    body.className = 'office-shadow-body'
    shadow.replaceChildren(style, body)
    const cleanup = onReadyRef.current(shadow, body)
    return () => {
      if (typeof cleanup === 'function') cleanup()
      shadow.replaceChildren()
    }
  }, [])

  return <div ref={hostRef} className={className} />
}
