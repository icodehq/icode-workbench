import { cn } from '../../../lib/class-names'

export type ProgressSize = 'sm' | 'md'

export type ProgressClassNames = {
  /** The rail behind the fill. */
  rail?: string
  /** The filled track. */
  track?: string
}

export type ProgressProps = {
  /** 0–100; `null` renders the indeterminate sliding bar. */
  value: number | null
  /** Accessible name; use this or `labelledBy`. */
  label?: string
  /** Id of visible text that names the progress. */
  labelledBy?: string
  /** Spoken value, when the bare percentage is not the right description. */
  valueText?: string
  size?: ProgressSize
  className?: string
  classNames?: ProgressClassNames
}

const SIZE: Record<ProgressSize, string> = {
  sm: 'h-1',
  md: 'h-1.5'
}

/** Clamp a percentage into 0–100; non-finite values read as zero. */
export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

/**
 * A horizontal progress bar.
 *
 * Determinate values expose `aria-valuenow`; `null` is a true indeterminate
 * state — no value is announced, and a single accent segment travels across
 * the rail. The bar owns only the track; callers keep their own phase text and
 * percentage readout.
 */
export function Progress({
  value,
  label,
  labelledBy,
  valueText,
  size = 'sm',
  className,
  classNames
}: ProgressProps): React.JSX.Element {
  const indeterminate = value === null
  const percent = indeterminate ? 0 : clampProgress(value)
  const trackClassName =
    'h-full rounded-full bg-accent transition-[width] duration-200 ease-out motion-reduce:transition-none'

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : percent}
      aria-valuetext={valueText}
      data-state={indeterminate ? 'indeterminate' : 'determinate'}
      className={cn(
        'w-full overflow-hidden rounded-full bg-muted',
        SIZE[size],
        className,
        classNames?.rail
      )}
    >
      {indeterminate ? (
        <div
          className={cn('icode-progress-indeterminate', trackClassName, classNames?.track)}
        />
      ) : (
        <div
          className={cn(trackClassName, classNames?.track)}
          style={{ width: `${String(percent)}%` }}
        />
      )}
    </div>
  )
}
