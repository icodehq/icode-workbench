import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { cn } from '../../../lib/class-names'

export type SegmentedValue = string | number

export type SegmentedOption = {
  value: SegmentedValue
  label: ReactNode
  icon?: ReactNode
  disabled?: boolean
  /** Native title for the option. */
  title?: string
  /** Test hook; lands on the clickable label. */
  testId?: string
}

export type SegmentedOptionInput = SegmentedValue | SegmentedOption

export type SegmentedProps = {
  options: readonly SegmentedOptionInput[]
  value?: SegmentedValue
  defaultValue?: SegmentedValue
  onChange?: (value: SegmentedValue) => void
  size?: 'sm' | 'md'
  /** Stretch the control and its options to the container width. */
  block?: boolean
  disabled?: boolean
  className?: string
  'aria-label'?: string
  'aria-labelledby'?: string
}

const SIZE = {
  sm: 'px-2 py-1 text-[10.5px]',
  md: 'px-3 py-1.5 text-[11.5px]'
} as const

// Measure before paint in the renderer; fall back to a passive effect during
// server rendering so the component can be tested without DOM warnings.
const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect

function normalize(options: readonly SegmentedOptionInput[]): SegmentedOption[] {
  return options.map((option) =>
    typeof option === 'object'
      ? option
      : { value: option, label: String(option) }
  )
}

/**
 * A segmented control in Ant's shape.
 *
 * A native radio group does the work — hidden radios share a name, so arrow
 * keys, focus and selection follow the platform's radio semantics. The selected
 * option is marked by a thumb measured from its label and slid into place, the
 * detail that makes a segmented control feel like one moving object.
 */
export function Segmented({
  options,
  value,
  defaultValue,
  onChange,
  size = 'sm',
  block = false,
  disabled = false,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy
}: SegmentedProps): React.JSX.Element {
  const groupName = useId()
  const normalized = useMemo(() => normalize(options), [options])
  const [inner, setInner] = useState<SegmentedValue | undefined>(
    () => defaultValue ?? normalized[0]?.value
  )
  const selected = value !== undefined ? value : inner
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null)
  const [ready, setReady] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const items = useRef<Array<HTMLLabelElement | null>>([])

  const optionKey = normalized
    .map((option) => `${String(option.value)}:${option.disabled === true ? '1' : '0'}`)
    .join('|')

  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current
    if (container === null) return

    const position = (): void => {
      const index = normalized.findIndex((option) => option.value === selected)
      const item = index >= 0 ? items.current[index] : null
      if (item === null || item === undefined) {
        setThumb(null)
        return
      }
      const left = item.offsetLeft
      const width = item.offsetWidth
      setThumb((previous) =>
        previous !== null && previous.left === left && previous.width === width
          ? previous
          : { left, width }
      )
    }

    position()
    setReady(true)

    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(position)
    observer.observe(container)
    for (const item of items.current) {
      if (item !== null) observer.observe(item)
    }
    return () => observer.disconnect()
  }, [selected, optionKey, size, disabled])

  const choose = (next: SegmentedValue): void => {
    if (value === undefined) setInner(next)
    onChange?.(next)
  }

  return (
    <div
      ref={containerRef}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-orientation="horizontal"
      aria-disabled={disabled || undefined}
      className={cn(
        'relative flex select-none items-stretch rounded-md bg-muted p-0.5',
        block ? 'w-full' : 'inline-flex',
        className
      )}
    >
      {thumb !== null ? (
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute bottom-0.5 top-0.5 rounded bg-accent/15 shadow-sm',
            ready
              ? 'transition-[transform,width] duration-200 ease-out motion-reduce:transition-none'
              : 'transition-none'
          )}
          style={{
            transform: `translateX(${String(thumb.left)}px)`,
            width: `${String(thumb.width)}px`
          }}
        />
      ) : null}
      {normalized.map((option, index) => {
        const optionDisabled = disabled || option.disabled === true
        const isSelected = option.value === selected
        return (
          <label
            key={String(option.value)}
            ref={(node) => {
              items.current[index] = node
            }}
            title={option.title}
            data-testid={option.testId}
            className={cn(
              'relative z-10 flex min-w-0 items-center justify-center rounded font-medium transition-colors',
              block && 'flex-1',
              SIZE[size],
              optionDisabled
                ? 'cursor-not-allowed opacity-50'
                : 'cursor-pointer active:bg-foreground/5',
              isSelected
                ? 'text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <input
              type="radio"
              name={groupName}
              className="peer sr-only"
              checked={isSelected}
              disabled={optionDisabled}
              onChange={() => choose(option.value)}
            />
            <span className="flex min-w-0 items-center justify-center gap-1 rounded peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-[var(--icode-focus)]">
              {option.icon !== undefined ? (
                <span className="shrink-0">{option.icon}</span>
              ) : null}
              <span className="min-w-0 truncate">{option.label}</span>
            </span>
          </label>
        )
      })}
    </div>
  )
}
