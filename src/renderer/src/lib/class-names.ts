import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * Compose class names for a component that accepts a className override.
 *
 * Falsy entries are dropped, and when the caller's class collides with a base
 * class the last one wins. Tailwind has no JSX-order precedence — `rounded-lg`
 * and `rounded-xl` on the same element race in the emitted stylesheet — so a
 * component's overridable styles must pass through here.
 *
 * If main.css ever adds named text steps, register them with
 * `extendTailwindMerge`: unregistered steps are read as colours and dropped.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
