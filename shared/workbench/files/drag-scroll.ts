/**
 * Vertical auto-scroll speed while dragging near the tree's top or bottom
 * edge. Positive scrolls down; zero leaves the tree alone.
 */
export function dragEdgeScrollSpeed(
  clientY: number,
  top: number,
  bottom: number,
  zone = 28,
  maxSpeed = 14,
): number {
  if (bottom <= top || zone <= 0) return 0
  const fromTop = clientY - top
  const fromBottom = bottom - clientY
  if (fromTop >= -4 && fromTop < zone) {
    const strength = 1 - Math.max(0, fromTop) / zone
    return -Math.max(2, Math.ceil(strength * maxSpeed))
  }
  if (fromBottom >= -4 && fromBottom < zone) {
    const strength = 1 - Math.max(0, fromBottom) / zone
    return Math.max(2, Math.ceil(strength * maxSpeed))
  }
  return 0
}
