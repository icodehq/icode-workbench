import { Loader2 } from 'lucide-react'
import { cn } from '../../../lib/class-names'

/**
 * The app's button variants, mapped to the iCode tokens rather than shadcn's
 * primary/secondary names: `default` is the accent action, `outline` its
 * neutral partner, and the destructive pair reads as one vocabulary.
 *
 * Filled variants carry the medium weight; outline and ghost stay regular so a
 * dialog's Cancel does not compete with its action.
 */
const VARIANT = {
  /*
   * Hover moves the fill, never the whole button's opacity: dimming the label
   * with the fill is how a button loses contrast exactly when it is under the
   * pointer. The ink token already contrasts with the fill.
   */
  default: 'bg-accent font-medium text-accent-ink hover:bg-accent/90',
  outline: 'border border-border text-foreground hover:bg-muted',
  destructive: 'bg-destructive font-medium text-danger-ink hover:bg-destructive/90',
  /** The stop/discard treatment: red on its own weak fill, not a solid alarm. */
  'destructive-soft':
    'border border-destructive/50 bg-destructive/10 font-medium text-destructive hover:bg-destructive/20',
  /** Caution that is not a deletion (archive, detach); amber, not the red alarm. */
  warning:
    'border border-signal-line bg-signal-weak font-medium text-signal hover:bg-signal/15',
  info: 'bg-info font-medium text-info-ink hover:bg-info/90',
  ghost: 'text-muted-foreground hover:bg-muted hover:text-foreground'
} as const

/**
 * Minimum heights match the surfaces these buttons live on: `default` for
 * dialog and form footers, `sm` for the compact update prompt, and the two
 * icon sizes for header affordances. They are minimums so a wrapped label
 * grows the button instead of clipping. Horizontal padding is unified at
 * 12px; the old filled buttons used 14px, a 2px difference we trade for one
 * rule.
 */
const SIZE = {
  default: 'min-h-9 px-3 text-[12px]',
  sm: 'min-h-8 px-3 text-[11.5px]',
  icon: 'h-7 w-7 shrink-0 p-0 active:scale-90',
  'icon-sm': 'h-6 w-6 shrink-0 p-0 active:scale-90'
} as const

type ButtonProps = React.ComponentProps<'button'> & {
  variant?: keyof typeof VARIANT
  size?: keyof typeof SIZE
  /** Disables the button and leads the label with a spinner while work runs. */
  busy?: boolean
}

/**
 * One button for the design system: variants, sizes, disabled state and the
 * app's press language (100ms scale, reduced-motion aware) in one place.
 *
 * The variant maps replace class-variance-authority: with two dimensions and
 * six variants a record is easier to read than a cva config, and `cn` already
 * resolves the caller's overrides. CVA can come back if the matrix grows.
 */
export function Button({
  variant = 'default',
  size = 'default',
  busy = false,
  type = 'button',
  disabled,
  className,
  children,
  ...props
}: ButtonProps): React.JSX.Element {
  return (
    <button
      {...props}
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(
        /*
         * Labels wrap instead of overflowing the panel when a translation runs
         * long (the old buttons wrapped); `min-h` lets the button grow rather
         * than clip. Icon sizes keep their fixed square and opt back into
         * `shrink-0`.
         */
        'inline-flex items-center justify-center gap-1.5 rounded-md text-center transition-[transform,background-color] duration-100 ease-out active:scale-[0.97] motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0',
        VARIANT[variant],
        SIZE[size],
        className
      )}
    >
      {busy ? <Loader2 size={size === 'sm' ? 11 : 12} className="animate-spin" /> : null}
      {children}
    </button>
  )
}
