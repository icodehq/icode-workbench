export interface ProgressProps {
  /** 0-100, or null/undefined for an indeterminate bar. */
  value?: number | null
  label?: string
  className?: string
}

/**
 * A slim determinate/indeterminate progress bar. It stays a plain track and
 * fill so it can sit inside compact dialogs without adding motion noise.
 */
export function Progress({ value, label, className = '' }: ProgressProps) {
  const determinate = typeof value === 'number' && Number.isFinite(value)
  const percent = determinate ? Math.min(100, Math.max(0, value)) : null
  return (
    <div
      role="progressbar"
      aria-label={label ?? 'Progress'}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(percent !== null ? { 'aria-valuenow': Math.round(percent) } : {})}
      className={`h-1.5 w-full overflow-hidden rounded-full bg-panel-raised ${className}`}
    >
      <div
        className={`h-full rounded-full bg-accent transition-[width] duration-300 ease-out motion-reduce:transition-none ${
          percent === null ? 'progress-indeterminate w-1/3' : ''
        }`}
        style={percent !== null ? { width: `${percent}%` } : undefined}
      />
    </div>
  )
}
