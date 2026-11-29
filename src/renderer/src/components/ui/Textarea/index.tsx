import { cn } from '../../../lib/class-names'
import { CONTROL_BASE, type ControlSize } from '../control'

const TEXTAREA_SIZE = {
  sm: 'min-h-16 px-2 py-1.5 text-[12px]',
  md: 'min-h-20 px-2.5 py-2 text-[12px]'
} as const

type TextareaProps = Omit<React.ComponentProps<'textarea'>, 'size'> & {
  size?: ControlSize
}

/** The multi-line field; callers set a height when the content needs one. */
export function Textarea({
  size = 'sm',
  className,
  ...props
}: TextareaProps): React.JSX.Element {
  return (
    <textarea
      {...props}
      className={cn(CONTROL_BASE, 'resize-none', TEXTAREA_SIZE[size], className)}
    />
  )
}
