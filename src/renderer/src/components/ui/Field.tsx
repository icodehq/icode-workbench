import { cn } from '../../lib/class-names'

type FieldProps = {
  label: React.ReactNode
  children: React.ReactNode
  /**
   * `row` keeps the fixed label column used by the new-session form; `stack`
   * puts the small uppercase label above the control, the shape the bot forms
   * use. Both are a real `<label>`, so clicking the label focuses the control.
   */
  layout?: 'row' | 'stack'
  hint?: React.ReactNode
  className?: string
}

/** One label/control pair; the layout decides where the label sits. */
export function Field({
  label,
  children,
  layout = 'row',
  hint,
  className
}: FieldProps): React.JSX.Element {
  if (layout === 'stack') {
    return (
      <label className={cn('block', className)}>
        <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <span className="mt-1 block">{children}</span>
        {hint !== undefined ? (
          <span className="mt-1 block text-[10.5px] leading-relaxed text-muted-foreground">
            {hint}
          </span>
        ) : null}
      </label>
    )
  }
  return (
    <label className={cn('grid grid-cols-[6.5rem_1fr] items-center gap-3', className)}>
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      {children}
      {hint !== undefined ? (
        <span className="col-start-2 text-[10.5px] leading-relaxed text-muted-foreground">
          {hint}
        </span>
      ) : null}
    </label>
  )
}
