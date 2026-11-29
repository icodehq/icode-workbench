import { cloneElement, isValidElement, useId } from 'react'
import { cn } from '../../../lib/class-names'

type ControlProps = {
  id?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
}

type FieldProps = {
  label: React.ReactNode
  children: React.ReactNode
  /**
   * `row` keeps the fixed label column used by the new-session form; `stack`
   * puts the small uppercase label above the control, the shape the bot forms
   * use.
   */
  layout?: 'row' | 'stack'
  /** A persistent note, such as what a field is for. */
  hint?: React.ReactNode
  /** An inline validation message; also marks the control invalid. */
  error?: React.ReactNode
  className?: string
}

/**
 * One label/control pair.
 *
 * The label is associated with the control by `htmlFor` (a wrapping label would
 * fold the hint into the accessible name), and the hint or error is exposed
 * through `aria-describedby`. `error` also sets `aria-invalid`, which the
 * control shell paints destructive.
 */
export function Field({
  label,
  children,
  layout = 'row',
  hint,
  error,
  className
}: FieldProps): React.JSX.Element {
  const generatedId = useId()
  const noteId = useId()
  const element = isValidElement(children)
    ? (children as React.ReactElement<ControlProps>)
    : null
  const controlId = element?.props.id ?? generatedId
  const note = error ?? hint
  const existingDescribedBy = element?.props['aria-describedby']
  const describedBy =
    note === undefined
      ? existingDescribedBy
      : [existingDescribedBy, noteId].filter(Boolean).join(' ')

  const control =
    element === null
      ? children
      : cloneElement(element, {
          id: controlId,
          'aria-describedby': describedBy,
          'aria-invalid':
            error !== undefined ? true : element.props['aria-invalid']
        })

  const noteNode =
    note !== undefined ? (
      <span
        id={noteId}
        className={cn(
          'text-[10.5px] leading-relaxed',
          error !== undefined ? 'text-destructive' : 'text-muted-foreground'
        )}
      >
        {note}
      </span>
    ) : null

  if (layout === 'stack') {
    return (
      <div className={cn('block', className)}>
        <label
          htmlFor={controlId}
          className="block text-[10px] uppercase tracking-wide text-muted-foreground"
        >
          {label}
        </label>
        <div className="mt-1">{control}</div>
        {noteNode !== null ? <div className="mt-1">{noteNode}</div> : null}
      </div>
    )
  }
  return (
    <div className={cn('grid grid-cols-[6.5rem_1fr] items-center gap-3', className)}>
      <label
        htmlFor={controlId}
        className="text-[11px] font-medium text-muted-foreground"
      >
        {label}
      </label>
      {control}
      {noteNode !== null ? <div className="col-start-2">{noteNode}</div> : null}
    </div>
  )
}
