import { cn } from '../../lib/class-names'
import { CONTROL_BASE, CONTROL_SIZE, type ControlSize } from './control'

type InputProps = Omit<React.ComponentProps<'input'>, 'size'> & {
  size?: ControlSize
}

/** The single-line text field shared by dialogs and settings forms. */
export function Input({ size = 'sm', className, ...props }: InputProps): React.JSX.Element {
  return <input {...props} className={cn(CONTROL_BASE, CONTROL_SIZE[size], className)} />
}
