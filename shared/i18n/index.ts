import { useSyncExternalStore } from 'react'

export type Translator = (key: string, vars?: Record<string, string | number>) => string

interface I18nRuntime {
  translate: Translator
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => string
}

let runtime: I18nRuntime | null = null

/**
 * Shared UI keeps the catalogs and the locale preference in the app shell.
 * Each app registers its translator once at module load; shared components
 * then re-render through the same locale store.
 */
export function configureI18n(next: I18nRuntime): void {
  runtime = next
}

function interpolate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]))
}

export function translate(key: string, vars?: Record<string, string | number>): string {
  if (runtime !== null) return runtime.translate(key, vars)
  return vars === undefined ? key : interpolate(key, vars)
}

function noopSubscribe(): () => void {
  return () => undefined
}

function noopSnapshot(): string {
  return 'en'
}

/** Re-render the caller when the app locale changes. */
export function useT(): Translator {
  useSyncExternalStore(
    runtime?.subscribe ?? noopSubscribe,
    runtime?.getSnapshot ?? noopSnapshot,
    runtime?.getSnapshot ?? noopSnapshot,
  )
  return translate
}

/** The app locale, for formatting that depends on it. */
export function useLocale(): string {
  useSyncExternalStore(
    runtime?.subscribe ?? noopSubscribe,
    runtime?.getSnapshot ?? noopSnapshot,
    runtime?.getSnapshot ?? noopSnapshot,
  )
  return runtime?.getSnapshot() ?? 'en'
}
