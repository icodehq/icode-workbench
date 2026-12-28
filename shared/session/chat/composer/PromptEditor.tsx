import {
  forwardRef,
  useImperativeHandle,
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react'

import { Textarea, type TextareaAutoSize } from '@shared/ui'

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
  onCompositionStart?: () => void
  onCompositionEnd?: (value: string, caret: number) => void
  placeholder: string
  disabled: boolean
  ariaLabel: string
  ariaExpanded?: boolean
  ariaControls?: string
  ariaActiveDescendant?: string
  title?: string
  className?: string
  autoSize?: TextareaAutoSize
}

const DEFAULT_CLASS_NAME = 'min-h-12 px-2 py-1'
const DEFAULT_AUTO_SIZE: TextareaAutoSize = { minRows: 2, maxRows: 8 }

/** The composer's text surface. The handle is the seam a richer editor replaces. */
export const PromptEditor = forwardRef<PromptEditorHandle, PromptEditorProps>(function PromptEditor(
  {
    value,
    onChange,
    onSelect,
    onKeyDown,
    onPaste,
    onCompositionStart,
    onCompositionEnd,
    placeholder,
    disabled,
    ariaLabel,
    ariaExpanded,
    ariaControls,
    ariaActiveDescendant,
    title,
    className = DEFAULT_CLASS_NAME,
    autoSize = DEFAULT_AUTO_SIZE,
  },
  ref,
) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const composingRef = useRef(false)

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
    <div
      className="min-w-0"
      role="combobox"
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded ?? false}
      aria-controls={ariaControls}
      aria-activedescendant={ariaActiveDescendant}
      data-composer-editor=""
    >
      <Textarea
        ref={inputRef}
        value={value}
        disabled={disabled}
        rows={1}
        autoSize={autoSize}
        bordered={false}
        className={className}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-controls={ariaControls}
        aria-activedescendant={ariaActiveDescendant}
        title={title}
        onChange={(event) => {
          const element = event.currentTarget
          onChange(element.value, element.selectionStart ?? element.value.length)
        }}
        onSelect={(event) => {
          if (composingRef.current) return
          const element = event.currentTarget
          onSelect(element.value, element.selectionStart ?? element.value.length)
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onCompositionStart={() => {
          composingRef.current = true
          onCompositionStart?.()
        }}
        onCompositionEnd={(event) => {
          composingRef.current = false
          const element = event.currentTarget
          onCompositionEnd?.(element.value, element.selectionStart ?? element.value.length)
        }}
      />
    </div>
  )
})
