/** Paced reveal of streamed assistant text, the way Orca draws its prose frontier. */

/** Whitespace-free script ranges used as character-sized reveal units. */
export const SPACELESS_SCRIPT_RANGES = String.raw`⺀-퟿豈-￯`
const SPACELESS_SCRIPT_CHAR = new RegExp(`[${SPACELESS_SCRIPT_RANGES}]`, 'u')

export const PACED_REVEAL_MS = 350
export const WORD_FADE_MS = 300

export type PacedTextArrival = { from: number; to: number; at: number }

export type PacedText = {
  source: string
  /** Integer prefix currently visible; snapped to a word boundary. */
  shown: number
  arrivals: PacedTextArrival[]
}

export type PacedTextFrames = {
  now: () => number
  request: (step: () => void) => number
  cancel: (frame: number) => void
}

export function isSpacelessScriptChar(char: string): boolean {
  return SPACELESS_SCRIPT_CHAR.test(char)
}

function endsWord(char: string): boolean {
  return /\s/u.test(char) || isSpacelessScriptChar(char)
}

export function pacedTextEnd(text: string, position: number, holdPartialWord: boolean): number {
  const from = Math.floor(position)
  if (from >= text.length) return text.length
  let end = from
  while (end < text.length && !endsWord(text[end] ?? '')) end += 1
  if (end < text.length || !holdPartialWord) return end
  let start = from
  while (start > 0 && !endsWord(text[start - 1] ?? '')) start -= 1
  return start
}

export function arrivePacedText(previous: PacedText, source: string, at: number): PacedText {
  if (source === previous.source) return previous
  if (!source.startsWith(previous.source)) {
    return { source, shown: source.length, arrivals: [] }
  }
  return {
    ...previous,
    source,
    arrivals: [...previous.arrivals, { from: previous.source.length, to: source.length, at }],
  }
}

/** Each arrival has its own deadline; later arrivals can only bring earlier text forward. */
export function advancePacedText(
  previous: PacedText,
  now: number,
  revealMs = PACED_REVEAL_MS,
): PacedText {
  let position = previous.arrivals[0]?.from ?? previous.shown
  let due = previous.shown
  for (const arrival of previous.arrivals) {
    const fraction = Math.min(1, Math.max(0, (now - arrival.at) / revealMs))
    position += (arrival.to - arrival.from) * fraction
    if (fraction === 1) due = Math.max(due, arrival.to)
  }
  const shown = Math.max(due, pacedTextEnd(previous.source, position, due < previous.source.length))
  return {
    ...previous,
    shown: Math.max(previous.shown, shown),
    arrivals: previous.arrivals.filter((arrival) => arrival.at + revealMs > now),
  }
}

/**
 * Resume a remembered reveal on remount. A reply first seen while streaming starts
 * from zero; a remembered one keeps its position (the live row settling into a
 * completed message finishes its tail in place); text received while unmounted
 * shows without extra latency.
 */
export function startPacedText(
  text: string,
  streaming: boolean,
  remembered: PacedText | undefined,
  now: number,
  revealMs = PACED_REVEAL_MS,
): PacedText {
  if (remembered?.source === text) {
    return advancePacedText(remembered, now, revealMs)
  }
  const shown = streaming && remembered === undefined ? 0 : text.length
  return arrivePacedText({ source: text.slice(0, shown), shown, arrivals: [] }, text, now)
}

export function pacedTextAppended(previous: PacedText, text: string): boolean {
  return text.startsWith(previous.source) && text.length > previous.source.length
}

/** The reveal state once the row's text or streaming state changes. */
export function receivePacedText(
  previous: PacedText,
  text: string,
  streaming: boolean,
  reducedMotion: boolean,
  now: number,
  revealMs = PACED_REVEAL_MS,
): PacedText {
  const immediate =
    reducedMotion ||
    (!streaming &&
      !pacedTextAppended(previous, text) &&
      previous.shown === previous.source.length)
  return immediate
    ? { source: text, shown: text.length, arrivals: [] }
    : advancePacedText(arrivePacedText(previous, text, now), now, revealMs)
}

/** Step each frame until complete; deadline timers keep hidden windows on time. */
export function playPacedText(
  current: () => PacedText,
  step: (next: PacedText) => void,
  frames: PacedTextFrames,
  revealMs = PACED_REVEAL_MS,
): () => void {
  let frame = 0
  let deadline: ReturnType<typeof setTimeout> | undefined
  const tick = (): void => {
    frames.cancel(frame)
    clearTimeout(deadline)
    const now = frames.now()
    const next = advancePacedText(current(), now, revealMs)
    step(next)
    if (next.shown >= next.source.length) return
    frame = frames.request(tick)
    const earliest = Math.min(...next.arrivals.map((arrival) => arrival.at + revealMs))
    deadline = setTimeout(tick, Math.max(0, earliest - now))
  }
  tick()
  return () => {
    frames.cancel(frame)
    clearTimeout(deadline)
  }
}
