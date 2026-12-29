import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'

import type { ComposerPicker } from './prompt'
import type { PromptEditorHandle } from './PromptEditor'

export type ComposerPickerSource = 'enter' | 'tab' | 'click'

export interface ComposerPickerAdapter {
  /** Derive the picker for the current draft/caret, or null when closed. */
  derive: (value: string, caret: number) => ComposerPicker | null
  /** Surface capability gate: return false to keep this picker hidden. */
  available?: (picker: ComposerPicker) => boolean
  /** Highlighted row when a picker token/query appears. */
  initialActive: (picker: ComposerPicker) => number
  /** Called whenever a picker is shown (session command lazy-load). */
  onSync?: (picker: ComposerPicker) => void
  /** Keep an open picker while selection events fire (e.g. button-opened menu). */
  keepOnSelect?: (picker: ComposerPicker) => boolean
  /** Rows currently visible in the picker. */
  itemCount: (picker: ComposerPicker) => number
  /** Complete the row at `index`. */
  choose: (picker: ComposerPicker, index: number, source: ComposerPickerSource) => void
  /** Swallow Enter while the picker is open even with zero rows. */
  swallowEmptyEnter?: boolean
}

export interface UseComposerCoreOptions {
  initialDraft?: string | (() => string)
  picker: ComposerPickerAdapter
  /** Enter without Shift while no picker consumed the key and IME is idle. */
  onEnter: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  /** Escape while no picker consumed the key and IME is idle. */
  onEscape?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
}

/**
 * Shared editor/draft/picker core for every chat composer surface: caret-aware
 * picker state, keyboard routing, IME composition guard, dismissal and draft
 * insertion helpers. Surface hooks supply the picker adapter and send chords.
 */
export function useComposerCore({
  initialDraft = '',
  picker: pickerAdapter,
  onEnter,
  onEscape,
}: UseComposerCoreOptions) {
  const [draft, setDraftState] = useState(() => (
    typeof initialDraft === 'function' ? initialDraft() : initialDraft
  ))
  const draftRef = useRef(draft)
  draftRef.current = draft
  const updateDraft = useCallback((next: string | ((current: string) => string)): string => {
    const current = draftRef.current
    const value = typeof next === 'function' ? next(current) : next
    draftRef.current = value
    setDraftState(value)
    return value
  }, [])

  const [picker, setPickerState] = useState<ComposerPicker | null>(null)
  const pickerRef = useRef<ComposerPicker | null>(null)
  const setPicker = useCallback((next: ComposerPicker | null) => {
    pickerRef.current = next
    setPickerState(next)
  }, [])
  const [pickerActive, setPickerActiveState] = useState(0)
  const activeRef = useRef(0)
  const setPickerActive = useCallback((next: number | ((active: number) => number)) => {
    const value = typeof next === 'function' ? next(activeRef.current) : next
    activeRef.current = value
    setPickerActiveState(value)
  }, [])

  const editorRef = useRef<PromptEditorHandle | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pickerListRef = useRef<HTMLDivElement | null>(null)
  const pickerSignatureRef = useRef<string | null>(null)
  const dismissedKeyRef = useRef<string | null>(null)
  // Programmatic completions must not immediately reopen the picker when the
  // editor reports the selection change for the value they just wrote.
  const suppressedValueRef = useRef<string | null>(null)
  const pendingSelectionRef = useRef<{ value: string; start: number; end: number } | null>(null)
  const composingRef = useRef(false)
  const adapterRef = useRef(pickerAdapter)
  adapterRef.current = pickerAdapter
  const onEnterRef = useRef(onEnter)
  onEnterRef.current = onEnter
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape

  const reactId = useId()
  const pickerListId = `${reactId}-listbox`
  const pickerOptionId = useCallback(
    (index: number) => `${reactId}-option-${String(index)}`,
    [reactId],
  )

  const syncPicker = useCallback((value: string, caret: number) => {
    if (suppressedValueRef.current !== null) {
      if (suppressedValueRef.current === value) {
        pickerSignatureRef.current = null
        setPicker(null)
        return
      }
      suppressedValueRef.current = null
    }
    const adapter = adapterRef.current
    const next = adapter.derive(value, caret)
    if (next === null) {
      pickerSignatureRef.current = null
      dismissedKeyRef.current = null
      setPicker(null)
      return
    }
    if (adapter.available !== undefined && !adapter.available(next)) {
      pickerSignatureRef.current = null
      setPicker(null)
      return
    }
    if (next.tokenKey === dismissedKeyRef.current) {
      pickerSignatureRef.current = null
      setPicker(null)
      return
    }
    // A different trigger opened; the previous dismissal no longer applies.
    dismissedKeyRef.current = null
    const signature = `${next.kind}:${next.tokenKey}:${next.query}`
    if (pickerSignatureRef.current !== signature) {
      pickerSignatureRef.current = signature
      setPickerActive(adapter.initialActive(next))
    }
    setPicker(next)
    adapter.onSync?.(next)
  }, [setPicker, setPickerActive])

  const closePicker = useCallback(() => setPicker(null), [setPicker])

  const dismissPicker = useCallback(() => {
    const current = pickerRef.current
    if (current === null) return
    dismissedKeyRef.current = current.tokenKey
    pickerSignatureRef.current = null
    setPicker(null)
  }, [setPicker])

  const clearDismissed = useCallback(() => {
    dismissedKeyRef.current = null
  }, [])

  const resetPicker = useCallback(() => {
    pickerSignatureRef.current = null
    dismissedKeyRef.current = null
    suppressedValueRef.current = null
    activeRef.current = 0
    setPickerActiveState(0)
    setPicker(null)
  }, [setPicker])

  const openPicker = useCallback((next: ComposerPicker) => {
    pickerSignatureRef.current = `${next.kind}:${next.tokenKey}:${next.query}`
    dismissedKeyRef.current = null
    activeRef.current = 0
    setPickerActiveState(0)
    setPicker(next)
  }, [setPicker])

  const choosePicker = useCallback((index: number, source: ComposerPickerSource = 'click') => {
    const current = pickerRef.current
    if (current === null) return
    adapterRef.current.choose(current, index, source)
  }, [])

  const queueSelection = useCallback((value: string, start: number, end = start) => {
    pendingSelectionRef.current = { value, start, end }
  }, [])

  // Apply programmatic caret placement right after React commits the draft, so
  // it cannot race a later selection or the user typing.
  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current
    if (pending === null) return
    pendingSelectionRef.current = null
    if (pending.value !== draft) return
    const target = editorRef.current
    if (target === null) return
    target.focus()
    target.setSelection(pending.start, pending.end)
  }, [draft])

  const replaceDraftRange = useCallback((start: number, end: number, insertion: string): string => {
    const editor = editorRef.current
    const current = editor?.getValue() ?? draftRef.current
    const from = Math.max(0, Math.min(start, current.length))
    const to = Math.max(from, Math.min(end, current.length))
    const next = current.slice(0, from) + insertion + current.slice(to)
    suppressedValueRef.current = next
    queueSelection(next, from + insertion.length, from + insertion.length)
    updateDraft(next)
    return next
  }, [queueSelection, updateDraft])

  const insertDraftText = useCallback((insertion: string) => {
    const editor = editorRef.current
    if (editor === null) {
      updateDraft(draftRef.current + insertion)
      return
    }
    const { start, end } = editor.getSelection()
    replaceDraftRange(start, end, insertion)
  }, [replaceDraftRange, updateDraft])

  const onEditorChange = useCallback((value: string, caret: number) => {
    updateDraft(value)
    if (composingRef.current) return
    syncPicker(value, caret)
  }, [syncPicker, updateDraft])

  const onEditorSelect = useCallback((value: string, caret: number) => {
    if (composingRef.current) return
    const current = pickerRef.current
    if (current !== null && adapterRef.current.keepOnSelect?.(current) === true) return
    syncPicker(value, caret)
  }, [syncPicker])

  const onCompositionStart = useCallback(() => {
    composingRef.current = true
    if (pickerRef.current !== null) {
      pickerSignatureRef.current = null
      setPicker(null)
    }
  }, [setPicker])

  const onCompositionEnd = useCallback((value: string, caret: number) => {
    composingRef.current = false
    updateDraft(value)
    syncPicker(value, caret)
  }, [syncPicker, updateDraft])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    const nativeComposing = (event.nativeEvent as unknown as { isComposing?: boolean }).isComposing === true
    if (nativeComposing || composingRef.current) return
    const current = pickerRef.current
    const adapter = adapterRef.current
    if (current !== null) {
      const count = adapter.itemCount(current)
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && count > 0) {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setPickerActive((active) => (active + step + count) % count)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
        if (count > 0) {
          event.preventDefault()
          const index = Math.min(activeRef.current, count - 1)
          adapter.choose(current, index, event.key === 'Enter' ? 'enter' : 'tab')
          return
        }
        if (event.key === 'Enter' && adapter.swallowEmptyEnter === true) {
          event.preventDefault()
          return
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        dismissPicker()
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      onEnterRef.current(event)
      return
    }
    if (event.key === 'Escape') {
      onEscapeRef.current?.(event)
    }
  }, [dismissPicker, setPickerActive])

  useEffect(() => {
    if (picker === null) return
    const element = pickerListRef.current?.querySelector<HTMLElement>(
      `[data-picker-index="${String(pickerActive)}"]`,
    )
    element?.scrollIntoView({ block: 'nearest' })
  }, [picker, pickerActive])

  return {
    draft,
    setDraft: updateDraft,
    picker,
    pickerActive,
    setPickerActive,
    closePicker,
    dismissPicker,
    clearDismissed,
    resetPicker,
    openPicker,
    choosePicker,
    pickerListRef,
    pickerListId,
    pickerOptionId,
    editorRef,
    fileInputRef,
    replaceDraftRange,
    queueSelection,
    insertDraftText,
    onEditorChange,
    onEditorSelect,
    onKeyDown,
    onCompositionStart,
    onCompositionEnd,
  }
}
