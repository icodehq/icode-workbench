import { useState } from 'react'

import { parseDiffText } from '@shared/chat/diff'

export function DiffBlock({ value, limit = 80 }: { value: string; limit?: number }) {
  const [expanded, setExpanded] = useState(false)
  const lines = parseDiffText(value)
  const visible = expanded ? lines : lines.slice(0, limit)
  return (
    <div className="chat-diff">
      {visible.map((line, index) => (
        <div key={index} className={`chat-diff-line ${line.kind}`}>
          <span className="chat-diff-mark" aria-hidden="true">
            {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
          </span>
          <span className="chat-diff-text">{line.text}</span>
        </div>
      ))}
      {lines.length > limit ? (
        <button type="button" className="chat-diff-more" onClick={() => setExpanded((current) => !current)}>
          {expanded ? 'Show less' : `Show ${String(lines.length - limit)} more lines`}
        </button>
      ) : null}
    </div>
  )
}
