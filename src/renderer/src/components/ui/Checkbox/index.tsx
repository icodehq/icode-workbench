import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, ComponentProps, ReactNode, Ref } from 'react'
import { Check, Minus } from 'lucide-react'
import { cn } from '../../../lib/class-names'

export type CheckboxProps = Omit<ComponentProps<'input'>, 'type' | 'size'> & {
  /** Mixed state: a dash and "mixed" to assistive tech. */
  indeterminate?: boolean
  /**
   * Label text. Omit it for a bare box inside a row that already owns its
   * label; the row's label still toggles the native input.
   */
  children?: ReactNode
  /** Classes for the label row, or for the bare box when there is no label. */
  className?: string
}

/**
 * A checkbox with a native input underneath and an app-styled box on top.
 *
 * The real `<input type="checkbox">` stays in the DOM for keyboard, forms and
 * assistive tech; it is transparent and covers the 16px box, so a click lands
 * on the native control. The box is drawn with tokens and a lucide glyph, and
 * the app focus ring moves from the invisible input to the visible box.
 */
export function Checkbox({
  indeterminate = false,
  children,
  className,
  checked,
  defaultChecked = false,
  disabled = false,
  onChange,
  ref,
  ...rest
}: CheckboxProps & { ref?: Ref<HTMLInputElement> }): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const [innerChecked, setInnerChecked] = useState(defaultChecked)
  const controlled = checked !== undefined
  const isChecked = controlled ? checked : innerChecked

  useEffect(() => {
    if (inputRef.current !== null) inputRef.current.indeterminate = indeterminate
  }, [indeterminate])

  const setRef = useCallback(
    (node: HTMLInputElement | null): void => {
      inputRef.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref !== null && ref !== undefined) ref.current = node
    },
    [ref]
  )

  const control = (
    <span className="relative inline-flex size-4 shrink-0">
      <input
        {...rest}
        ref={setRef}
        type="checkbox"
        checked={isChecked}
        disabled={disabled}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          if (!controlled) setInnerChecked(event.target.checked)
          onChange?.(event)
        }}
        className="peer absolute inset-0 z-10 size-full cursor-pointer opacity-0 outline-none disabled:cursor-not-allowed"
      />
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none flex size-4 items-center justify-center rounded-[4px] border transition-colors duration-[120ms] group-active:scale-95 motion-reduce:transition-none',
          isChecked || indeterminate
            ? 'border-accent bg-accent text-accent-ink'
            : cn('border-border bg-background', !disabled && 'group-hover:border-accent'),
          'peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-[var(--icode-focus)]',
          'peer-aria-invalid:border-destructive'
        )}
      >
        {indeterminate ? (
          <Minus size={11} strokeWidth={3} data-checkbox-icon="indeterminate" />
        ) : isChecked ? (
          <Check size={11} strokeWidth={3} data-checkbox-icon="check" />
        ) : null}
      </span>
    </span>
  )

  if (children === undefined || children === null || children === false) {
    return (
      <span
        className={cn(
          'group inline-flex shrink-0 align-middle',
          disabled && 'cursor-not-allowed opacity-50',
          className
        )}
      >
        {control}
      </span>
    )
  }

  return (
    <label
      className={cn(
        'group flex cursor-pointer items-start gap-2 leading-relaxed',
        disabled && 'cursor-not-allowed opacity-50',
        className
      )}
    >
      {control}
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  )
}
