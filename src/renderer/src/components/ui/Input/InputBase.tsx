import { useCallback, useRef, useState } from 'react'
import type { ChangeEvent, ComponentProps, KeyboardEvent, ReactNode, Ref } from 'react'
import { X } from 'lucide-react'
import { useT } from '../../../i18n/use-i18n'
import { cn } from '../../../lib/class-names'
import { CONTROL_BASE, CONTROL_SIZE, type ControlSize } from '../control'

export type InputVariant = 'outlined' | 'filled' | 'borderless' | 'underlined'
export type InputStatus = 'error' | 'warning'

export type ShowCountFormatter = (args: {
  value: string
  count: number
  maxLength?: number
}) => ReactNode

export type InputCount = {
  /** Denominator the counter shows; `maxLength` is used when omitted. */
  max?: number
  /** `true` shows the default counter, a formatter replaces it. */
  show?: boolean | ShowCountFormatter
}

export type InputProps = Omit<ComponentProps<'input'>, 'size' | 'prefix'> & {
  size?: ControlSize
  /** Visual surface; outlined is the app default. */
  variant?: InputVariant
  /** Error reads destructive; warning reads amber. */
  status?: InputStatus
  prefix?: ReactNode
  suffix?: ReactNode
  addonBefore?: ReactNode
  addonAfter?: ReactNode
  /** Shows a clear button while the field is hovered or focused. */
  allowClear?: boolean | { clearIcon?: ReactNode }
  /** Shorthand counter; `count` also works. */
  showCount?: boolean | { formatter: ShowCountFormatter }
  count?: InputCount
  onClear?: () => void
  onPressEnter?: (event: KeyboardEvent<HTMLInputElement>) => void
  rootClassName?: string
}

const ADDON_CLASS =
  'flex items-center border border-border bg-muted/40 px-2 text-[11px] text-muted-foreground'

const VARIANT_CLASS: Record<InputVariant, string> = {
  outlined: '',
  filled: 'border-transparent bg-muted focus:border-accent',
  borderless: 'border-transparent bg-transparent focus:border-transparent',
  underlined: 'rounded-none border-x-0 border-t-0 border-b border-border bg-transparent'
}

/**
 * The text field shared by dialogs and settings forms.
 *
 * The native input stays the control — it keeps the app focus ring and form
 * semantics — while the Ant-style shell adds the pieces forms keep asking for:
 * prefix/suffix nodes, addons, a clear button, a character counter, variants
 * and a validation status. The clear button dispatches a real input event, so
 * it clears a controlled parent through the same onChange path as typing.
 */
export function InputBase({
  size = 'sm',
  variant = 'outlined',
  status,
  prefix,
  suffix,
  addonBefore,
  addonAfter,
  allowClear = false,
  showCount,
  count,
  onClear,
  onPressEnter,
  rootClassName,
  className,
  disabled,
  readOnly,
  value,
  defaultValue,
  onChange,
  onKeyDown,
  onFocus,
  onBlur,
  onMouseEnter,
  onMouseLeave,
  maxLength,
  ref,
  'aria-invalid': ariaInvalid,
  ...rest
}: InputProps & { ref?: Ref<HTMLInputElement> }): React.JSX.Element {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  const [innerValue, setInnerValue] = useState(() => String(defaultValue ?? ''))
  const [focused, setFocused] = useState(false)
  const [hovered, setHovered] = useState(false)

  const controlled = value !== undefined
  const currentValue = controlled ? String(value ?? '') : innerValue
  const invalid = status === 'error' || ariaInvalid === true
  const limit = count?.max ?? maxLength
  const show = count?.show ?? showCount
  const showCounter = show !== undefined && show !== false
  const formatter =
    typeof show === 'function' ? show : typeof show === 'object' ? show.formatter : undefined
  const counter = !showCounter
    ? null
    : formatter !== undefined
      ? formatter({ value: currentValue, count: currentValue.length, maxLength: limit })
      : limit !== undefined
        ? `${currentValue.length} / ${limit}`
        : String(currentValue.length)

  const clearable = Boolean(allowClear) && currentValue.length > 0 && !disabled && !readOnly
  const showClear = clearable && (focused || hovered)
  // Apple-style restraint: an empty field does not advertise "0 / 120" at
  // rest; the counter appears while composing and stays while there is text.
  const counterVisible = counter !== null && (currentValue.length > 0 || focused || hovered)
  const hasRight = suffix !== undefined || showClear || counter !== null
  const clearIcon =
    typeof allowClear === 'object' && allowClear.clearIcon !== undefined ? (
      allowClear.clearIcon
    ) : (
      <X size={12} />
    )

  const setInputRef = useCallback(
    (node: HTMLInputElement | null): void => {
      inputRef.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref !== null && ref !== undefined) ref.current = node
    },
    [ref]
  )

  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    if (!controlled) setInnerValue(event.target.value)
    onChange?.(event)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') onPressEnter?.(event)
    onKeyDown?.(event)
  }

  const clear = (): void => {
    const input = inputRef.current
    if (input === null) return
    // Bypass React's value tracker and dispatch the event React listens for,
    // so a controlled parent clears through its ordinary onChange.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.focus({ preventScroll: true })
    onClear?.()
  }

  const inputClassName = cn(
    CONTROL_BASE,
    CONTROL_SIZE[size],
    VARIANT_CLASS[variant],
    status === 'warning' && 'border-signal focus:border-signal',
    status === 'error' && !ariaInvalid && 'border-destructive focus:border-destructive',
    prefix !== undefined && 'pl-8',
    counter !== null && hasRight ? 'pr-20' : counter !== null ? 'pr-14' : hasRight ? 'pr-8' : undefined,
    addonBefore !== undefined && 'rounded-l-none',
    addonAfter !== undefined && 'rounded-r-none',
    className
  )

  const control = (
    <div
      className={cn(
        'relative',
        addonBefore !== undefined || addonAfter !== undefined ? 'min-w-0 flex-1' : 'w-full'
      )}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        const next = event.relatedTarget
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
          setFocused(false)
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <input
        {...rest}
        ref={setInputRef}
        {...(controlled ? { value } : { defaultValue })}
        disabled={disabled}
        readOnly={readOnly}
        maxLength={maxLength}
        aria-invalid={invalid || ariaInvalid}
        className={inputClassName}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      />
      {prefix !== undefined ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-muted-foreground"
        >
          {prefix}
        </span>
      ) : null}
      {hasRight ? (
        <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center gap-1 text-muted-foreground">
          {suffix !== undefined ? (
            <span className="pointer-events-auto flex items-center">{suffix}</span>
          ) : null}
          {showClear ? (
            <button
              type="button"
              aria-label={t('common.clear')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={clear}
              className="pointer-events-auto flex h-5 w-5 items-center justify-center rounded-sm hover:bg-muted hover:text-foreground active:bg-muted active:text-foreground"
            >
              {clearIcon}
            </button>
          ) : null}
          {counter !== null ? (
            <span
              className={cn(
                'pointer-events-none text-[10.5px] tabular-nums text-muted-foreground transition-opacity duration-100',
                counterVisible ? 'opacity-100' : 'opacity-0'
              )}
            >
              {counter}
            </span>
          ) : null}
        </span>
      ) : null}
    </div>
  )

  if (addonBefore === undefined && addonAfter === undefined) {
    return <div className={cn('w-full', rootClassName)}>{control}</div>
  }

  return (
    <div className={cn('flex w-full items-stretch', rootClassName)}>
      {addonBefore !== undefined ? (
        <span className={cn(ADDON_CLASS, 'rounded-l-md border-r-0')}>{addonBefore}</span>
      ) : null}
      {control}
      {addonAfter !== undefined ? (
        <span className={cn(ADDON_CLASS, 'rounded-r-md border-l-0')}>{addonAfter}</span>
      ) : null}
    </div>
  )
}
