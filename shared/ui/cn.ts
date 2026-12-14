import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** Compose Tailwind classes with the later utility winning, as shadcn does. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
