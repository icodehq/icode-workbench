/** Scroll to one rendered review thread card and briefly outline it. */
export function revealReviewThread(
  threadId: string,
  options: { expandResolved?: boolean } = {},
): void {
  if (typeof document === 'undefined') return
  let attempts = 0
  let expanded = options.expandResolved !== true

  const findCard = (): HTMLElement | null => {
    const cards = document.querySelectorAll<HTMLElement>('[data-review-thread]')
    for (const card of cards) {
      if (card.getAttribute('data-review-thread') === threadId) return card
    }
    return null
  }

  const tryReveal = (): void => {
    // The retry loop can outlive the mounted view and its test environment
    // (for example after a happy-dom teardown); stop quietly when the document
    // is gone instead of throwing from the pending timer.
    if (typeof document === 'undefined') return
    const card = findCard()
    if (card !== null) {
      if (typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }
      card.classList.add('ring-2', 'ring-accent/40')
      window.setTimeout(() => {
        card.classList.remove('ring-2', 'ring-accent/40')
      }, 1600)
      return
    }
    if (!expanded) {
      const toggle = document.querySelector<HTMLElement>('[data-review-resolved-toggle]')
      if (toggle !== null) {
        expanded = true
        toggle.click()
      }
    }
    attempts += 1
    if (attempts < 30) window.setTimeout(tryReveal, 50)
  }

  window.setTimeout(tryReveal, 0)
}
