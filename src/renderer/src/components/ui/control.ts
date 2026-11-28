/**
 * The shared shell for text controls.
 *
 * Focus changes the border to the accent and leaves the app-wide
 * `*:focus-visible` ring intact, so a keyboard user sees the same 2px ring as
 * on buttons and rows. `outline-none` would have suppressed it and left only a
 * hairline colour shift. Disabled fields dim without losing their text.
 *
 * `aria-invalid` is honoured here so inline validation only has to set the
 * attribute; the field turns destructive without another class.
 */
export const CONTROL_BASE =
  'w-full rounded-md border border-border bg-background text-foreground placeholder:text-muted-foreground focus:border-accent aria-invalid:border-destructive aria-invalid:focus:border-destructive disabled:opacity-60'

/** Single-line control heights: `sm` for dense forms, `md` for roomy ones. */
export const CONTROL_SIZE = {
  sm: 'h-8 px-2 text-[12px]',
  md: 'min-h-9 px-2.5 py-2 text-[12px]'
} as const

export type ControlSize = keyof typeof CONTROL_SIZE
