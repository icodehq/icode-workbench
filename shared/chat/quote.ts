/** Format a transcript selection as the Markdown blockquote sent to the composer. */
export function formatChatQuote(text: string): string {
  const lines = text.trim().split(/\r?\n/gu)
  return `${lines.map((line) => (line.trim() !== '' ? `> ${line}` : '>')).join('\n')}\n\n`
}

/** Append a formatted quote after what the draft already holds, as typing it would. */
export function appendChatQuote(draft: string, quote: string): string {
  const kept = draft.trimEnd()
  return kept === '' ? quote : `${kept}\n\n${quote}`
}
