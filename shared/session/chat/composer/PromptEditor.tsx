import {
  forwardRef,
  useImperativeHandle,
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react'

import { Textarea } from '@shared/ui'

export interface PromptEditorHandle {
  focus: () => void
  getValue: () => string
  getSelection: () => { start: number; end: number }
  setSelection: (start: number, end: number) => void
}

export interface PromptEditorProps {
  value: string
  onChange: (value: string, caret: number) => void
  onSelect: (value: string, caret: number) => void
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void
  placeholder: string
  disabled: boolean
  ariaLabel: string
}

/** The composer's text surface. The handle is the seam a richer editor replaces. */
export const PromptEditor = forwardRef<PromptEditorHandle, PromptEditorProps>(function PromptEditor(
  { value, onChange, onSelect, onKeyDown, onPaste, placeholder, disabled, ariaLabel },
  ref,
) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null)

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    getValue: () => inputRef.current?.value ?? '',
    getSelection: () => {
      const element = inputRef.current
      if (element === null) return { start: 0, end: 0 }
      return { start: element.selectionStart ?? 0, end: element.selectionEnd ?? 0 }
    },
    setSelection: (start, end) => {
      const element = inputRef.current
      if (element === null) return
      element.focus()
      element.setSelectionRange(start, end)
    },
  }), [])

  return (
    <Textarea
      ref={inputRef}
      value={value}
      disabled={disabled}
      rows={1}
      autoSize={{ minRows: 2, maxRows: 8 }}
      bordered={false}
      className="min-h-12 px-2 py-1"
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(event) => {
        const element = event.currentTarget
        onChange(element.value, element.selectionStart ?? element.value.length)
      }}
      onSelect={(event) => {
        const element = event.currentTarget
        onSelect(element.value, element.selectionStart ?? element.value.length)
      }}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
    />
  )
})
