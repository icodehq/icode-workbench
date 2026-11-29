import { cn } from '../../../lib/class-names'

type FormProps = React.ComponentProps<'form'>

/**
 * The native form wrapper.
 *
 * `contents` keeps the dialog's existing block flow while still giving Enter a
 * submit target; a form that owns a real box (the new-session form) replaces
 * the class. `noValidate` leaves validation to the app, which disables the
 * primary action until the form is valid.
 */
export function Form({
  className,
  noValidate = true,
  ...props
}: FormProps): React.JSX.Element {
  return <form {...props} noValidate={noValidate} className={cn('contents', className)} />
}
