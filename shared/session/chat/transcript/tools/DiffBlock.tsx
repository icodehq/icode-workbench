import { useState } from 'react'

function diffLineKind(line: string): 'add' | 'del' | 'meta' | 'context' {
  if (/^(?:@@|diff |index |--- |\+\+\+ |\\ No newline)/u.test(line)) return 'meta'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

export function DiffBlock({ value, limit = 80 }: { value: string; limit?: number }) {
  const [expanded, setExpanded] = useState(false)
  const lines = value.split('\n')
  const visible = expanded ? lines : lines.slice(0, limit)
  return (
    <div className="chat-diff">
      {visible.map((line, index) => {
        const kind = diffLineKind(line)
        const text = kind === 'add' || kind === 'del' ? line.slice(1) : line
        return (
          <div key={index} className={`chat-diff-line ${kind}`}>
            <span className="chat-diff-mark" aria-hidden="true">{kind === 'add' ? '+' : kind === 'del' ? '−' : ' '}</span>
            <span className="chat-diff-text">{text}</span>
          </div>
        )
      })}
      {lines.length > limit ? (
        <button type="button" className="chat-diff-more" onClick={() => setExpanded((current) => !current)}>
          {expanded ? 'Show less' : `Show ${String(lines.length - limit)} more lines`}
        </button>
      ) : null}
    </div>
  )
}
