import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { usePrefersReducedMotion } from './use-prefers-reduced-motion'
import {
  playPacedText,
  receivePacedText,
  startPacedText,
  WORD_FADE_MS,
  type PacedText,
} from './paced-text'

/** Remember a row's reveal across windowing and the live → settled handoff. */
const remembered = new Map<string, PacedText>()
const MAX_REMEMBERED = 64

const FRAMES = {
  now: () => performance.now(),
  request: (step: () => void) => requestAnimationFrame(step),
  cancel: (frame: number) => cancelAnimationFrame(frame),
}

function remember(key: string, state: PacedText): void {
  remembered.delete(key)
  remembered.set(key, state)
  if (remembered.size > MAX_REMEMBERED) {
    const oldest = remembered.keys().next().value
    if (oldest !== undefined && oldest !== key) remembered.delete(oldest)
  }
}

/** Test seam: clear remembered reveals. */
export function resetChatPacedText(): void {
  remembered.clear()
}

export type ChatPacedText = {
  text: string
  /** New words are arriving, or a tail is still being revealed. */
  revealing: boolean
  /** Keep word/block fades armed briefly after the last reveal. */
  fading: boolean
}

export function useChatPacedText(
  pacingKey: string,
  text: string,
  streaming: boolean,
): ChatPacedText {
  const reducedMotion = usePrefersReducedMotion()
  const [initial] = useState(() =>
    startPacedText(text, streaming, remembered.get(pacingKey), performance.now()),
  )
  const pace = useRef(initial)
  const [shown, setShown] = useState(initial.shown)
  const shownRef = useRef(initial.shown)
  const [grew, setGrew] = useState(streaming && initial.shown < text.length)

  const publish = (next: PacedText): void => {
    pace.current = next
    remember(pacingKey, next)
    if (next.shown !== shownRef.current) {
      shownRef.current = next.shown
      setShown(next.shown)
    }
  }

  useLayoutEffect(() => {
    const previous = pace.current
    if (streaming && text.startsWith(previous.source) && text.length > previous.source.length) {
      setGrew(true)
    }
    publish(receivePacedText(previous, text, streaming, reducedMotion, performance.now()))
  }, [pacingKey, reducedMotion, streaming, text])

  const behind = !reducedMotion && shown < text.length
  useEffect(() => {
    if (!behind) {
      if (!streaming) remembered.delete(pacingKey)
      return
    }
    return playPacedText(
      () => pace.current,
      publish,
      FRAMES,
    )
  }, [behind, pacingKey, streaming, text])

  const revealing = !reducedMotion && ((streaming && grew) || behind)
  const [lingering, setLingering] = useState(false)
  useEffect(() => {
    if (revealing) {
      setLingering(true)
      return
    }
    const timer = setTimeout(() => setLingering(false), WORD_FADE_MS)
    return () => clearTimeout(timer)
  }, [revealing])

  return {
    text: reducedMotion ? text : text.slice(0, Math.min(shown, text.length)),
    revealing,
    fading: !reducedMotion && (revealing || lingering),
  }
}
