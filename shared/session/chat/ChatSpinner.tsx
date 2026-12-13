/** A small running indicator; the ring rotates on a wrapper so it stays composited. */
export function ChatSpinner({ className }: { className?: string }) {
  return (
    <span
      className={`chat-spinner${className === undefined ? '' : ' ' + className}`}
      aria-hidden="true"
    >
      <span className="chat-spinner-ring" />
      <span className="chat-spinner-still">◷</span>
    </span>
  )
}
