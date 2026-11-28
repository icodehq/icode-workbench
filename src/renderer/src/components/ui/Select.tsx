import { cn } from '../../lib/class-names'
import { CONTROL_BASE, CONTROL_SIZE, type ControlSize } from './control'

type SelectProps = Omit<React.ComponentProps<'select'>, 'size'> & {
  size?: ControlSize
}

/** The native select, styled like the rest of the form controls. */
export function Select({ size = 'sm', className, ...props }: SelectProps): React.JSX.Element {
  return <select {...props} className={cn(CONTROL_BASE, CONTROL_SIZE[size], className)} />
}
