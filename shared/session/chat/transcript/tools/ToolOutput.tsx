import { useState } from 'react'

export function ToolOutput({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const limit = 4000
  const shown = expanded || text.length <= limit ? text : `${text.slice(0, limit)}\n…`
  return (
    <>
      <pre className="chat-output">{shown}</pre>
      {text.length > limit ? (
        <button type="button" className="chat-output-more" onClick={() => setExpanded((current) => !current)}>
          {expanded ? 'Show less' : 'Show full output'}
        </button>
      ) : null}
    </>
  )
}
